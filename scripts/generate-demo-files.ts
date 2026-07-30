import { File } from "node:buffer";
import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import * as XLSX from "xlsx";
import {
  inspectAttendanceFiles,
  processAttendanceFiles,
} from "../app/lib/attendance/excel.ts";
import { DEFAULT_CONFIG } from "../app/lib/attendance/types.ts";

const outputDirectory = join(process.cwd(), "outputs", "04_demo_fixture");

function workbookBuffer(
  sheetName: string,
  rows: unknown[][],
  bookType: "xlsx" | "biff8" = "xlsx",
): Buffer {
  const workbook = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(workbook, XLSX.utils.aoa_to_sheet(rows), sheetName);
  return XLSX.write(workbook, { type: "buffer", bookType });
}

await mkdir(outputDirectory, { recursive: true });

const workBuffer = workbookBuffer("0630", [
  ["물류사무실 수기 출퇴근현황", "2026-06-30"],
  [],
  ["이름", "구간", "구분", "출근시간", "퇴근시간"],
  ["김백용", "A구간 09:00~18:00", "일반", "09:00", "18:00"],
  ["김건우", "B구간 08:30~17:30", "장비/입고", "08:30", "17:30"],
  ["테스트직원", "관리자", "관리", "09:00", "18:00"],
]);
const capsBuffer = workbookBuffer(
  "출입기록",
  [
    ["사용자명", "발생시간", "상태"],
    ["김백용", "09:00", "IN"],
    ["김백용", "18:00", "OUT"],
    ["김건우", "08:35", "IN"],
    ["김건우", "17:30", "OUT"],
    ["CAPS전용직원", "09:10", "IN"],
    ["CAPS전용직원", "17:55", "OUT"],
  ],
  "biff8",
);
const targetRows: unknown[][] = [
  ["근무일자", "이름", "직급", "출근", "퇴근", "요약", "특이사항"],
  [null, null, null, null, null, null, null],
  [null, null, null, null, null, null, null],
  [null, null, null, null, null, null, null],
  [null, null, null, null, null, null, null],
  [],
  [],
  [],
  [],
  [],
  [],
  ["합계"],
];
const targetBuffer = workbookBuffer("출근부찐", targetRows);

const workFile = new File([workBuffer], "demo_수기현황_0630.xlsx");
const capsFile = new File([capsBuffer], "20260701.xls");
const targetFile = new File([targetBuffer], "demo_최종양식.xlsx");
const config = {
  ...DEFAULT_CONFIG,
  workSheet: "0630",
  targetSheet: "0701",
  templateSheet: "출근부찐",
};

const preflight = await inspectAttendanceFiles(
  workFile as unknown as globalThis.File,
  capsFile as unknown as globalThis.File,
  targetFile as unknown as globalThis.File,
  config,
);
const result = await processAttendanceFiles(
  workFile as unknown as globalThis.File,
  capsFile as unknown as globalThis.File,
  targetFile as unknown as globalThis.File,
  config,
);

await Promise.all([
  writeFile(join(outputDirectory, workFile.name), workBuffer),
  writeFile(join(outputDirectory, capsFile.name), capsBuffer),
  writeFile(join(outputDirectory, targetFile.name), targetBuffer),
  writeFile(
    join(outputDirectory, result.outputFileName),
    Buffer.from(await result.blob.arrayBuffer()),
  ),
  writeFile(
    join(outputDirectory, "demo_사전검사.json"),
    JSON.stringify(preflight, null, 2),
    "utf8",
  ),
  writeFile(
    join(outputDirectory, "README.txt"),
    [
      "Logistics Office Automation 데모 파일",
      "",
      "1. demo_수기현황_0630.xlsx를 수기 현황으로 선택",
      "2. 20260701.xls를 CAPS 원본으로 선택",
      "3. demo_최종양식.xlsx를 최종 양식으로 선택",
      "4. 생성 시트가 '출근부찐' 시트 바로 뒤에 배치되는지 확인",
      "5. 파일 구조 사전검사 후 확인란을 선택하고 생성",
      "",
      "김건우는 장비/입고 음영, 테스트직원은 CAPS 누락, CAPS전용직원은 수기 누락 예시입니다.",
    ].join("\r\n"),
    "utf8",
  ),
]);

console.log(`Demo files created: ${outputDirectory}`);
