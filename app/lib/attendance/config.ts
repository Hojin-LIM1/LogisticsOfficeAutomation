import type { AttendanceConfig, TargetColumns } from "./types.ts";

const FORMULA_MODES = new Set(["xlookup", "index-match", "values"]);
const INVALID_SHEET_NAME = /[:\\/?*\[\]]/;
const TARGET_COLUMN_KEYS = [
  "workDate",
  "name",
  "position",
  "checkIn",
  "checkOut",
  "fingerprint",
  "summary",
  "note",
  "capsNote",
] as const;

export function validateColumns(columns: TargetColumns): string | null {
  const values = (Object.values(columns) as string[]).map((value) =>
    String(value).trim().toUpperCase(),
  );
  if (values.some((value) => !/^[A-Z]{1,3}$/.test(value))) {
    return "열 위치는 A, B, AA처럼 영문 열 문자로 입력해 주세요.";
  }
  if (new Set(values).size !== values.length) {
    return "각 항목의 열 위치가 서로 겹치지 않게 설정해 주세요.";
  }
  return null;
}

function validateSheetName(name: string, label: string, required = false) {
  if (!name) {
    if (required) throw new Error(`${label}을 입력해 주세요.`);
    return;
  }
  if (name.length > 31 || INVALID_SHEET_NAME.test(name)) {
    throw new Error(`${label}이 Excel 시트명 규칙에 맞지 않습니다: ${name}`);
  }
}

export function validateAttendanceConfig(input: AttendanceConfig): AttendanceConfig {
  if (!input || typeof input !== "object") {
    throw new Error("설정 정보를 읽을 수 없습니다.");
  }
  if (!input.targetColumns || typeof input.targetColumns !== "object") {
    throw new Error("대상 열 설정을 읽을 수 없습니다.");
  }
  const missingColumn = TARGET_COLUMN_KEYS.find(
    (key) => typeof input.targetColumns[key] !== "string",
  );
  if (missingColumn) throw new Error(`대상 열 설정이 누락되었습니다: ${missingColumn}`);
  if (!Array.isArray(input.highlightNames)) {
    throw new Error("강조 대상은 이름 목록이어야 합니다.");
  }
  const targetColumns = Object.fromEntries(
    TARGET_COLUMN_KEYS.map((key) => [
      key,
      String(input.targetColumns[key]).trim().toUpperCase(),
    ]),
  ) as TargetColumns;
  const columnError = validateColumns(targetColumns);
  if (columnError) throw new Error(columnError);

  const normalized: AttendanceConfig = {
    ...input,
    companyPrefix: String(input.companyPrefix ?? "").trim(),
    highlightNames: [...new Set(input.highlightNames.map((name) => String(name).trim()))]
      .filter(Boolean),
    workSheet: String(input.workSheet ?? "").trim(),
    targetSheet: String(input.targetSheet ?? "").trim(),
    templateSheet: String(input.templateSheet ?? "").trim(),
    outputAfterSheet: String(input.outputAfterSheet ?? "").trim(),
    dataStartRow: Number(input.dataStartRow),
    dataEndRow: Number(input.dataEndRow),
    timeToleranceMinutes: Number(input.timeToleranceMinutes),
    targetColumns,
  };

  validateSheetName(normalized.workSheet, "수기 시트명", true);
  validateSheetName(normalized.targetSheet, "대상 시트명", true);
  validateSheetName(normalized.templateSheet, "템플릿 시트명");
  validateSheetName(normalized.outputAfterSheet, "대상 시트 배치 기준");
  if (!Number.isInteger(normalized.dataStartRow) || normalized.dataStartRow < 1) {
    throw new Error("데이터 시작 행은 1 이상의 정수여야 합니다.");
  }
  if (!Number.isInteger(normalized.dataEndRow) || normalized.dataEndRow < 0) {
    throw new Error("데이터 마지막 행은 0 이상의 정수여야 합니다.");
  }
  if (normalized.dataEndRow > 0 && normalized.dataEndRow < normalized.dataStartRow) {
    throw new Error("데이터 마지막 행은 시작 행보다 앞설 수 없습니다.");
  }
  if (
    !Number.isInteger(normalized.timeToleranceMinutes) ||
    normalized.timeToleranceMinutes < 0 ||
    normalized.timeToleranceMinutes > 120
  ) {
    throw new Error("시간 허용 오차는 0~120분의 정수여야 합니다.");
  }
  if (!FORMULA_MODES.has(normalized.formulaMode)) {
    throw new Error(`지원하지 않는 Excel 호환 모드입니다: ${normalized.formulaMode}`);
  }
  return normalized;
}
