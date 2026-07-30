import assert from "node:assert/strict";
import test from "node:test";
import JSZip from "jszip";
import * as XLSX from "xlsx";
import {
  inspectSpreadsheetArchive,
} from "../app/lib/attendance/archive-safety.ts";
import { inspectTemplateMutationSafety } from "../app/lib/attendance/template-safety.ts";

function arrayBuffer(value: ArrayBuffer | Uint8Array): ArrayBuffer {
  if (value instanceof ArrayBuffer) return value;
  return value.buffer.slice(
    value.byteOffset,
    value.byteOffset + value.byteLength,
  ) as ArrayBuffer;
}

test("정상 XLSX의 압축 메타데이터를 안전하게 검사한다", () => {
  const workbook = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(
    workbook,
    XLSX.utils.aoa_to_sheet([
      ["이름", "출근", "퇴근"],
      ["김건우", "09:00", "18:00"],
    ]),
    "출근부찐",
  );
  const output = XLSX.write(workbook, { type: "array", bookType: "xlsx" });
  const result = inspectSpreadsheetArchive(
    arrayBuffer(output),
    "정상출근부.xlsx",
  );
  assert.ok(result);
  assert.ok(result.entryCount > 0);
  assert.ok(result.totalUncompressedBytes > 0);
  assert.ok(result.totalCompressedBytes > 0);
});

test("비정상적으로 높은 압축률의 XLSX 내부 항목을 거부한다", async () => {
  const zip = new JSZip();
  zip.file("xl/worksheets/sheet1.xml", "A".repeat(2 * 1024 * 1024));
  const output = await zip.generateAsync({
    type: "arraybuffer",
    compression: "DEFLATE",
    compressionOptions: { level: 9 },
  });
  assert.throws(
    () => inspectSpreadsheetArchive(output, "압축폭탄.xlsx"),
    /비정상 압축률/,
  );
});

test("매크로·ActiveX·삽입 개체가 있는 OOXML을 거부한다", async () => {
  for (const entry of [
    "xl/vbaProject.bin",
    "xl/activeX/activeX1.bin",
    "xl/embeddings/oleObject1.bin",
  ]) {
    const zip = new JSZip();
    zip.file(entry, new Uint8Array([1, 2, 3]));
    const output = await zip.generateAsync({ type: "arraybuffer" });
    assert.throws(
      () => inspectSpreadsheetArchive(output, "실행개체.xlsx"),
      /매크로·ActiveX·삽입 개체/,
    );
  }
});

async function templateZip(options?: {
  namespacePrefix?: boolean;
  externalRelationship?: boolean;
}): Promise<ArrayBuffer> {
  const prefix = options?.namespacePrefix ? "x:" : "";
  const relationshipPrefix = options?.namespacePrefix ? "p:" : "";
  const zip = new JSZip();
  zip.file(
    "xl/workbook.xml",
    `<${prefix}workbook xmlns:x="urn:sheet" xmlns:r="urn:rels"><${prefix}sheets><${prefix}sheet name="출근부찐" r:id="rId1"/></${prefix}sheets></${prefix}workbook>`,
  );
  zip.file(
    "xl/_rels/workbook.xml.rels",
    `<${relationshipPrefix}Relationships xmlns:p="urn:package"><${relationshipPrefix}Relationship Id="rId1" Target="worksheets/sheet1.xml"/></${relationshipPrefix}Relationships>`,
  );
  zip.file(
    "xl/worksheets/sheet1.xml",
    `<${prefix}worksheet xmlns:x="urn:sheet" xmlns:r="urn:rels"><${prefix}drawing r:id="rId2"/></${prefix}worksheet>`,
  );
  if (options?.externalRelationship) {
    zip.file(
      "xl/worksheets/_rels/sheet1.xml.rels",
      `<Relationships><Relationship Id="rId3" Target="https://example.invalid/file.xlsx" TargetMode='External'/></Relationships>`,
    );
  }
  return zip.generateAsync({ type: "arraybuffer" });
}

test("네임스페이스 접두사가 붙은 drawing 태그도 양식 위험으로 탐지한다", async () => {
  const result = await inspectTemplateMutationSafety(
    await templateZip({ namespacePrefix: true }),
    "0721",
    "출근부찐",
  );
  assert.equal(result.sheetName, "출근부찐");
  assert.equal(result.canInsertRows, false);
  assert.ok(result.blockers.includes("그림·도형·메모"));
});

test("OOXML 외부 파일·웹 연결을 양식 위험으로 탐지한다", async () => {
  const result = await inspectTemplateMutationSafety(
    await templateZip({ externalRelationship: true }),
    "0721",
    "출근부찐",
  );
  assert.equal(result.canInsertRows, false);
  assert.ok(result.blockers.includes("외부 파일·웹 연결"));
});
