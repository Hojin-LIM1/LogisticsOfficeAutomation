import JSZip from "jszip";
import { assertSpreadsheetArchiveSafe } from "./archive-safety.ts";

export interface TemplateMutationSafety {
  sheetName: string;
  canInsertRows: boolean;
  blockers: string[];
}

function attribute(xml: string, name: string): string {
  const escapedName = name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const matched = xml.match(new RegExp(`${escapedName}=(["'])(.*?)\\1`));
  return matched?.[2] ?? "";
}

function decodeXml(value: string): string {
  return value
    .replaceAll("&apos;", "'")
    .replaceAll("&quot;", '"')
    .replaceAll("&gt;", ">")
    .replaceAll("&lt;", "<")
    .replaceAll("&amp;", "&");
}

function worksheetPath(target: string): string {
  const normalized = target.replaceAll("\\", "/").replace(/^\//, "");
  if (normalized.startsWith("xl/")) return normalized;
  return `xl/${normalized.replace(/^\.\.\//, "")}`;
}

export async function inspectTemplateMutationSafety(
  data: ArrayBuffer,
  targetSheet: string,
  templateSheet: string,
): Promise<TemplateMutationSafety> {
  assertSpreadsheetArchiveSafe(data, `${targetSheet || templateSheet || "대상"}.xlsx`);
  const zip = await JSZip.loadAsync(data);
  const workbookXml = await zip.file("xl/workbook.xml")?.async("string");
  const relationshipsXml = await zip
    .file("xl/_rels/workbook.xml.rels")
    ?.async("string");
  if (!workbookXml || !relationshipsXml) {
    return { sheetName: targetSheet, canInsertRows: false, blockers: ["통합문서 구조 미감지"] };
  }

  const sheets = [...workbookXml.matchAll(/<(?:[A-Za-z_][\w.-]*:)?sheet\b[^>]*\/?\s*>/g)].map((match) => ({
    name: decodeXml(attribute(match[0], "name")),
    relationshipId: attribute(match[0], "r:id"),
  }));
  const selected =
    sheets.find((sheet) => sheet.name === targetSheet) ??
    sheets.find((sheet) => sheet.name === templateSheet) ??
    sheets[0];
  if (!selected) {
    return { sheetName: targetSheet, canInsertRows: false, blockers: ["대상 시트 미감지"] };
  }
  const relationships = [
    ...relationshipsXml.matchAll(
      /<(?:[A-Za-z_][\w.-]*:)?Relationship\b[^>]*\/?\s*>/g,
    ),
  ];
  const relationship = relationships.find(
    (entry) => attribute(entry[0], "Id") === selected.relationshipId,
  );
  const target = relationship ? attribute(relationship[0], "Target") : "";
  const sheetXml = target ? await zip.file(worksheetPath(target))?.async("string") : null;
  if (!sheetXml) {
    return { sheetName: selected.name, canInsertRows: false, blockers: ["워크시트 XML 미감지"] };
  }

  const prefix = String.raw`(?:[A-Za-z_][\w.-]*:)?`;
  const featurePatterns: Array<[RegExp, string]> = [
    [new RegExp(`<${prefix}(?:drawing|legacyDrawing|oleObjects|controls)\\b`), "그림·도형·메모"],
    [new RegExp(`<${prefix}conditionalFormatting\\b`), "조건부 서식"],
    [new RegExp(`<${prefix}dataValidations\\b`), "데이터 유효성 검사"],
    [new RegExp(`<${prefix}hyperlinks\\b`), "하이퍼링크"],
    [new RegExp(`<${prefix}(?:rowBreaks|colBreaks)\\b`), "페이지 나누기"],
    [new RegExp(`<${prefix}(?:tableParts|autoFilter)\\b`), "표·자동 필터"],
    [new RegExp(`<${prefix}row\\b[^>]*(?:hidden|outlineLevel|collapsed)=`), "숨김·그룹 행"],
  ];
  const blockers = featurePatterns
    .filter(([pattern]) => pattern.test(sheetXml))
    .map(([, label]) => label);
  const escapedSheetName = selected.name.replaceAll("'", "''");
  if (
    /_xlnm\.(?:Print_Area|Print_Titles)/.test(workbookXml) &&
    (workbookXml.includes(`'${escapedSheetName}'!`) || workbookXml.includes(`${selected.name}!`))
  ) {
    blockers.push("인쇄영역·인쇄 제목");
  }
  const relationshipFiles = Object.keys(zip.files).filter((name) =>
    name.endsWith(".rels"),
  );
  const relationshipContents = await Promise.all(
    relationshipFiles.map((name) => zip.file(name)?.async("string") ?? ""),
  );
  if (
    relationshipContents.some((xml) =>
      /<(?:[A-Za-z_][\w.-]*:)?Relationship\b[^>]*\bTargetMode=(["'])External\1/i.test(
        xml,
      ),
    )
  ) {
    blockers.push("외부 파일·웹 연결");
  }
  return {
    sheetName: selected.name,
    canInsertRows: blockers.length === 0,
    blockers: [...new Set(blockers)],
  };
}
