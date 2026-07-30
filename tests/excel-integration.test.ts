import assert from "node:assert/strict";
import { File } from "node:buffer";
import test from "node:test";
import * as XLSX from "xlsx";
import {
  inspectAttendanceFiles,
  inspectMonthlyAttendanceFiles,
  processAttendanceFiles,
  processMonthlyAttendanceFiles,
  validateInputFile,
} from "../app/lib/attendance/excel.ts";
import { DEFAULT_CONFIG } from "../app/lib/attendance/types.ts";

function workbookFile(
  name: string,
  sheetName: string,
  rows: unknown[][],
  bookType: "xlsx" | "biff8" = "xlsx",
): File {
  const workbook = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(workbook, XLSX.utils.aoa_to_sheet(rows), sheetName);
  const buffer = XLSX.write(workbook, { type: "buffer", bookType });
  return new File([buffer], name);
}

function dualAttendanceFile(): File {
  const rows: unknown[][] = [
    ["군량리 센터 출퇴근 현황"],
    ["일자 : 2026-07-20(월요일)", null, null, "담당", null, null, null, "검수/관리 : 담당자"],
    ["작업시 안전사고 예방교육", null, null, "교육사항"],
    [null, null, null, "교육 문구 1"],
    [null, null, null, "교육 문구 2"],
    [null, null, null, "교육 문구 3"],
    [null, null, null, "교육 문구 4"],
    [null, null, null, "교육 문구 5"],
    ["구간", "소속", "성명", "출근", "퇴근", "비고", "구분", "구간", "소속", "성명", "출근", "퇴근", "비고", "구분"],
    ["관리자", "유진", "왼쪽", "09:00", "18:00", "수기비고", "관리", "석간 14:00~22:00", "유진", "오른쪽", "14:00", "22:00", null, "일반"],
    ["일반 09:00~18:00", null, null, null, null, null, null, "야간 20:00~04:00"],
    [],
    [],
    [null, null, null, null, null, null, null, null, null, null, null, null, null, " "],
  ];
  const workbook = XLSX.utils.book_new();
  const sheet = XLSX.utils.aoa_to_sheet(rows);
  sheet["!merges"] = [
    XLSX.utils.decode_range("A1:N1"),
    XLSX.utils.decode_range("A2:C2"),
    XLSX.utils.decode_range("D2:G2"),
    XLSX.utils.decode_range("H2:N2"),
    XLSX.utils.decode_range("A3:C8"),
    ...[3, 4, 5, 6, 7, 8].map((row) => XLSX.utils.decode_range(`D${row}:N${row}`)),
    XLSX.utils.decode_range("A11:A14"),
    XLSX.utils.decode_range("H11:H14"),
  ];
  sheet["!cols"] = Array.from({ length: 14 }, (_, index) => ({
    wch: index % 7 === 2 ? 12 : 9,
  }));
  sheet["!rows"] = Array.from({ length: 14 }, (_, index) => ({
    hpt: index === 0 ? 50 : index >= 9 ? 30 : 24,
  }));
  XLSX.utils.book_append_sheet(workbook, sheet, "0720");
  const buffer = XLSX.write(workbook, { type: "buffer", bookType: "xlsx" });
  return new File([buffer], "7월(0720).xlsx");
}

async function templateWithStringDimensionsFile(): Promise<File> {
  const workbook = XLSX.utils.book_new();
  const sheet = XLSX.utils.aoa_to_sheet([
    ["이름", "근무일자", "직급", "출근", "퇴근", "지문", "비고", "요약", "CAPS 특이사항"],
    ["기존 작업자"],
  ]);
  sheet["!rows"] = [{ hpt: 20 }, { hpt: 33.95 }];
  sheet["!cols"] = [{ wch: 18.1 }];
  XLSX.utils.book_append_sheet(workbook, sheet, "0721");

  const { default: JSZip } = await import("jszip");
  const zip = await JSZip.loadAsync(
    XLSX.write(workbook, { type: "buffer", bookType: "xlsx" }),
  );
  const worksheetPath = "xl/worksheets/sheet1.xml";
  const worksheet = await zip.file(worksheetPath)?.async("string");
  assert.ok(worksheet);
  const patched = worksheet
    .replace(/<row\b[^>]*\br="2"[^>]*>/, (tag) =>
      tag.replace(/\bht="[^"]+"/, 'ht="33.950000000000003"'),
    )
    .replace(/<col\b[^>]*>/, (tag) =>
      tag.replace(/\bwidth="[^"]+"/, 'width="18.100000000000001"'),
    );
  zip.file(worksheetPath, patched);
  return new File(
    [await zip.generateAsync({ type: "nodebuffer" })],
    "7월(0721).xlsx",
  );
}

test("좌우 2단 출근부는 양식을 보존하고 실제 CAPS 기록만 추가한다", async () => {
  const attendance = dualAttendanceFile();
  const capsWorkbook = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(
    capsWorkbook,
    XLSX.utils.aoa_to_sheet([
      ["이름", "출근시간", "퇴근시간"],
      ["오래된기록", "09:00", "18:00"],
    ]),
    "0720",
  );
  XLSX.utils.book_append_sheet(capsWorkbook, XLSX.utils.aoa_to_sheet([
    ["이름", "출근시간", "퇴근시간"],
    ["왼쪽", "09:05", "18:00"],
    ["오른쪽", "14:00", "22:00"],
    ["빈기록", null, null],
    ["유진(CAPS전용)", "10:00", "+03:38"],
  ]), "CAPS_20260721");
  const caps = new File(
    [XLSX.write(capsWorkbook, { type: "buffer", bookType: "xlsx" })],
    "20260721.xlsx",
  );
  const config = {
    ...DEFAULT_CONFIG,
    workSheet: "0720",
    targetSheet: "0721",
  };

  const inspected = await inspectAttendanceFiles(
    attendance as unknown as globalThis.File,
    caps as unknown as globalThis.File,
    attendance as unknown as globalThis.File,
    config,
  );
  assert.equal(inspected.target.templateSheet, "0720");
  assert.equal(inspected.target.layoutMode, "dual-attendance");
  assert.equal(inspected.target.layoutCapacity, 10);
  assert.equal(inspected.caps.uniquePeople, 3);
  assert.equal(inspected.caps.sheetName, "CAPS_20260721");
  assert.equal(inspected.expectedCapsOnlyPeople, 1);
  assert.equal(inspected.expectedOutputPeople, 2);

  const result = await processAttendanceFiles(
    attendance as unknown as globalThis.File,
    caps as unknown as globalThis.File,
    attendance as unknown as globalThis.File,
    config,
  );
  const output = XLSX.read(await result.blob.arrayBuffer(), {
    type: "array",
    sheetStubs: true,
    cellStyles: true,
  });
  const source = output.Sheets["0720"];
  const target = output.Sheets["0721"];

  assert.equal(target.A1.v, "군량리 센터 출퇴근 현황");
  assert.equal(target.D4.v, "교육 문구 1");
  assert.equal(target.C10.v, "왼쪽");
  assert.equal(target.J10.v, "오른쪽");
  assert.equal(target.C11?.v, undefined);
  assert.equal(target.C12?.v, undefined);
  assert.equal(target["!ref"], "A1:N14");
  assert.equal(source.C10.v, "왼쪽");
  assert.equal(target["!cols"]?.[2]?.width, source["!cols"]?.[2]?.width);
  assert.equal(
    Object.values(target).filter(
      (cell) => typeof cell === "object" && cell && "f" in cell,
    ).length,
    0,
  );

  const zip = await import("jszip").then(({ default: JSZip }) =>
    JSZip.loadAsync(result.blob.arrayBuffer()),
  );
  const contentTypes = await zip.file("[Content_Types].xml")?.async("string");
  const worksheetParts = Object.keys(zip.files).filter((name) =>
    /^xl\/worksheets\/sheet\d+\.xml$/i.test(name),
  );
  assert.ok(contentTypes);
  for (const part of worksheetParts) {
    assert.match(contentTypes ?? "", new RegExp(`PartName=["']/${part}["']`));
  }
  assert.match(
    (await zip.file("xl/workbook.xml")?.async("string")) ?? "",
    /<workbook\b[^>]*xmlns:r=/,
  );
});

test("2단 양식의 한쪽 인원이 초과하면 반대쪽 빈 칸에 자동 배치하고 검증에 남긴다", async () => {
  const workRows = Array.from({ length: 7 }, (_, index) => {
    const number = index + 1;
    return [
      `작업자${number}`,
      "주간",
      "일반",
      "09:00",
      "18:00",
      index < 6 ? "left" : "right",
    ];
  });
  const work = workbookFile("수기출근현황_0721.xlsx", "0721", [
    ["2026-07-21"],
    ["이름", "구간", "구분", "출근시간", "퇴근시간", "방향"],
    ...workRows,
  ]);
  const caps = workbookFile("20260722.xlsx", "CAPS", [
    ["이름", "출근시간", "퇴근시간"],
    ...workRows.map(([name]) => [name, "09:00", "18:00"]),
  ]);

  const inspected = await inspectAttendanceFiles(
    work as unknown as globalThis.File,
    caps as unknown as globalThis.File,
    dualAttendanceFile() as unknown as globalThis.File,
    { ...DEFAULT_CONFIG, workSheet: "0721", targetSheet: "0721" },
  );
  assert.match(
    inspected.warnings.join("\n"),
    /왼쪽 6명\(5칸\).*반대쪽 여유 칸으로 자동 배치/,
  );

  const result = await processAttendanceFiles(
    work as unknown as globalThis.File,
    caps as unknown as globalThis.File,
    dualAttendanceFile() as unknown as globalThis.File,
    {
      ...DEFAULT_CONFIG,
      workSheet: "0721",
      targetSheet: "0721",
      formulaMode: "values",
    },
  );
  const output = XLSX.read(await result.blob.arrayBuffer(), {
    type: "array",
    sheetStubs: true,
    cellStyles: true,
  });
  const target = output.Sheets["0721"];
  const placedNames = [
    ...Array.from({ length: 5 }, (_, index) => target[`C${index + 10}`]?.v),
    ...Array.from({ length: 5 }, (_, index) => target[`J${index + 10}`]?.v),
  ].filter(Boolean);

  assert.equal(placedNames.length, 7);
  assert.equal(new Set(placedNames).size, 7);
  assert.ok(
    result.issues.some(
      (issue) =>
        issue.category === "OCR 검수 필요" &&
        /왼쪽 입력 칸이 가득 차 오른쪽 빈 칸으로 자동 배치/.test(issue.detail),
    ),
  );
});

test("문자열 행 높이·열 너비가 있는 이전 시트로 다음 날짜 시트를 자동 생성한다", async () => {
  const work = workbookFile("수기출근현황_0722.xlsx", "0722", [
    ["2026-07-22"],
    ["이름", "구간", "구분", "출근시간", "퇴근시간"],
    ["다음날작업자", "주간", "일반", "09:00", "18:00"],
  ]);
  const caps = workbookFile("20260723.xlsx", "CAPS", [
    ["이름", "출근시간", "퇴근시간"],
    ["다음날작업자", "09:00", "18:00"],
  ]);
  const target = await templateWithStringDimensionsFile();

  const result = await processAttendanceFiles(
    work as unknown as globalThis.File,
    caps as unknown as globalThis.File,
    target as unknown as globalThis.File,
    {
      ...DEFAULT_CONFIG,
      workSheet: "0722",
      targetSheet: "0722",
      formulaMode: "values",
    },
  );
  const output = XLSX.read(await result.blob.arrayBuffer(), {
    type: "array",
    cellStyles: true,
    sheetStubs: true,
  });
  const source = output.Sheets["0721"];
  const created = output.Sheets["0722"];

  assert.ok(created);
  assert.equal(created.A2.v, "(유진)다음날작업자");
  assert.equal(created["!rows"]?.[1]?.hpt, source["!rows"]?.[1]?.hpt);
  assert.equal(created["!cols"]?.[0]?.width, source["!cols"]?.[0]?.width);
});

test("세 엑셀을 병합해 수식·참조·검증 시트를 생성한다", async () => {
  const work = workbookFile("6월(0630).xlsx", "0630", [
    ["2026-06-30"],
    ["이름", "구간", "구분", "출근시간", "퇴근시간"],
    ["김백용", "A구간", "일반", "09:00", "18:00"],
    ["김건우", null, "장비", "08:30", "17:30"],
  ]);
  const caps = workbookFile(
    "20260701.xls",
    "CAPS",
    [
      ["이름", "출입일시", "출입구분"],
      ["김백용", "09:00", "입문"],
      ["김백용", "18:00", "출문"],
      ["김건우", "08:35", "입문"],
      ["김건우", "17:30", "출문"],
      ["CAPS전용", "10:00", "입문"],
      ["CAPS전용", "16:00", "출문"],
    ],
    "biff8",
  );
  const target = workbookFile("26년6월 캡스(0630).xlsx", "출근부찐", [
    ["근무일자", "이름", "직급", "출근", "퇴근", "요약", "특이사항"],
    [null, null, null, null, null, null, null],
  ]);

  const result = await processAttendanceFiles(
    work as unknown as globalThis.File,
    caps as unknown as globalThis.File,
    target as unknown as globalThis.File,
    {
    ...DEFAULT_CONFIG,
    workSheet: "0630",
    targetSheet: "0701",
    templateSheet: "출근부찐",
    },
  );

  assert.equal(result.summary.totalPeople, 2);
  assert.equal(result.summary.mismatchCount, 1);
  assert.equal(result.summary.capsOnlyCount, 1);
  assert.equal(result.capsSheetName, "CAPS_20260701");
  assert.equal(result.validationSheetName, "검증리포트_0701");

  const output = XLSX.read(await result.blob.arrayBuffer(), {
    type: "array",
    cellDates: true,
    sheetStubs: true,
  });
  assert.ok(output.SheetNames.includes("0701"));
  assert.ok(output.SheetNames.includes("CAPS_20260701"));
  assert.ok(output.SheetNames.includes("검증리포트_0701"));
  assert.deepEqual(output.SheetNames.slice(0, 2), ["출근부찐", "0701"]);
  assert.equal(output.Sheets["0701"].B2.v, "(유진)김백용");
  assert.match(output.Sheets["0701"].D2.f ?? "", /XLOOKUP\(B2/);
  assert.doesNotMatch(output.Sheets["0701"].D2.f ?? "", /SUBSTITUTE/);
  assert.equal(output.Sheets["0701"].F2.v, 1);
  assert.equal(output.Sheets["0701"].G3?.v ?? "", "");
  assert.match(output.Sheets["0701"].D3.f ?? "", /XLOOKUP\(B3/);
  assert.equal(output.Sheets["0701"].B4?.v, undefined);
  assert.deepEqual(
    ["A2", "A3", "A4"].map((cell) => output.Sheets["CAPS_20260701"][cell].v).sort(),
    ["(유진)CAPS전용", "(유진)김건우", "(유진)김백용"].sort(),
  );
});

test("최종 운영정책에 따라 네 입력에서 출근부·CAPS 누적 파일 두 개를 생성한다", async () => {
  const work = workbookFile("수기출근현황_OCR_0721.xlsx", "0721", [
    ["근무일자", new Date(2026, 6, 21)],
    [],
    ["구간", "소속", "성명", "출근", "퇴근", "원본비고", "구분", "방향", "이름노랑", "OCR신뢰도", "검수필요"],
    ["주간 09:00~18:00", "유진", "전현민", "09:00", "18:30", "V 신규", "장비/입고", "left", true, 0.97, false],
    ["석간 14:00~22:00", "한울", "서향규", "14:00", "22:00", "O", "관리", "right", false, 0.96, false],
  ]);
  const caps = workbookFile("20260722.xlsx", "원본", [
    ["근무일자", "이름", "출근시간", "퇴근시간"],
    ["2026-07-20", "천현민", "07:00", "17:00"],
    ["2026-07-21", "천현민", "09:05", "18:35"],
    [null, "서형규", "13:58", "+00:10"],
    [null, "CAPS전용", "10:00", "19:00"],
  ]);

  const attendanceTemplate = XLSX.read(await dualAttendanceFile().arrayBuffer(), {
    type: "array",
    cellStyles: true,
  });
  XLSX.utils.book_append_sheet(
    attendanceTemplate,
    XLSX.utils.aoa_to_sheet([["월별 출근부 기준"]]),
    "출근부찐",
  );
  attendanceTemplate.SheetNames = ["출근부찐", "0720"];
  const attendanceTarget = new File(
    [XLSX.write(attendanceTemplate, { type: "buffer", bookType: "xlsx", cellStyles: true })],
    "7월(0720).xlsx",
  );

  const capsTargetWorkbook = XLSX.utils.book_new();
  const capsTemplate = XLSX.utils.aoa_to_sheet([
    ["이름", "근무일자", "직급", "출근", "퇴근", "지문", "비고", "요약", "CAPS 특이사항"],
    [],
    [],
    [],
    ["합계", null, null, null, null, null, null, { f: "SUM(H2:H4)" }],
  ]);
  XLSX.utils.book_append_sheet(capsTargetWorkbook, capsTemplate, "0720");
  const capsTarget = new File(
    [XLSX.write(capsTargetWorkbook, { type: "buffer", bookType: "xlsx" })],
    "26년7월 캡스(0720).xlsx",
  );
  const config = {
    ...DEFAULT_CONFIG,
    workSheet: "0721",
    targetSheet: "0721",
  };

  const inspected = await inspectMonthlyAttendanceFiles(
    work as unknown as globalThis.File,
    caps as unknown as globalThis.File,
    attendanceTarget as unknown as globalThis.File,
    capsTarget as unknown as globalThis.File,
    config,
  );
  assert.equal(inspected.expectedOutputPeople, 2);
  assert.equal(inspected.expectedCapsOnlyPeople, 1);
  assert.equal(inspected.attendanceTarget?.templateSheet, "0720");

  const result = await processMonthlyAttendanceFiles(
    work as unknown as globalThis.File,
    caps as unknown as globalThis.File,
    attendanceTarget as unknown as globalThis.File,
    capsTarget as unknown as globalThis.File,
    config,
  );
  assert.equal(result.attendanceOutputFileName, "7월(0722).xlsx");
  assert.equal(result.capsOutputFileName, "26년7월 캡스(0722).xlsx");
  assert.equal(result.summary.totalPeople, 2);
  assert.equal(result.summary.capsOnlyCount, 1);

  const attendanceOutput = XLSX.read(await result.attendanceBlob?.arrayBuffer(), {
    type: "array",
    cellStyles: true,
    sheetStubs: true,
  });
  assert.deepEqual(attendanceOutput.SheetNames.slice(0, 3), ["출근부찐", "0721", "0720"]);
  assert.equal(attendanceOutput.Sheets["0721"].C10.v, "천현민");
  assert.equal(attendanceOutput.Sheets["0721"].J10.v, "서형규");
  assert.equal(attendanceOutput.Sheets["0721"].D10.v, "09:00");
  assert.match(String(attendanceOutput.Sheets["0721"].F10.v), /신규\/연장/);
  assert.match(JSON.stringify(attendanceOutput.Sheets["0721"].C10.s), /FFFF00/i);
  const attendanceZip = await import("jszip").then(({ default: JSZip }) =>
    JSZip.loadAsync(result.attendanceBlob!.arrayBuffer()),
  );
  const attendanceStyles =
    (await attendanceZip.file("xl/styles.xml")?.async("string")) ?? "";
  assert.match(attendanceStyles, /0000CC/i);
  assert.doesNotMatch(attendanceStyles, /<fill\s*\/>/i);

  const capsOutput = XLSX.read(await result.capsBlob?.arrayBuffer(), {
    type: "array",
    cellStyles: true,
    sheetStubs: true,
  });
  assert.deepEqual(capsOutput.SheetNames.slice(0, 2), ["0721", "0720"]);
  assert.equal(capsOutput.Sheets["0721"].A2.v, "(유진)천현민");
  assert.equal(capsOutput.Sheets["0721"].A3.v, "(유진)서형규");
  assert.match(capsOutput.Sheets["0721"].D2.f ?? "", /XLOOKUP\(A2/);
  assert.doesNotMatch(capsOutput.Sheets["0721"].D2.f ?? "", /SUBSTITUTE/);
  assert.equal(capsOutput.Sheets["0721"].H2.v, 1);
  assert.equal(capsOutput.Sheets["0721"].I2.v ?? "", "");
  assert.deepEqual(
    ["A2", "A3", "A4"].map((cell) => capsOutput.Sheets["CAPS_20260722"][cell].v).sort(),
    ["(유진)CAPS전용", "(유진)서형규", "(유진)천현민"].sort(),
  );
  assert.equal(capsOutput.Sheets["검증리포트_0721"].A5.v, "수기-CAPS 시간 불일치");
  const capsZip = await import("jszip").then(({ default: JSZip }) =>
    JSZip.loadAsync(result.capsBlob!.arrayBuffer()),
  );
  assert.doesNotMatch(
    (await capsZip.file("xl/styles.xml")?.async("string")) ?? "",
    /<fill\s*\/>/i,
  );
  assert.equal(capsZip.file("xl/calcChain.xml"), null);
  assert.doesNotMatch(
    (await capsZip.file("xl/_rels/workbook.xml.rels")?.async("string")) ?? "",
    /calcChain/i,
  );

  const json = JSON.parse(await result.intermediateJsonBlob!.text());
  assert.equal(json.work_date, "2026-07-21");
  assert.equal(json.caps_reference_sheet, "CAPS_20260722");
  assert.equal(json.workers.length, 2);
  assert.equal(json.workers[0].original_note, "V 신규");
  assert.equal(json.workers[0].meaningful_note, "신규");
  const log = await result.executionLogBlob!.text();
  assert.doesNotMatch(log, /천현민|서형규|CAPS전용/);

  const rerun = await processMonthlyAttendanceFiles(
    work as unknown as globalThis.File,
    caps as unknown as globalThis.File,
    new File(
      [Buffer.from(await result.attendanceBlob!.arrayBuffer())],
      result.attendanceOutputFileName!,
    ) as unknown as globalThis.File,
    new File(
      [Buffer.from(await result.capsBlob!.arrayBuffer())],
      result.capsOutputFileName!,
    ) as unknown as globalThis.File,
    config,
  );
  const rerunCaps = XLSX.read(await rerun.capsBlob!.arrayBuffer(), { type: "array" });
  assert.deepEqual(rerunCaps.SheetNames.slice(0, 2), ["0721", "0720"]);
});

test("출근부 누적본에 출근부찐 기준 시트가 없으면 정책상 중단한다", async () => {
  const work = workbookFile("수기.xlsx", "0721", [
    ["2026-07-21"],
    ["이름", "구간", "구분", "출근", "퇴근"],
    ["작업자", "주간", "일반", "09:00", "18:00"],
  ]);
  const caps = workbookFile("20260722.xlsx", "CAPS", [
    ["이름", "출근", "퇴근"],
    ["작업자", "09:00", "18:00"],
  ]);
  const capsTarget = workbookFile("CAPS누적.xlsx", "0720", [
    ["이름", "근무일자", "직급", "출근", "퇴근", "지문", "비고", "요약", "CAPS 특이사항"],
    [],
  ]);
  await assert.rejects(
    inspectMonthlyAttendanceFiles(
      work as unknown as globalThis.File,
      caps as unknown as globalThis.File,
      dualAttendanceFile() as unknown as globalThis.File,
      capsTarget as unknown as globalThis.File,
      { ...DEFAULT_CONFIG, workSheet: "0721", targetSheet: "0721" },
    ),
    /출근부찐/,
  );
});

test("생성 전에 머리글·인원·보호 행을 감지한다", async () => {
  const work = workbookFile("6월(0630).xlsx", "0630", [
    ["현장 출퇴근 현황", "2026-06-30"],
    [],
    ["성명", "구간", "직종", "시작시간", "종료시간"],
    ["김백용", "A구간", "일반", "09:00", "18:00"],
    ["김건우", null, "장비", "08:30", "17:30"],
  ]);
  const caps = workbookFile("20260701.xls", "출입기록", [
    ["사용자명", "발생시간", "상태"],
    ["김백용", "09:00", "IN"],
    ["김백용", "18:00", "OUT"],
    ["김건우", "08:30", "IN"],
    ["김건우", "17:30", "OUT"],
    ["CAPS전용", "10:00", "IN"],
    ["CAPS전용", "16:00", "OUT"],
  ], "biff8");
  const target = workbookFile("최종양식.xlsx", "0701", [
    ["근무일자", "이름", "직급", "출근", "퇴근", "요약", "특이사항"],
    [null, "기존1"],
    [null, "기존2"],
    [],
    [],
    ["합계"],
  ]);
  const config = {
    ...DEFAULT_CONFIG,
    workSheet: "0630",
    targetSheet: "0701",
  };

  const inspected = await inspectAttendanceFiles(
    work as unknown as globalThis.File,
    caps as unknown as globalThis.File,
    target as unknown as globalThis.File,
    config,
  );
  assert.equal(inspected.work.headerRow, 3);
  assert.equal(inspected.work.columns.name, "A");
  assert.equal(inspected.work.rowCount, 2);
  assert.equal(inspected.caps.uniquePeople, 3);
  assert.equal(inspected.caps.duplicateEventCount, 3);
  assert.equal(inspected.target.targetExists, true);
  assert.equal(inspected.target.protectedBoundaryRow, 6);
  assert.equal(inspected.expectedMatchedPeople, 2);
  assert.equal(inspected.expectedCapsOnlyPeople, 1);
  assert.equal(inspected.expectedOutputPeople, 2);
});

test("기존 보호 행을 유지하고 구형 Excel 수식 또는 값 확정 모드를 지원한다", async () => {
  const work = workbookFile("6월(0630).xlsx", "0630", [
    ["2026-06-30"],
    ["이름", "구간", "구분", "출근시간", "퇴근시간"],
    ["김백용", "A", "일반", "09:00", "18:00"],
  ]);
  const caps = workbookFile("20260701.xlsx", "CAPS", [
    ["이름", "출근시간", "퇴근시간"],
    ["김백용", "09:00", "18:00"],
  ]);
  const target = workbookFile("기존양식.xlsx", "0701", [
    ["근무일자", "이름", "직급", "출근", "퇴근", "요약", "특이사항"],
    [null, "기존 인원"],
    [],
    ["합계"],
  ]);
  const baseConfig = {
    ...DEFAULT_CONFIG,
    workSheet: "0630",
    targetSheet: "0701",
  };

  const compatible = await processAttendanceFiles(
    work as unknown as globalThis.File,
    caps as unknown as globalThis.File,
    target as unknown as globalThis.File,
    { ...baseConfig, formulaMode: "index-match" },
  );
  const compatibleBook = XLSX.read(await compatible.blob.arrayBuffer(), {
    type: "array",
    sheetStubs: true,
  });
  assert.match(
    compatibleBook.Sheets["0701"].D2.f ?? "",
    /IFERROR\(IF\(INDEX/,
  );
  assert.equal(compatibleBook.Sheets["0701"].A4.v, "합계");

  const fixedValues = await processAttendanceFiles(
    work as unknown as globalThis.File,
    caps as unknown as globalThis.File,
    target as unknown as globalThis.File,
    { ...baseConfig, formulaMode: "values" },
  );
  const fixedBook = XLSX.read(await fixedValues.blob.arrayBuffer(), {
    type: "array",
    sheetStubs: true,
  });
  assert.equal(fixedBook.Sheets["0701"].D2.v, "09:00");
  assert.equal(fixedBook.Sheets["0701"].D2.f, undefined);
});

test("CAPS 퇴근 행이 없으면 수기 퇴근을 반영하고 누락 사유를 남긴다", async () => {
  const work = workbookFile("6월(0630).xlsx", "0630", [
    ["2026-06-30"],
    ["이름", "구간", "구분", "출근시간", "퇴근시간"],
    ["퇴근누락", "A", "일반", "09:00", "18:00"],
  ]);
  const caps = workbookFile("20260701.xlsx", "CAPS", [
    ["이름", "출입일시", "출입구분"],
    ["퇴근누락", "09:05", "IN"],
  ]);
  const target = workbookFile("기존양식.xlsx", "0701", [
    ["근무일자", "이름", "직급", "출근", "퇴근", "요약", "특이사항"],
    [],
    ["합계"],
  ]);

  const result = await processAttendanceFiles(
    work as unknown as globalThis.File,
    caps as unknown as globalThis.File,
    target as unknown as globalThis.File,
    {
      ...DEFAULT_CONFIG,
      workSheet: "0630",
      targetSheet: "0701",
      formulaMode: "values",
    },
  );
  const output = XLSX.read(await result.blob.arrayBuffer(), {
    type: "array",
    sheetStubs: true,
  });

  assert.equal(output.Sheets["0701"].D2.v, "09:05");
  assert.equal(output.Sheets["0701"].E2.v, "18:00");
  assert.equal(output.Sheets["0701"].G2.v, "Caps 상 퇴근 기록 없음");
  assert.equal(result.summary.missingCapsCount, 1);
});

test("추가 정책에 따라 행을 늘리고 CAPS 누락·조출/연장·직급·음영을 반영한다", async () => {
  const work = workbookFile("7월(0713).xlsx", "0713", [
    ["2026-07-13"],
    ["이름", "구간", "구분", "출근시간", "퇴근시간"],
    ["김백용", "A 09:00~18:00", "장비/입고", "08:50", "18:10"],
    ["출근누락", "B 09:00~18:00", "일반", "09:00", "18:00"],
    ["파트직원", "파트TIME 10:00~16:00", "일반", "10:00", "16:00"],
    ["관리지원", "B 09:00~18:00", "관리 지원", "09:00", "18:00"],
  ]);
  const caps = workbookFile("20260714.xlsx", "CAPS", [
    ["이름", "출입일시", "출입구분"],
    ["김백용", "08:50", "IN"],
    ["김백용", "18:10", "OUT"],
    ["출근누락", "18:00", "OUT"],
    ["파트직원", "10:00", "IN"],
    ["파트직원", "16:00", "OUT"],
    ["관리지원", "09:00", "IN"],
    ["관리지원", "18:00", "OUT"],
  ]);
  const targetWorkbook = XLSX.utils.book_new();
  const targetSheet = XLSX.utils.aoa_to_sheet([
    ["이름", "근무일자", "직급", "출근", "퇴근", "지문", "비고", "요약", "CAPS 특이사항"],
    [],
    [],
    ["합계"],
  ]);
  targetSheet.H4 = { t: "n", f: "SUM(H2:H3)", v: 0 };
  XLSX.utils.book_append_sheet(targetWorkbook, targetSheet, "0714");
  const target = new File(
    [XLSX.write(targetWorkbook, { type: "buffer", bookType: "xlsx" })],
    "26년7월 캡스(0714).xlsx",
  );

  const inspected = await inspectAttendanceFiles(
    work as unknown as globalThis.File,
    caps as unknown as globalThis.File,
    target as unknown as globalThis.File,
    { ...DEFAULT_CONFIG, workSheet: "0713", targetSheet: "0714", formulaMode: "values" },
  );
  assert.equal(inspected.target.rowsToInsert, 2);

  const result = await processAttendanceFiles(
    work as unknown as globalThis.File,
    caps as unknown as globalThis.File,
    target as unknown as globalThis.File,
    { ...DEFAULT_CONFIG, workSheet: "0713", targetSheet: "0714", formulaMode: "values" },
  );
  const output = XLSX.read(await result.blob.arrayBuffer(), {
    type: "array",
    sheetStubs: true,
    cellStyles: true,
  });
  const sheet = output.Sheets["0714"];
  assert.equal(sheet.G2.v, "조출/연장");
  assert.equal(sheet.D3.v, "09:00");
  assert.equal(sheet.I3.v, "Caps 상 출근 기록 없음");
  assert.equal(sheet.C5.v, "장비");
  assert.equal(sheet.A6.v, "합계");
  assert.match(sheet.H6.f ?? "", /SUM\(H2:H5\)/);
  assert.notDeepEqual(sheet.A2.s, sheet.A3.s);
  assert.notDeepEqual(sheet.B2.s, sheet.A2.s);
});

test("잘못된 형식과 빈 파일을 사전에 거부한다", () => {
  assert.match(
    validateInputFile(new File(["x"], "수기.csv") as unknown as globalThis.File, "work") ?? "",
    /지원/,
  );
  assert.match(
    validateInputFile(new File([], "빈파일.xlsx") as unknown as globalThis.File, "target") ?? "",
    /비어 있는/,
  );
});

test("서로 다른 근무일자가 섞인 수기 파일은 사전검사에서 거부한다", async () => {
  const work = workbookFile("6월(0630).xlsx", "0630", [
    ["근무일자", "2026-06-30", "2026-06-29"],
    ["이름", "구간", "구분", "출근시간", "퇴근시간"],
    ["김백용", "A", "일반", "09:00", "18:00"],
  ]);
  const caps = workbookFile("20260701.xlsx", "CAPS", [
    ["이름", "출근시간", "퇴근시간"],
    ["김백용", "09:00", "18:00"],
  ]);
  const target = workbookFile("양식.xlsx", "0701", [
    ["근무일자", "이름", "직급", "출근", "퇴근", "요약", "특이사항"],
    [],
  ]);
  await assert.rejects(
    inspectAttendanceFiles(
      work as unknown as globalThis.File,
      caps as unknown as globalThis.File,
      target as unknown as globalThis.File,
      { ...DEFAULT_CONFIG, workSheet: "0630", targetSheet: "0701" },
    ),
    /서로 다른 날짜/,
  );
});

test("자동 필터가 있는 복잡 양식은 데이터 행 자동 삽입 대신 안전하게 중단한다", async () => {
  const work = workbookFile("7월(0713).xlsx", "0713", [
    ["2026-07-13"],
    ["이름", "구간", "구분", "출근시간", "퇴근시간"],
    ["작업자1", "A", "일반", "09:00", "18:00"],
    ["작업자2", "A", "일반", "09:00", "18:00"],
  ]);
  const caps = workbookFile("20260714.xlsx", "CAPS", [
    ["이름", "출근시간", "퇴근시간"],
    ["작업자1", "09:00", "18:00"],
    ["작업자2", "09:00", "18:00"],
  ]);
  const workbook = XLSX.utils.book_new();
  const sheet = XLSX.utils.aoa_to_sheet([
    ["근무일자", "이름", "직급", "출근", "퇴근", "요약", "특이사항"],
    [],
    ["합계"],
  ]);
  sheet["!autofilter"] = { ref: "A1:G3" };
  XLSX.utils.book_append_sheet(workbook, sheet, "0714");
  const target = new File(
    [XLSX.write(workbook, { type: "buffer", bookType: "xlsx" })],
    "복잡양식.xlsx",
  );
  await assert.rejects(
    inspectAttendanceFiles(
      work as unknown as globalThis.File,
      caps as unknown as globalThis.File,
      target as unknown as globalThis.File,
      { ...DEFAULT_CONFIG, workSheet: "0713", targetSheet: "0714" },
    ),
    /표·자동 필터.*안전 삽입 대상/,
  );
});

test("동명이인·중복 수기 행은 이름만으로 합치지 않고 사전검사에서 중단한다", async () => {
  const work = workbookFile("7월(0713).xlsx", "0713", [
    ["2026-07-13"],
    ["이름", "구간", "구분", "출근시간", "퇴근시간"],
    ["김백용", "A", "일반", "09:00", "18:00"],
    ["(유진) 김 백용", "B", "일반", "10:00", "19:00"],
  ]);
  const caps = workbookFile("20260714.xlsx", "CAPS", [
    ["이름", "출근시간", "퇴근시간"],
    ["김백용", "09:00", "18:00"],
  ]);
  const target = workbookFile("양식.xlsx", "0714", [
    ["근무일자", "이름", "직급", "출근", "퇴근", "요약", "특이사항"],
    [],
    [],
  ]);
  await assert.rejects(
    inspectAttendanceFiles(
      work as unknown as globalThis.File,
      caps as unknown as globalThis.File,
      target as unknown as globalThis.File,
      { ...DEFAULT_CONFIG, workSheet: "0713", targetSheet: "0714" },
    ),
    /같은 이름이 중복.*김백용\(3·4행\).*사번 정책/,
  );
});

test("CAPS의 +03:38 형식을 익일 퇴근으로 보존해 처리한다", async () => {
  const work = workbookFile("7월(0713).xlsx", "0713", [
    ["2026-07-13"],
    ["이름", "구간", "구분", "출근시간", "퇴근시간"],
    ["야간작업자", "야간", "일반", "20:00", null],
  ]);
  const caps = workbookFile("20260714.xlsx", "CAPS", [
    ["이름", "출근시간", "퇴근시간"],
    ["야간작업자", "20:02", "+03:38"],
  ]);
  const target = workbookFile("양식.xlsx", "0714", [
    ["근무일자", "이름", "직급", "출근", "퇴근", "요약", "특이사항"],
    [],
  ]);

  const result = await processAttendanceFiles(
    work as unknown as globalThis.File,
    caps as unknown as globalThis.File,
    target as unknown as globalThis.File,
    {
      ...DEFAULT_CONFIG,
      workSheet: "0713",
      targetSheet: "0714",
      formulaMode: "values",
    },
  );
  const output = XLSX.read(await result.blob.arrayBuffer(), {
    type: "array",
    sheetStubs: true,
  });

  assert.equal(output.Sheets["0714"].D2.v, "20:02");
  assert.equal(output.Sheets["0714"].E2.v, "+03:38");
  assert.equal(output.Sheets["CAPS_20260714"].C2.v, "+03:38");
});

test("UTC 시간 문자열과 해석 불가능한 시간은 누락 처리하지 않고 중단한다", async () => {
  const target = workbookFile("양식.xlsx", "0714", [
    ["근무일자", "이름", "직급", "출근", "퇴근", "요약", "특이사항"],
    [],
  ]);
  const caps = workbookFile("20260714.xlsx", "CAPS", [
    ["이름", "출근시간", "퇴근시간"],
    ["김백용", "09:00", "18:00"],
  ]);
  const utcWork = workbookFile("7월(0713).xlsx", "0713", [
    ["2026-07-13"],
    ["이름", "구간", "구분", "출근시간", "퇴근시간"],
    ["김백용", "A", "일반", "2026-07-13T00:00:00.000Z", "18:00"],
  ]);
  await assert.rejects(
    inspectAttendanceFiles(
      utcWork as unknown as globalThis.File,
      caps as unknown as globalThis.File,
      target as unknown as globalThis.File,
      { ...DEFAULT_CONFIG, workSheet: "0713", targetSheet: "0714" },
    ),
    /UTC\/KST 귀속 정책/,
  );

  const invalidWork = workbookFile("7월(0713).xlsx", "0713", [
    ["2026-07-13"],
    ["이름", "구간", "구분", "출근시간", "퇴근시간"],
    ["김백용", "A", "일반", "오전쯤", "18:00"],
  ]);
  await assert.rejects(
    inspectAttendanceFiles(
      invalidWork as unknown as globalThis.File,
      caps as unknown as globalThis.File,
      target as unknown as globalThis.File,
      { ...DEFAULT_CONFIG, workSheet: "0713", targetSheet: "0714" },
    ),
    /시간을 해석할 수 없습니다/,
  );
});
