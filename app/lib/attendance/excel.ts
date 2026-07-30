"use client";
/* eslint-disable @typescript-eslint/no-explicit-any */

import JSZip from "jszip";
import * as XLSX from "xlsx";
import { assertSpreadsheetArchiveSafe } from "./archive-safety.ts";
import {
  validateAttendanceConfig,
} from "./config.ts";
import {
  aggregateCapsEvents,
  buildReportRows,
  findDuplicateManualNames,
  formatCapsSheetName,
  formatDisplayName,
  formatSheetDate,
  nextDate,
  normalizeName,
  normalizeTime,
  parseCapsDate,
  sameDate,
  summarize,
} from "./core.ts";
import { adjustFormulaForInsertedRows } from "./formula.ts";
import {
  inspectTemplateMutationSafety,
  type TemplateMutationSafety,
} from "./template-safety.ts";
import type {
  AttendanceConfig,
  AttendancePreflight,
  CapsEventRow,
  ManualAttendanceRow,
  ProcessingResult,
  ReportRow,
  ValidationIssue,
} from "./types.ts";

export { validateColumns } from "./config.ts";

type Matrix = unknown[][];
type XlsxPopulateModule = {
  fromDataAsync(data: ArrayBuffer): Promise<any>;
};

const WORK_HEADERS = {
  name: ["이름", "성명", "근로자명", "사원명"],
  section: ["구간", "소속구간", "조", "파트"],
  company: ["소속", "회사", "업체", "협력사"],
  category: ["구분", "직종", "유형", "직급구분"],
  manualIn: ["출근", "출근시간", "수기출근", "시작시간"],
  manualOut: ["퇴근", "퇴근시간", "수기퇴근", "종료시간"],
  note: ["비고", "원본비고", "특이사항", "메모"],
  side: ["방향", "좌우", "side"],
  nameYellow: ["이름노랑", "노란색", "이름강조", "nameyellow"],
  ocrConfidence: ["OCR신뢰도", "신뢰도", "ocrconfidence"],
  reviewRequired: ["검수필요", "검토필요", "reviewrequired"],
  targetRow: ["원본행", "대상행", "targetrow"],
};
const REQUIRED_WORK_HEADERS = [
  "name",
  "section",
  "category",
  "manualIn",
  "manualOut",
] as const;

const CAPS_HEADERS = {
  name: ["이름", "성명", "사원명", "출입자", "사용자명"],
  checkIn: ["출근", "출근시간", "입실", "입실시간", "최초출입"],
  checkOut: ["퇴근", "퇴근시간", "퇴실", "퇴실시간", "최종출입"],
  eventTime: ["시간", "출입시간", "출입일시", "발생시간", "일시"],
  eventType: ["구분", "출입구분", "상태", "이벤트", "출입상태"],
  workDate: ["근무일자", "근무일", "일자", "날짜", "출입일자"],
};

const TARGET_HEADERS = {
  name: ["이름", "성명", "작업자명"],
  workDate: ["근무일자", "근무일", "일자", "날짜"],
  position: ["직급", "직종", "역할"],
  checkIn: ["출근", "출근시간"],
  checkOut: ["퇴근", "퇴근시간"],
  fingerprint: ["지문"],
  note: ["비고"],
  summary: ["요약", "합계대상"],
  capsNote: ["CAPS특이사항", "캡스특이사항", "특이사항"],
};

export const MAX_FILE_SIZE_MB = 25;

type InputFileRole = "work" | "caps" | "target" | "attendanceTarget" | "capsTarget";

type AttendancePanelColumns = {
  section: number;
  company: number;
  name: number;
  manualIn: number;
  manualOut: number;
  note: number;
  category: number;
};

type DualAttendanceLayout = {
  headerRowIndex: number;
  dataStartRow: number;
  dataEndRow: number;
  capacity: number;
  panels: AttendancePanelColumns[];
};

export function validateInputFile(file: File, role: InputFileRole): string | null {
  const extension = file.name.split(".").at(-1)?.toLowerCase() ?? "";
  const allowed = role === "caps" ? ["xls", "xlsx"] : ["xlsx"];
  if (!allowed.includes(extension)) {
    const label = role === "caps"
      ? "CAPS 원본"
      : role === "work"
        ? "수기 현황"
        : role === "attendanceTarget"
          ? "월별 출근부 누적"
          : role === "capsTarget"
            ? "월별 CAPS 누적"
            : "최종 양식";
    return `${label} 파일은 ${allowed
      .map((item) => `.${item}`)
      .join(" 또는 ")} 형식만 지원합니다.`;
  }
  if (file.size > MAX_FILE_SIZE_MB * 1024 * 1024) {
    return `파일 크기는 ${MAX_FILE_SIZE_MB}MB 이하여야 합니다: ${file.name}`;
  }
  if (file.size === 0) return `비어 있는 파일입니다: ${file.name}`;
  return null;
}

function canonicalHeader(value: unknown): string {
  return String(value ?? "")
    .replace(/[\s\n\r_-]+/g, "")
    .toLowerCase();
}

function findAliasIndex(
  row: unknown[],
  aliases: string[],
  startColumn: number,
  endColumn: number,
): number {
  const candidates = aliases.map(canonicalHeader);
  for (let column = startColumn; column <= endColumn; column += 1) {
    if (candidates.includes(canonicalHeader(row[column]))) return column;
  }
  return -1;
}

function detectDualAttendanceLayout(matrix: Matrix): DualAttendanceLayout | null {
  for (let rowIndex = 0; rowIndex < Math.min(30, matrix.length); rowIndex += 1) {
    const row = matrix[rowIndex] ?? [];
    const sectionStarts = row
      .map((value, column) =>
        WORK_HEADERS.section.map(canonicalHeader).includes(canonicalHeader(value))
          ? column
          : -1,
      )
      .filter((column) => column >= 0);
    if (sectionStarts.length < 2) continue;

    const panels: AttendancePanelColumns[] = [];
    for (let panelIndex = 0; panelIndex < sectionStarts.length; panelIndex += 1) {
      const start = sectionStarts[panelIndex];
      const end = (sectionStarts[panelIndex + 1] ?? row.length) - 1;
      const panel = {
        section: findAliasIndex(row, WORK_HEADERS.section, start, end),
        company: findAliasIndex(row, WORK_HEADERS.company, start, end),
        name: findAliasIndex(row, WORK_HEADERS.name, start, end),
        manualIn: findAliasIndex(row, WORK_HEADERS.manualIn, start, end),
        manualOut: findAliasIndex(row, WORK_HEADERS.manualOut, start, end),
        note: findAliasIndex(row, WORK_HEADERS.note, start, end),
        category: findAliasIndex(row, WORK_HEADERS.category, start, end),
      };
      if (Object.values(panel).some((column) => column < 0)) break;
      panels.push(panel);
    }
    if (panels.length < 2) continue;
    const dataStartRow = rowIndex + 2;
    const protectedOffset = matrix
      .slice(rowIndex + 1)
      .findIndex((candidate) =>
        candidate.some((value) => PROTECTED_ROW_TEXT.test(String(value ?? ""))),
      );
    const dataEndRow = Math.max(
      dataStartRow,
      protectedOffset >= 0 ? rowIndex + 1 + protectedOffset : matrix.length,
    );
    return {
      headerRowIndex: rowIndex,
      dataStartRow,
      dataEndRow,
      capacity: (dataEndRow - dataStartRow + 1) * panels.length,
      panels,
    };
  }
  return null;
}

function findHeader(
  matrix: Matrix,
  aliases: Record<string, string[]>,
  required: string[],
): { rowIndex: number; indexes: Record<string, number> } {
  let best: { rowIndex: number; indexes: Record<string, number>; score: number } | null =
    null;

  matrix.slice(0, 30).forEach((row, rowIndex) => {
    const normalized = row.map(canonicalHeader);
    const indexes: Record<string, number> = {};
    for (const [key, names] of Object.entries(aliases)) {
      const candidates = names.map(canonicalHeader);
      const index = normalized.findIndex((cell) => candidates.includes(cell));
      if (index >= 0) indexes[key] = index;
    }
    const score = Object.keys(indexes).length;
    if (!best || score > best.score) best = { rowIndex, indexes, score };
  });

  if (!best) {
    throw new Error("엑셀 머리글 행을 찾지 못했습니다.");
  }
  const resolved = best as {
    rowIndex: number;
    indexes: Record<string, number>;
    score: number;
  };
  const missing = required.filter((key) => resolved.indexes[key] === undefined);
  if (missing.length) {
    throw new Error(
      `필수 열을 찾지 못했습니다: ${missing.join(", ")}. 엑셀 머리글을 확인해 주세요.`,
    );
  }

  return resolved;
}

async function safeFileBuffer(file: File): Promise<ArrayBuffer> {
  const data = await file.arrayBuffer();
  assertSpreadsheetArchiveSafe(data, file.name);
  return data;
}

async function readWorkbook(file: File): Promise<XLSX.WorkBook> {
  try {
    return XLSX.read(await safeFileBuffer(file), {
      type: "array",
      cellDates: true,
      cellStyles: true,
      raw: true,
    });
  } catch {
    throw new Error(
      `엑셀 파일을 열 수 없습니다. 암호화되었거나 손상된 파일인지 확인해 주세요: ${file.name}`,
    );
  }
}

async function normalizeSpreadsheetMlPrefixes(data: ArrayBuffer): Promise<ArrayBuffer> {
  const zip = await JSZip.loadAsync(data);
  let changed = false;
  const spreadsheetNamespace =
    "http://schemas.openxmlformats.org/spreadsheetml/2006/main";
  const candidates = Object.keys(zip.files).filter(
    (name) => name.startsWith("xl/") && name.endsWith(".xml"),
  );
  await Promise.all(
    candidates.map(async (name) => {
      const file = zip.file(name);
      if (!file) return;
      const xml = await file.async("string");
      if (!xml.includes(`xmlns:x="${spreadsheetNamespace}"`)) return;
      const normalized = xml
        .replace(/<(\/?)x:/g, "<$1")
        .replace(`xmlns:x="${spreadsheetNamespace}"`, `xmlns="${spreadsheetNamespace}"`);
      if (normalized !== xml) {
        zip.file(name, normalized);
        changed = true;
      }
    }),
  );
  if (!changed) return data;
  return zip.generateAsync({ type: "arraybuffer" });
}

function resolveSheetName(workbook: XLSX.WorkBook, preferredSheet = ""): string {
  if (preferredSheet) {
    if (!workbook.SheetNames.includes(preferredSheet)) {
      throw new Error(
        `시트를 찾을 수 없습니다: ${preferredSheet}. 사용 가능한 시트: ${workbook.SheetNames.join(
          ", ",
        )}`,
      );
    }
    return preferredSheet;
  }
  return workbook.SheetNames[0] ?? "";
}

function resolveCapsInputSheetName(
  workbook: XLSX.WorkBook,
  capsDate: Date,
): string {
  const datedSheet = formatCapsSheetName(capsDate);
  return workbook.SheetNames.includes(datedSheet)
    ? datedSheet
    : resolveSheetName(workbook);
}

function readMatrix(workbook: XLSX.WorkBook, preferredSheet = ""): Matrix {
  const sheetName = resolveSheetName(workbook, preferredSheet);
  const sheet = workbook.Sheets[sheetName];
  if (!sheet) throw new Error(`시트를 찾을 수 없습니다: ${preferredSheet}`);
  return XLSX.utils.sheet_to_json(sheet, { header: 1, defval: null, raw: true });
}

function parseDateValue(value: unknown): Date | null {
  if (value instanceof Date && !Number.isNaN(value.getTime())) {
    return new Date(value.getFullYear(), value.getMonth(), value.getDate());
  }
  if (typeof value === "number" && Number.isFinite(value) && value >= 20_000) {
    const decoded = XLSX.SSF.parse_date_code(value);
    return decoded ? new Date(decoded.y, decoded.m - 1, decoded.d) : null;
  }
  const text = String(value ?? "").trim();
  const matched = text.match(
    /(?:^|\D)(20\d{2})\s*(?:년|[-./])\s*(\d{1,2})\s*(?:월|[-./])\s*(\d{1,2})(?:일|\D|$)/,
  );
  if (!matched) return null;
  const year = Number(matched[1]);
  const month = Number(matched[2]);
  const day = Number(matched[3]);
  const parsed = new Date(year, month - 1, day);
  if (
    parsed.getFullYear() !== year ||
    parsed.getMonth() !== month - 1 ||
    parsed.getDate() !== day
  ) {
    return null;
  }
  return parsed;
}

function detectWorkDate(matrix: Matrix, headerRowIndex: number): Date {
  const scanEnd = Math.min(matrix.length, Math.max(12, headerRowIndex + 1));
  const labeledDates: Date[] = [];
  const areaDates: Date[] = [];
  for (let row = 0; row < scanEnd; row += 1) {
    for (let column = 0; column < Math.min(10, matrix[row]?.length ?? 0); column += 1) {
      const cell = matrix[row][column];
      const parsed = parseDateValue(cell);
      if (parsed) areaDates.push(parsed);
      if (/근무일자|작업일자|근무일|일자/.test(String(cell ?? ""))) {
        for (let offset = 0; offset <= 3; offset += 1) {
          const labeled = parseDateValue(matrix[row][column + offset]);
          if (labeled) labeledDates.push(labeled);
        }
      }
    }
  }
  const uniqueDates = (dates: Date[]) =>
    new Map(dates.map((date) => [formatIsoDate(date), date] as const));
  const labeled = uniqueDates(labeledDates);
  if (labeled.size === 1) return [...labeled.values()][0];
  if (labeled.size > 1) {
    throw new Error(
      `근무일자 라벨 주변에서 서로 다른 날짜를 찾았습니다: ${[...labeled.keys()].join(", ")}`,
    );
  }
  const detected = uniqueDates(areaDates);
  if (detected.size === 1) return [...detected.values()][0];
  if (detected.size > 1) {
    throw new Error(
      `수기 현황 왼쪽 상단에서 여러 날짜를 찾았습니다: ${[...detected.keys()].join(", ")}. 근무일자 라벨을 확인해 주세요.`,
    );
  }
  throw new Error(
    "수기 현황 시트 왼쪽 상단에서 근무일자를 찾지 못했습니다. 2026-07-13 형식의 날짜를 확인해 주세요.",
  );
}

function formatIsoDate(date: Date): string {
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, "0")}-${String(
    date.getDate(),
  ).padStart(2, "0")}`;
}

function assertCapsDateFollowsWorkDate(workDate: Date, capsDate: Date) {
  if (!sameDate(nextDate(workDate), capsDate)) {
    throw new Error(
      `근무일자와 CAPS 날짜가 이어지지 않습니다. 수기 ${formatIsoDate(workDate)} / CAPS ${formatIsoDate(capsDate)}`,
    );
  }
}

function detectedColumns(indexes: Record<string, number>): Record<string, string> {
  return Object.fromEntries(
    Object.entries(indexes).map(([key, index]) => [key, XLSX.utils.encode_col(index)]),
  );
}

function normalizeTimeCell(
  value: unknown,
  fileLabel: "수기" | "CAPS",
  fieldLabel: string,
  sourceRow: number,
): string | null {
  if (value === null || value === undefined || String(value).trim() === "") return null;
  const text = String(value).trim();
  if (/^20\d{2}-\d{2}-\d{2}T.*(?:Z|[+-]\d{2}:?\d{2})$/i.test(text)) {
    throw new Error(
      `${fileLabel} ${sourceRow}행 ${fieldLabel}에서 시간대가 포함된 날짜·시간을 감지했습니다: ${text}. UTC/KST 귀속 정책을 확정한 뒤 처리해 주세요.`,
    );
  }
  const normalized = normalizeTime(value);
  if (!normalized) {
    throw new Error(
      `${fileLabel} ${sourceRow}행 ${fieldLabel} 시간을 해석할 수 없습니다: ${text}`,
    );
  }
  return normalized;
}

function assertUniqueManualNames(rows: ManualAttendanceRow[], prefix: string) {
  const duplicates = findDuplicateManualNames(rows, prefix);
  if (!duplicates.length) return;
  const detail = duplicates
    .slice(0, 5)
    .map(({ name, sourceRows }) => `${name}(${sourceRows.join("·")}행)`)
    .join(", ");
  throw new Error(
    `수기 명단에 정규화 후 같은 이름이 중복됩니다: ${detail}. 동명이인 또는 중복 행을 구분할 사번 정책을 확정해 주세요.`,
  );
}

function booleanValue(value: unknown): boolean {
  return /^(?:true|1|y|yes|예|필요|노랑)$/i.test(String(value ?? "").trim());
}

function isYellowNameCell(
  sheet: XLSX.WorkSheet | undefined,
  sourceRow: number,
  columnIndex: number,
): boolean {
  if (!sheet || columnIndex < 0) return false;
  const cell = sheet[XLSX.utils.encode_cell({ r: sourceRow - 1, c: columnIndex })];
  const styleText = JSON.stringify(cell?.s ?? {}).toUpperCase();
  return /(?:FFFF00|FFF2CC|FFD966|FFEB9C|FFFF99)/.test(styleText);
}

function indexedValue(row: unknown[], indexes: Record<string, number>, key: string): unknown {
  const index = indexes[key];
  return index === undefined ? null : row[index];
}

function parseManualRows(
  matrix: Matrix,
  sourceSheet?: XLSX.WorkSheet,
): ManualAttendanceRow[] {
  const dualLayout = detectDualAttendanceLayout(matrix);
  if (dualLayout) {
    const rows: ManualAttendanceRow[] = [];
    dualLayout.panels.forEach((panel, panelIndex) => {
      let inheritedSection = "";
      matrix.slice(dualLayout.headerRowIndex + 1).forEach((row, index) => {
        const sourceRow = dualLayout.dataStartRow + index;
        const section = String(row[panel.section] ?? "").trim();
        if (section) inheritedSection = section;
        const name = String(row[panel.name] ?? "").trim();
        if (!name || /합계|총원/.test(name)) return;
        rows.push({
          sourceRow,
          name,
          section: inheritedSection,
          company: String(row[panel.company] ?? "").trim(),
          category: String(row[panel.category] ?? "").trim(),
          note: String(row[panel.note] ?? "").trim(),
          panelIndex,
          side: panelIndex === 0 ? "left" : "right",
          nameYellow: isYellowNameCell(sourceSheet, sourceRow, panel.name),
          manualIn: normalizeTimeCell(
            row[panel.manualIn],
            "수기",
            "출근",
            sourceRow,
          ),
          manualOut: normalizeTimeCell(
            row[panel.manualOut],
            "수기",
            "퇴근",
            sourceRow,
          ),
        });
      });
    });
    if (!rows.length) throw new Error("수기 출퇴근현황에서 대상 인원을 찾지 못했습니다.");
    return rows;
  }

  const { rowIndex, indexes } = findHeader(matrix, WORK_HEADERS, [
    ...REQUIRED_WORK_HEADERS,
  ]);
  const rows: ManualAttendanceRow[] = [];
  let inheritedSection = "";

  matrix.slice(rowIndex + 1).forEach((row, index) => {
    const physicalSourceRow = rowIndex + index + 2;
    const requestedTargetRow = Number(indexedValue(row, indexes, "targetRow"));
    const sourceRow =
      Number.isInteger(requestedTargetRow) && requestedTargetRow > 0
        ? requestedTargetRow
        : physicalSourceRow;
    const section = String(row[indexes.section] ?? "").trim();
    if (section) inheritedSection = section;
    const name = String(row[indexes.name] ?? "").trim();
    if (!name || /합계|총원/.test(name)) return;
    rows.push({
      sourceRow,
      name,
      section: inheritedSection,
      company: String(row[indexes.company] ?? "").trim(),
      category: String(row[indexes.category] ?? "").trim(),
      note: String(row[indexes.note] ?? "").trim(),
      panelIndex:
        String(indexedValue(row, indexes, "side") ?? "").trim().toLowerCase() === "right"
          ? 1
          : 0,
      side:
        String(indexedValue(row, indexes, "side") ?? "").trim().toLowerCase() === "right"
          ? "right"
          : "left",
      nameYellow:
        booleanValue(indexedValue(row, indexes, "nameYellow")) ||
        isYellowNameCell(sourceSheet, physicalSourceRow, indexes.name),
      ocrConfidence: Number.isFinite(Number(indexedValue(row, indexes, "ocrConfidence")))
        ? Number(indexedValue(row, indexes, "ocrConfidence"))
        : null,
      reviewRequired: booleanValue(indexedValue(row, indexes, "reviewRequired")),
      manualIn: normalizeTimeCell(row[indexes.manualIn], "수기", "출근", sourceRow),
      manualOut: normalizeTimeCell(row[indexes.manualOut], "수기", "퇴근", sourceRow),
    });
  });

  if (!rows.length) throw new Error("수기 출퇴근현황에서 대상 인원을 찾지 못했습니다.");
  return rows;
}

function parseCapsRows(matrix: Matrix, workDate?: Date): CapsEventRow[] {
  const { rowIndex, indexes } = findHeader(matrix, CAPS_HEADERS, ["name"]);
  if (
    indexes.checkIn === undefined &&
    indexes.checkOut === undefined &&
    indexes.eventTime === undefined
  ) {
    throw new Error("CAPS 파일에서 출입 시간 열을 찾지 못했습니다.");
  }

  const rows: CapsEventRow[] = [];
  let namedRowCount = 0;
  let datedRowCount = 0;
  let matchingDateRowCount = 0;
  let inheritedCapsDate: Date | null = null;
  matrix.slice(rowIndex + 1).forEach((row, index) => {
    const sourceRow = rowIndex + index + 2;
    const parsedRowDate =
      indexes.workDate === undefined ? null : parseDateValue(row[indexes.workDate]);
    if (parsedRowDate) inheritedCapsDate = parsedRowDate;
    const name = String(row[indexes.name] ?? "").trim();
    if (!name || /합계|총원/.test(name)) return;
    namedRowCount += 1;
    const rowDate = indexes.workDate === undefined ? null : inheritedCapsDate;
    if (rowDate) {
      datedRowCount += 1;
      if (workDate && !sameDate(rowDate, workDate)) return;
      matchingDateRowCount += 1;
    } else if (workDate && indexes.workDate !== undefined) {
      return;
    }
    const parsed = {
      sourceRow,
      name,
      checkIn: normalizeTimeCell(row[indexes.checkIn], "CAPS", "출근", sourceRow),
      checkOut: normalizeTimeCell(row[indexes.checkOut], "CAPS", "퇴근", sourceRow),
      eventTime: normalizeTimeCell(row[indexes.eventTime], "CAPS", "출입", sourceRow),
      eventType: String(row[indexes.eventType] ?? "").trim(),
    };
    if (!parsed.checkIn && !parsed.checkOut && !parsed.eventTime) return;
    rows.push(parsed);
  });

  if (!namedRowCount) throw new Error("CAPS 파일에서 출입 대상자를 찾지 못했습니다.");
  if (workDate && datedRowCount > 0 && matchingDateRowCount === 0) {
    throw new Error(
      `CAPS 원본에서 사진 근무일자 ${formatIsoDate(workDate)}와 일치하는 행을 찾지 못했습니다.`,
    );
  }
  return rows;
}

function columnNumber(column: string): number {
  return [...column.toUpperCase()].reduce(
    (sum, character) => sum * 26 + character.charCodeAt(0) - 64,
    0,
  );
}

function quoteSheetName(name: string): string {
  return `'${name.replaceAll("'", "''")}'`;
}

function formulaFor(
  rowNumber: number,
  nameColumn: string,
  capsSheetName: string,
  returnColumn: "B" | "C",
  prefix: string,
  mode: AttendanceConfig["formulaMode"],
  manualValue: string | null,
): string {
  void prefix;
  const safeManualValue = String(manualValue ?? "").replaceAll('"', '""');
  const manualExpression = `"${safeManualValue}"`;
  const lookupName = `${nameColumn}${rowNumber}`;
  if (mode === "index-match") {
    const lookup = `INDEX(${quoteSheetName(
      capsSheetName,
    )}!$${returnColumn}:$${returnColumn},MATCH(${lookupName},${quoteSheetName(
      capsSheetName,
    )}!$A:$A,0))`;
    return `IFERROR(IF(${lookup}="",${manualExpression},${lookup}),${manualExpression})`;
  }
  const lookup = `XLOOKUP(${lookupName},${quoteSheetName(
    capsSheetName,
  )}!$A:$A,${quoteSheetName(capsSheetName)}!$${returnColumn}:$${returnColumn},"")`;
  return `IF(${lookup}="",${manualExpression},${lookup})`;
}

const CELL_STYLE_KEYS = [
  "bold",
  "italic",
  "underline",
  "strikethrough",
  "fontSize",
  "fontFamily",
  "fontColor",
  "fill",
  "horizontalAlignment",
  "verticalAlignment",
  "wrapText",
  "shrinkToFit",
  "textRotation",
  "numberFormat",
  "border",
];

const EXCEL_MAX_ROW_HEIGHT = 409.5;
const EXCEL_MAX_COLUMN_WIDTH = 255;

function normalizedSheetDimension(
  value: unknown,
  maximum: number,
): number | undefined {
  const numeric =
    typeof value === "number"
      ? value
      : typeof value === "string" && value.trim()
        ? Number(value)
        : Number.NaN;
  return Number.isFinite(numeric) && numeric >= 0 && numeric <= maximum
    ? numeric
    : undefined;
}

function copyRowHeight(source: any, target: any) {
  const height = normalizedSheetDimension(
    source.height(),
    EXCEL_MAX_ROW_HEIGHT,
  );
  if (height !== undefined) target.height(height);
}

function copyRowStyle(sheet: any, sourceRow: number, targetRow: number, columns: string[]) {
  if (sourceRow === targetRow) return;
  const source = sheet.row(sourceRow);
  const target = sheet.row(targetRow);
  copyRowHeight(source, target);
  for (const column of columns) {
    const sourceCell = sheet.cell(`${column}${sourceRow}`);
    const targetCell = sheet.cell(`${column}${targetRow}`);
    targetCell.style(sourceCell.style(CELL_STYLE_KEYS));
  }
}

function preferredTemplateSheetName(
  sheetNames: string[],
  config: AttendanceConfig,
): string {
  const configured = config.templateSheet.trim();
  if (configured && sheetNames.includes(configured)) return configured;
  const latestDated = sheetNames
    .filter((name) => /^\d{4}$/.test(name) && name !== config.targetSheet)
    .sort((left, right) => right.localeCompare(left))[0];
  if (latestDated) return latestDated;
  if (config.outputAfterSheet && sheetNames.includes(config.outputAfterSheet)) {
    return config.outputAfterSheet;
  }
  return sheetNames.find((name) => name !== config.targetSheet) ?? sheetNames[0] ?? "";
}

function matrixFromPopulateSheet(sheet: any): Matrix {
  const endCell = sheet.usedRange()?.endCell?.();
  const maxRow = Math.min(1_000, Math.max(1, Number(endCell?.rowNumber?.() ?? 1)));
  const maxColumn = Math.min(
    100,
    Math.max(1, Number(endCell?.columnNumber?.() ?? 1)),
  );
  return Array.from({ length: maxRow }, (_, row) =>
    Array.from(
      { length: maxColumn },
      (_, column) => sheet.cell(row + 1, column + 1).value() ?? null,
    ),
  );
}

function copySheetDimensions(source: any, target: any) {
  const endCell = source.usedRange()?.endCell?.();
  const maxRow = Number(endCell?.rowNumber?.() ?? 1);
  const maxColumn = Number(endCell?.columnNumber?.() ?? 1);
  for (let row = 1; row <= maxRow; row += 1) {
    copyRowHeight(source.row(row), target.row(row));
  }
  for (let column = 1; column <= maxColumn; column += 1) {
    const width = normalizedSheetDimension(
      source.column(column).width(),
      EXCEL_MAX_COLUMN_WIDTH,
    );
    if (width !== undefined) target.column(column).width(width);
  }
}

function ensureTargetSheet(workbook: any, config: AttendanceConfig): any {
  const existing = workbook.sheet(config.targetSheet);
  const sheetNames = (workbook.sheets() as any[]).map((sheet) => sheet.name());
  const templateName = preferredTemplateSheetName(sheetNames, config);
  const template = templateName ? workbook.sheet(templateName) : null;
  if (existing) return existing;

  if (!template) throw new Error("대상 시트와 복사할 템플릿 시트를 찾지 못했습니다.");
  const cloned = workbook.cloneSheet(template, config.targetSheet);
  copySheetDimensions(template, cloned);
  return cloned;
}

function placeSheetAfter(workbook: any, sheet: any, anchorName: string) {
  if (!anchorName || sheet.name() === anchorName) return;
  const anchor = workbook.sheet(anchorName);
  if (!anchor) return;
  const sheets = workbook.sheets() as any[];
  const anchorIndex = sheets.indexOf(anchor);
  const nextSheet = sheets[anchorIndex + 1];
  if (nextSheet && nextSheet !== sheet) sheet.move(nextSheet);
  else if (!nextSheet) sheet.move();
}

function placeDatedSheetLatestFirst(workbook: any, sheet: any) {
  const sheets = workbook.sheets() as any[];
  const firstDated = sheets.find(
    (candidate) => candidate !== sheet && /^\d{4}$/.test(candidate.name()),
  );
  // xlsx-populate는 앞에 있던 시트를 바로 다음 시트 앞으로 move하면
  // 내부 splice 인덱스가 밀려 오히려 뒤로 보낸다. 이미 최신 위치면 건드리지 않는다.
  if (firstDated && sheets.indexOf(sheet) > sheets.indexOf(firstDated)) {
    sheet.move(firstDated);
  }
}

function writeCapsReference(
  workbook: any,
  sheetName: string,
  caps: Map<string, any>,
  prefix: string,
) {
  const previous = workbook.sheet(sheetName);
  const sheet = previous ?? workbook.addSheet(sheetName);
  const previousEnd = Number(sheet.usedRange()?.endCell()?.rowNumber?.() ?? 1);
  for (let row = 1; row <= previousEnd; row += 1) {
    sheet.range(`A${row}:C${row}`).value(null);
  }
  sheet.cell("A1").value("이름");
  sheet.cell("B1").value("최초 출근");
  sheet.cell("C1").value("최종 퇴근");
  sheet.range("A1:C1").style({
    bold: true,
    fill: "17324D",
    fontColor: "FFFFFF",
    horizontalAlignment: "center",
  });

  [...caps.values()]
    .sort((a, b) => a.name.localeCompare(b.name, "ko"))
    .forEach((record, index) => {
      const row = index + 2;
      sheet.cell(`A${row}`).value(formatDisplayName(record.name, prefix));
      sheet.cell(`B${row}`).value(record.checkIn ?? null);
      sheet.cell(`C${row}`).value(record.checkOut ?? null);
      sheet.range(`B${row}:C${row}`).style("numberFormat", "hh:mm");
    });
  sheet.column("A").width(18);
  sheet.column("B").width(14);
  sheet.column("C").width(14);
}

const PROTECTED_ROW_TEXT = /합계|총원|서명|결재|승인/;

function findProtectedBoundary(sheet: any, config: AttendanceConfig): number | null {
  const maxRow = Number(
    sheet.usedRange()?.endCell()?.rowNumber?.() ?? config.dataStartRow,
  );
  const columns = Object.values(config.targetColumns) as string[];
  for (let row = config.dataStartRow; row <= maxRow; row += 1) {
    if (
      columns.some((column) =>
        PROTECTED_ROW_TEXT.test(String(sheet.cell(`${column}${row}`).value() ?? "")),
      )
    ) {
      return row;
    }
  }
  return null;
}

function movedMergeAddress(address: string, startRow: number, count: number): string {
  const range = XLSX.utils.decode_range(address);
  if (range.e.r + 1 < startRow) return address;
  if (range.s.r + 1 >= startRow) range.s.r += count;
  range.e.r += count;
  return XLSX.utils.encode_range(range);
}

function insertRowsBefore(sheet: any, startRow: number, count: number) {
  if (count <= 0) return;
  const usedEnd = sheet.usedRange()?.endCell?.();
  const maxRow = Number(usedEnd?.rowNumber?.() ?? startRow);
  const maxColumn = Number(usedEnd?.columnNumber?.() ?? 1);
  const mergeAddresses = Object.keys(sheet._mergeCells ?? {}) as string[];
  const affectedMerges = mergeAddresses.filter((address) => {
    const range = XLSX.utils.decode_range(address);
    return range.e.r + 1 >= startRow;
  });
  for (const address of affectedMerges) sheet.range(address).merged(false);

  for (let row = 1; row < startRow; row += 1) {
    for (let column = 1; column <= maxColumn; column += 1) {
      const cell = sheet.cell(row, column);
      const formula = cell.formula();
      if (formula) {
        cell.formula(
          adjustFormulaForInsertedRows(formula, sheet.name(), startRow, count),
        );
      }
    }
  }

  for (let row = maxRow; row >= startRow; row -= 1) {
    copyRowHeight(sheet.row(row), sheet.row(row + count));
    for (let column = 1; column <= maxColumn; column += 1) {
      const source = sheet.cell(row, column);
      const target = sheet.cell(row + count, column);
      target.style(source.style(CELL_STYLE_KEYS));
      const formula = source.formula();
      if (formula) {
        target.formula(
          adjustFormulaForInsertedRows(formula, sheet.name(), startRow, count),
        );
      } else {
        target.value(source.value());
      }
    }
  }

  for (let row = startRow; row < startRow + count; row += 1) {
    for (let column = 1; column <= maxColumn; column += 1) {
      sheet.cell(row, column).value(null);
    }
  }
  for (const address of affectedMerges) {
    sheet.range(movedMergeAddress(address, startRow, count)).merged(true);
  }
}

function fillSignature(fill: unknown): string {
  if (!fill) return "";
  if (typeof fill === "string") return fill.replace(/^#/, "").toUpperCase();
  const serialized = JSON.stringify(fill).toUpperCase();
  const colors = serialized.match(/[A-F0-9]{6,8}/g);
  return colors?.at(-1)?.slice(-6) ?? serialized;
}

function usableFill(fill: unknown): boolean {
  const signature = fillSignature(fill);
  return Boolean(signature) && signature !== "{}" && signature !== "FFFFFF";
}

function sameFill(actual: unknown, expected: unknown): boolean {
  return fillSignature(actual) === fillSignature(expected);
}

function escapedPattern(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function findTemplateFill(
  sheet: any,
  matcher: RegExp,
  columns: string[],
  startRow: number,
  fallback: string,
): unknown {
  const maxRow = Number(sheet.usedRange()?.endCell()?.rowNumber?.() ?? startRow);
  for (let row = startRow; row <= maxRow; row += 1) {
    const rowText = columns
      .map((column) => String(sheet.cell(`${column}${row}`).value() ?? ""))
      .join(" ");
    if (!matcher.test(rowText)) continue;
    for (const column of columns) {
      const fill = sheet.cell(`${column}${row}`).style("fill");
      if (usableFill(fill)) return fill;
    }
  }
  return fallback;
}

function findExistingDataEnd(
  sheet: any,
  nameColumn: string,
  startRow: number,
  limitRow: number,
): number {
  let end = startRow - 1;
  let blankRun = 0;
  for (let row = startRow; row <= limitRow; row += 1) {
    const value = String(sheet.cell(`${nameColumn}${row}`).value() ?? "").trim();
    if (value && !PROTECTED_ROW_TEXT.test(value)) {
      end = row;
      blankRun = 0;
    } else if (end >= startRow) {
      blankRun += 1;
      if (blankRun >= 2) break;
    }
  }
  return end;
}

function protectedBoundaryFromMatrix(matrix: Matrix, startRow: number): number | null {
  for (let index = Math.max(0, startRow - 1); index < matrix.length; index += 1) {
    if (matrix[index].some((value) => PROTECTED_ROW_TEXT.test(String(value ?? "")))) {
      return index + 1;
    }
  }
  return null;
}

function attendanceDateLabel(date: Date): string {
  const weekdays = ["일요일", "월요일", "화요일", "수요일", "목요일", "금요일", "토요일"];
  return `일자 : ${formatIsoDate(date)}(${weekdays[date.getDay()]})`;
}

function dualPanelLabel(panelIndex: number): string {
  if (panelIndex === 0) return "왼쪽";
  if (panelIndex === 1) return "오른쪽";
  return `${panelIndex + 1}번째 영역`;
}

function writeDualAttendanceRows(
  sheet: any,
  rows: ReportRow[],
  layout: DualAttendanceLayout,
): ValidationIssue[] {
  if (rows.length > layout.capacity) {
    throw new Error(
      `2단 출근부 양식은 최대 ${layout.capacity}명까지 입력할 수 있지만 예상 인원은 ${rows.length}명입니다. 행을 임의로 늘리지 않고 처리를 중단했습니다.`,
    );
  }

  if (sheet.cell("A2").value() !== undefined) {
    sheet.cell("A2").value(attendanceDateLabel(rows[0]?.workDate ?? new Date()));
  }

  const templateCategoryFills = new Map<string, unknown>();
  let templatePartTimeFill: unknown = null;
  const existingTemplateEndRow = Math.min(
    layout.dataEndRow,
    Number(sheet.usedRange()?.endCell()?.rowNumber?.() ?? layout.dataEndRow),
  );
  for (const panel of layout.panels) {
    let inheritedTemplateSection = "";
    for (let row = layout.dataStartRow; row <= existingTemplateEndRow; row += 1) {
      const category = String(sheet.cell(row, panel.category + 1).value() ?? "")
        .replace(/\s+/g, "")
        .trim();
      const fill = sheet.cell(row, panel.category + 1).style("fill");
      const sectionValue = String(sheet.cell(row, panel.section + 1).value() ?? "");
      if (sectionValue.trim()) inheritedTemplateSection = sectionValue;
      const isTemplatePartTime = /파트\s*(?:TIME|타임)/i.test(inheritedTemplateSection);
      if (
        category &&
        !isTemplatePartTime &&
        usableFill(fill) &&
        !templateCategoryFills.has(category)
      ) {
        templateCategoryFills.set(category, fill);
      }
      if (isTemplatePartTime && usableFill(fill)) {
        templatePartTimeFill = fill;
      }
    }
  }

  const sectionColumns = new Set(layout.panels.map((panel) => panel.section));
  const existingMerges = Object.keys(sheet._mergeCells ?? {}) as string[];
  for (const address of existingMerges) {
    const range = XLSX.utils.decode_range(address);
    const intersectsData =
      range.e.r + 1 >= layout.dataStartRow && range.s.r + 1 <= layout.dataEndRow;
    if (
      intersectsData &&
      range.s.c === range.e.c &&
      sectionColumns.has(range.s.c)
    ) {
      sheet.range(address).merged(false);
    }
  }

  for (const panel of layout.panels) {
    const writableColumns = [
      panel.section,
      panel.company,
      panel.name,
      panel.manualIn,
      panel.manualOut,
      panel.note,
      panel.category,
    ];
    for (let row = layout.dataStartRow; row <= existingTemplateEndRow; row += 1) {
      for (const column of writableColumns) {
        const cell = sheet.cell(row, column + 1);
        // 이미 비어 있는 양식 셀을 다시 쓰면 xlsx-populate가 빈 fill 정의를 만들 수 있다.
        // 기존 값이 있는 셀만 지워 원본 양식과 표준 XLSX 스타일 구조를 보존한다.
        if (cell.value() !== undefined && cell.value() !== null) cell.value(null);
      }
    }
  }

  const assigned = new Map<ReportRow, { panelIndex: number; row: number }>();
  const occupied = layout.panels.map(() => new Set<number>());
  const pending: ReportRow[] = [];
  const placementIssues: ValidationIssue[] = [];

  for (const record of rows) {
    const panelIndex = record.panelIndex;
    if (
      panelIndex >= 0 &&
      panelIndex < layout.panels.length &&
      record.sourceRow >= layout.dataStartRow &&
      record.sourceRow <= layout.dataEndRow &&
      !occupied[panelIndex].has(record.sourceRow)
    ) {
      occupied[panelIndex].add(record.sourceRow);
      assigned.set(record, { panelIndex, row: record.sourceRow });
    } else {
      pending.push(record);
    }
  }

  const freeSlots = () =>
    layout.panels.flatMap((_, panelIndex) =>
      Array.from(
        { length: layout.dataEndRow - layout.dataStartRow + 1 },
        (_, offset) => ({ panelIndex, row: layout.dataStartRow + offset }),
      ).filter((slot) => !occupied[panelIndex].has(slot.row)),
    );

  for (const record of pending) {
    const available = freeSlots();
    const preferred = available.find(
      (slot) => record.panelIndex < 0 || slot.panelIndex === record.panelIndex,
    );
    const selected = preferred ?? available[0];
    if (!selected) {
      throw new Error(
        `2단 출근부의 빈 입력 칸이 부족해 '${record.lookupName}'을(를) 배치할 수 없습니다.`,
      );
    }
    if (
      record.panelIndex >= 0 &&
      record.panelIndex < layout.panels.length &&
      selected.panelIndex !== record.panelIndex
    ) {
      placementIssues.push({
        category: "OCR 검수 필요",
        name: record.lookupName,
        detail: `${dualPanelLabel(record.panelIndex)} 입력 칸이 가득 차 ${dualPanelLabel(
          selected.panelIndex,
        )} 빈 칸으로 자동 배치했습니다. 원본 사진의 좌우 위치를 확인해 주세요.`,
        sourceRow: record.sourceRow,
        sheetName: sheet.name(),
        actionRequired: true,
      });
    }
    occupied[selected.panelIndex].add(selected.row);
    assigned.set(record, selected);
  }

  for (const record of rows) {
    const slot = assigned.get(record);
    if (!slot) continue;
    const panel = layout.panels[slot.panelIndex];
    const companyCell = sheet.cell(slot.row, panel.company + 1).value(record.company);
    companyCell.style("fontColor", record.company.includes("한울") ? "0000CC" : "000000");
    const nameCell = sheet.cell(slot.row, panel.name + 1).value(record.lookupName);
    nameCell.style("fill", record.manualHighlighted ? "FFFF00" : "FFFFFF");
    sheet.cell(slot.row, panel.manualIn + 1).value(record.manualIn ?? null);
    sheet.cell(slot.row, panel.manualOut + 1).value(record.manualOut ?? null);
    sheet.cell(slot.row, panel.note + 1).value(record.attendanceNote || null);
    const categoryCell = sheet.cell(slot.row, panel.category + 1).value(record.category);
    const compactCategory = record.category.replace(/\s+/g, "");
    const categoryFill = record.partTime
      ? templatePartTimeFill || "00B0F0"
      : templateCategoryFills.get(compactCategory) ?? (compactCategory.includes("장비/재고")
        ? "F4B183"
        : compactCategory.includes("장비/입고") || compactCategory.includes("장비/출고")
          ? "9DC3E6"
          : compactCategory.includes("관리")
            ? "C6E0B4"
            : "FFFFFF");
    categoryCell.style("fill", categoryFill);
  }

  layout.panels.forEach((panel, panelIndex) => {
    const panelRows = rows
      .map((record) => ({ record, slot: assigned.get(record) }))
      .filter(
        (item): item is { record: ReportRow; slot: { panelIndex: number; row: number } } =>
          Boolean(item.slot && item.slot.panelIndex === panelIndex),
      )
      .sort((left, right) => left.slot.row - right.slot.row);
    let runStart = 0;
    while (runStart < panelRows.length) {
      let runEnd = runStart;
      const section = panelRows[runStart].record.section.trim();
      while (
        runEnd + 1 < panelRows.length &&
        panelRows[runEnd + 1].record.section.trim() === section &&
        panelRows[runEnd + 1].slot.row === panelRows[runEnd].slot.row + 1
      ) {
        runEnd += 1;
      }
      const firstRow = panelRows[runStart].slot.row;
      const lastRow = panelRows[runEnd].slot.row;
      const sectionCell = sheet.cell(firstRow, panel.section + 1).value(section);
      sectionCell.style({ wrapText: true, verticalAlignment: "center" });
      if (section && lastRow > firstRow) {
        sheet.range(firstRow, panel.section + 1, lastRow, panel.section + 1).merged(true);
      }
      runStart = runEnd + 1;
    }
  });

  return placementIssues;
}

function resolveTargetConfig(sheet: any, config: AttendanceConfig): AttendanceConfig {
  const matrix = matrixFromPopulateSheet(sheet);
  const header = findHeader(matrix, TARGET_HEADERS, [
    "name",
    "workDate",
    "position",
    "checkIn",
    "checkOut",
    "summary",
  ]);
  const detected = Object.fromEntries(
    Object.entries(header.indexes).map(([key, index]) => [
      key,
      XLSX.utils.encode_col(index),
    ]),
  );
  return {
    ...config,
    dataStartRow: header.rowIndex + 2,
    targetColumns: {
      ...config.targetColumns,
      ...detected,
    },
  };
}

function writeReportRows(
  sheet: any,
  rows: ReportRow[],
  capsSheetName: string,
  config: AttendanceConfig,
  mutationSafety: TemplateMutationSafety,
): ValidationIssue[] {
  const columns = Object.values(config.targetColumns) as string[];
  const maxExistingRow = Math.max(
    config.dataStartRow,
    Number(sheet.usedRange()?.endCell()?.rowNumber?.() ?? config.dataStartRow),
  );
  let protectedBoundary = findProtectedBoundary(sheet, config);
  let allowedEnd =
    config.dataEndRow > 0
      ? config.dataEndRow
      : protectedBoundary
        ? protectedBoundary - 1
        : Number.POSITIVE_INFINITY;
  const requiredEnd = config.dataStartRow + rows.length - 1;
  if (requiredEnd > allowedEnd) {
    if (config.dataEndRow === 0 && protectedBoundary) {
      if (!mutationSafety.canInsertRows) {
        throw new Error(
          `합계 앞에 행을 추가해야 하지만 양식의 ${mutationSafety.blockers.join(", ")} 구조는 브라우저 안전 삽입 대상이 아닙니다. 데이터 행이 충분한 양식을 사용해 주세요.`,
        );
      }
      const insertCount = requiredEnd - allowedEnd;
      insertRowsBefore(sheet, protectedBoundary, insertCount);
      protectedBoundary += insertCount;
      allowedEnd = protectedBoundary - 1;
    } else {
      throw new Error(
        `대상 인원 ${rows.length}명을 입력하면 보호 영역을 침범합니다. 데이터 마지막 행 설정 또는 양식을 확인해 주세요.`,
      );
    }
  }
  const highlightPattern = config.highlightNames
    .map((name) => normalizeName(name, config.companyPrefix))
    .filter(Boolean)
    .map(escapedPattern)
    .join("|");
  const highlightFill = findTemplateFill(
    sheet,
    highlightPattern ? new RegExp(highlightPattern) : /(?!)/,
    [config.targetColumns.name],
    config.dataStartRow,
    "FFF2CC",
  );
  const scanLimit = Math.min(maxExistingRow, allowedEnd);
  const existingDataEnd = findExistingDataEnd(
    sheet,
    config.targetColumns.name,
    config.dataStartRow,
    scanLimit,
  );
  const clearTo = Math.max(existingDataEnd, requiredEnd);

  for (let row = config.dataStartRow; row <= clearTo; row += 1) {
    for (const column of columns) sheet.cell(`${column}${row}`).value(null);
  }

  rows.forEach((record, index) => {
    const row = config.dataStartRow + index;
    copyRowStyle(sheet, config.dataStartRow, row, columns);
    sheet
      .cell(`${config.targetColumns.workDate}${row}`)
      .value(record.workDate)
      .style("numberFormat", "yyyy-mm-dd");
    sheet.cell(`${config.targetColumns.name}${row}`).value(record.displayName);
    sheet.cell(`${config.targetColumns.position}${row}`).value(record.position);
    if (config.formulaMode === "values") {
      sheet
        .cell(`${config.targetColumns.checkIn}${row}`)
        .value(record.outputIn ?? null);
      sheet
        .cell(`${config.targetColumns.checkOut}${row}`)
        .value(record.outputOut ?? null);
    } else {
      sheet
        .cell(`${config.targetColumns.checkIn}${row}`)
        .formula(
          formulaFor(
            row,
            config.targetColumns.name,
            capsSheetName,
            "B",
            config.companyPrefix,
            config.formulaMode,
            record.manualIn,
          ),
        );
      sheet
        .cell(`${config.targetColumns.checkOut}${row}`)
        .formula(
          formulaFor(
            row,
            config.targetColumns.name,
            capsSheetName,
            "C",
            config.companyPrefix,
            config.formulaMode,
            record.manualOut,
          ),
        );
    }
    sheet.cell(`${config.targetColumns.summary}${row}`).value(1);
    sheet.cell(`${config.targetColumns.note}${row}`).value(record.attendanceNote || null);
    sheet.cell(`${config.targetColumns.capsNote}${row}`).value(record.capsNote || null);

    const min = Math.min(...columns.map(columnNumber));
    const max = Math.max(...columns.map(columnNumber));
    const rowRange = sheet.range(
      `${XLSX.utils.encode_col(min - 1)}${row}:${XLSX.utils.encode_col(max - 1)}${row}`,
    );
    rowRange.style("fill", "FFFFFF");
    if (record.highlighted) {
      sheet.cell(`${config.targetColumns.name}${row}`).style("fill", highlightFill);
    }
  });

  const checks: ValidationIssue[] = [];
  rows.forEach((record, index) => {
    const row = config.dataStartRow + index;
    if (
      config.formulaMode !== "values" &&
      !sheet.cell(`${config.targetColumns.checkIn}${row}`).formula()
    ) {
      checks.push({
        category: "수식 누락",
        name: record.lookupName,
        detail: `출근 XLOOKUP 수식 누락 (행 ${row})`,
      });
    }
    if (
      config.formulaMode !== "values" &&
      !sheet.cell(`${config.targetColumns.checkOut}${row}`).formula()
    ) {
      checks.push({
        category: "수식 누락",
        name: record.lookupName,
        detail: `퇴근 XLOOKUP 수식 누락 (행 ${row})`,
      });
    }
    if (sheet.cell(`${config.targetColumns.summary}${row}`).value() !== 1) {
      checks.push({
        category: "요약 누락",
        name: record.lookupName,
        detail: `요약값 누락 (행 ${row})`,
      });
    }
    if (record.highlighted) {
      const fill = sheet.cell(`${config.targetColumns.name}${row}`).style("fill");
      if (!sameFill(fill, highlightFill)) {
        checks.push({
          category: "강조 확인",
          name: record.lookupName,
          detail: `노란색 음영 적용을 확인해 주세요. (행 ${row})`,
        });
      }
    }
    if (!record.displayName.startsWith(config.companyPrefix)) {
      checks.push({
        category: "(유진) 접두어 누락",
        name: record.lookupName,
        detail: `CAPS 보고서 이름 접두어가 누락되었습니다. (행 ${row})`,
        sourceRow: row,
      });
    }
  });
  return checks;
}

function writeValidationSheet(
  workbook: any,
  sheetName: string,
  issues: ValidationIssue[],
  rowCount: number,
) {
  const previous = workbook.sheet(sheetName);
  const sheet = previous ?? workbook.addSheet(sheetName);
  const previousEnd = Number(sheet.usedRange()?.endCell()?.rowNumber?.() ?? 1);
  for (let row = 1; row <= previousEnd; row += 1) {
    sheet.range(`A${row}:H${row}`).value(null);
  }
  const passed = issues.length === 0;
  sheet.cell("A1").value("출퇴근 자동화 검증 리포트");
  sheet.cell("A2").value("처리 인원");
  sheet.cell("B2").value(rowCount);
  sheet.cell("C2").value("확인 항목");
  sheet.cell("D2").value(issues.length);
  sheet.cell("E2").value("상태");
  sheet.cell("F2").value(passed ? "정상" : "확인 필요");
  sheet.range("A1:H1").merged(true).style({
    bold: true,
    fill: "17324D",
    fontColor: "FFFFFF",
    fontSize: 15,
  });
  ["구분", "작업자명", "시트명", "행 번호", "수기 값", "CAPS 값", "오류 사유", "조치 필요 여부"]
    .forEach((value, index) => sheet.cell(4, index + 1).value(value));
  sheet.range("A4:H4").style({
    bold: true,
    fill: "DCE7EE",
    horizontalAlignment: "center",
  });

  if (!issues.length) {
    sheet.cell("A5").value("정상");
    sheet.cell("B5").value("-");
    sheet.cell("G5").value("자동 검증 항목을 모두 통과했습니다.");
    sheet.cell("H5").value("아니오");
  } else {
    issues.forEach((issue, index) => {
      const row = index + 5;
      sheet.cell(`A${row}`).value(issue.category);
      sheet.cell(`B${row}`).value(issue.name);
      sheet.cell(`C${row}`).value(issue.sheetName || null);
      sheet.cell(`D${row}`).value(issue.sourceRow ?? null);
      sheet.cell(`E${row}`).value(issue.manualValue || null);
      sheet.cell(`F${row}`).value(issue.capsValue || null);
      sheet.cell(`G${row}`).value(issue.detail);
      sheet.cell(`H${row}`).value(issue.actionRequired === false ? "아니오" : "예");
    });
  }
  sheet.column("A").width(18);
  sheet.column("B").width(18);
  sheet.column("C").width(18);
  sheet.column("D").width(12);
  sheet.column("E").width(22);
  sheet.column("F").width(22);
  sheet.column("G").width(58);
  sheet.column("H").width(18);
}

async function enableFullCalculation(blob: Blob): Promise<Blob> {
  const zip = await JSZip.loadAsync(await blob.arrayBuffer());
  const workbookXmlFile = zip.file("xl/workbook.xml");
  if (!workbookXmlFile) return blob;
  let xml = await workbookXmlFile.async("string");
  if (/<calcPr\b[^>]*\/>/.test(xml)) {
    xml = xml.replace(
      /<calcPr\b[^>]*\/>/,
      '<calcPr calcMode="auto" fullCalcOnLoad="1" forceFullCalc="1"/>',
    );
  } else {
    xml = xml.replace(
      "</workbook>",
      '<calcPr calcMode="auto" fullCalcOnLoad="1" forceFullCalc="1"/></workbook>',
    );
  }
  xml = xml.replace(
    /<workbook\b(?![^>]*\bxmlns:r=)/,
    '<workbook xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"',
  );
  zip.file("xl/workbook.xml", xml);

  // 수식을 다시 작성한 뒤에는 기존 계산 체인이 무효다. xlsx-populate가 파일만
  // 제거하고 관계를 남기는 경우가 있어 엄격한 Open XML 리더가 열기를 거부한다.
  zip.remove("xl/calcChain.xml");
  const workbookRelationshipsFile = zip.file("xl/_rels/workbook.xml.rels");
  if (workbookRelationshipsFile) {
    let relationships = await workbookRelationshipsFile.async("string");
    relationships = relationships.replace(
      /<Relationship\b(?=[^>]*\bType=["'][^"']*\/calcChain["'])[^>]*\/>/gi,
      "",
    );
    zip.file("xl/_rels/workbook.xml.rels", relationships);
  }

  // xlsx-populate는 값이 없는 셀의 일부 스타일 조작 시 <fill/>을 직렬화한다.
  // Excel은 복구해 열 수 있지만 openpyxl 등 표준 검사기는 이를 잘못된 Fill로 거부한다.
  const stylesFile = zip.file("xl/styles.xml");
  if (stylesFile) {
    let styles = await stylesFile.async("string");
    styles = styles
      .replace(/<fill\s*\/>/g, '<fill><patternFill patternType="none"/></fill>')
      .replace(
        /<fill>\s*<\/fill>/g,
        '<fill><patternFill patternType="none"/></fill>',
      );
    zip.file("xl/styles.xml", styles);
  }

  const sharedStringsFile = zip.file("xl/sharedStrings.xml");
  if (sharedStringsFile) {
    let sharedStrings = await sharedStringsFile.async("string");
    const uniqueCount = (sharedStrings.match(/<si(?:\s|>)/g) ?? []).length;
    sharedStrings = sharedStrings.replace(/<sst\b([^>]*)>/, (_match, attributes: string) => {
      const withoutCounts = attributes
        .replace(/\s+count=["'][^"']*["']/i, "")
        .replace(/\s+uniqueCount=["'][^"']*["']/i, "");
      return `<sst${withoutCounts} count="${uniqueCount}" uniqueCount="${uniqueCount}">`;
    });
    zip.file("xl/sharedStrings.xml", sharedStrings);
  }

  const contentTypesFile = zip.file("[Content_Types].xml");
  if (contentTypesFile) {
    let contentTypes = await contentTypesFile.async("string");
    contentTypes = contentTypes.replace(
      /<Override\b(?=[^>]*\bPartName=["']\/xl\/calcChain\.xml["'])[^>]*\/>/gi,
      "",
    );
    const worksheetContentType =
      "application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml";
    const worksheetParts = Object.keys(zip.files)
      .filter((name) => /^xl\/worksheets\/sheet\d+\.xml$/i.test(name))
      .map((name) => `/${name}`);
    for (const partName of worksheetParts) {
      const escapedPart = partName.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
      if (new RegExp(`PartName=["']${escapedPart}["']`, "i").test(contentTypes)) {
        continue;
      }
      contentTypes = contentTypes.replace(
        "</Types>",
        `<Override PartName="${partName}" ContentType="${worksheetContentType}"/></Types>`,
      );
    }
    zip.file("[Content_Types].xml", contentTypes);
  }
  return zip.generateAsync({
    type: "blob",
    mimeType:
      "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
  });
}

function outputName(targetFileName: string, targetSheet: string): string {
  const base = targetFileName.replace(/\.xlsx?$/i, "");
  return `${base}_${targetSheet}완성본_검증포함.xlsx`;
}

function cumulativeOutputName(fileName: string, capsDate: Date): string {
  const base = fileName.replace(/\.xlsx?$/i, "");
  const marker = formatSheetDate(capsDate);
  const matched = base.match(/^(.*)\((\d{4})\)(.*)$/);
  if (matched?.[2] === marker) return `${base}_수정본.xlsx`;
  if (matched) return `${matched[1]}(${marker})${matched[3]}.xlsx`;
  return `${base}(${marker}).xlsx`;
}

function operationalJson(
  rows: ReportRow[],
  issues: ValidationIssue[],
  workDate: Date,
  capsDate: Date,
  capsSheetName: string,
) {
  const attendanceSheet = formatSheetDate(workDate);
  return {
    work_date: formatIsoDate(workDate),
    attendance_sheet: attendanceSheet,
    caps_file_date: formatIsoDate(capsDate),
    caps_report_sheet: attendanceSheet,
    caps_reference_sheet: capsSheetName,
    workers: rows.map((row) => ({
      side: row.panelIndex === 1 ? "right" : "left",
      row: row.sourceRow,
      section: row.section,
      affiliation: row.company,
      name_raw: row.rawName,
      name_normalized: row.lookupName,
      caps_name: row.displayName,
      check_in: row.manualIn,
      check_out: row.manualOut,
      caps_check_in: row.capsIn,
      caps_check_out: row.capsOut,
      original_note: row.originalNote,
      meaningful_note: row.manualNote || null,
      calculated_note: row.calculatedNote || null,
      final_note: row.attendanceNote,
      category: row.category,
      caps_role: row.position,
      name_yellow: row.manualHighlighted,
      ocr_confidence: row.ocrConfidence,
      review_required:
        row.reviewRequired ||
        issues.some(
          (issue) => issue.name === row.lookupName && issue.actionRequired !== false,
        ),
    })),
    review_items: issues.map((issue) => ({
      category: issue.category,
      worker_name: issue.name,
      sheet_name: issue.sheetName ?? "",
      row: issue.sourceRow ?? null,
      manual_value: issue.manualValue ?? null,
      caps_value: issue.capsValue ?? null,
      reason: issue.detail,
      action_required: issue.actionRequired !== false,
    })),
  };
}

function executionLog(
  workFile: File,
  capsFile: File,
  attendanceTargetFile: File,
  capsTargetFile: File,
  rows: ReportRow[],
  issues: ValidationIssue[],
  workDate: Date,
): string {
  const categoryCounts = new Map<string, number>();
  for (const issue of issues) {
    categoryCounts.set(issue.category, (categoryCounts.get(issue.category) ?? 0) + 1);
  }
  return [
    "출퇴근 자동화 실행 로그",
    `근무일자: ${formatIsoDate(workDate)}`,
    `수기 구조화 파일: ${workFile.name}`,
    `CAPS 원본 파일: ${capsFile.name}`,
    `출근부 누적 파일: ${attendanceTargetFile.name}`,
    `CAPS 누적 파일: ${capsTargetFile.name}`,
    `처리 인원: ${rows.length}`,
    `검증 항목: ${issues.length}`,
    ...[...categoryCounts].map(([category, count]) => `${category}: ${count}`),
  ].join("\n");
}

async function populatedWorkbookBlob(workbook: any): Promise<Blob> {
  const outputBuffer = (await workbook.outputAsync({ type: "arraybuffer" })) as ArrayBuffer;
  return enableFullCalculation(
    new Blob([outputBuffer], {
      type: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
    }),
  );
}

export async function processMonthlyAttendanceFiles(
  workFile: File,
  capsFile: File,
  attendanceTargetFile: File,
  capsTargetFile: File,
  inputConfig: AttendanceConfig,
): Promise<ProcessingResult> {
  let config = validateAttendanceConfig(inputConfig);
  for (const [file, role] of [
    [workFile, "work"],
    [capsFile, "caps"],
    [attendanceTargetFile, "attendanceTarget"],
    [capsTargetFile, "capsTarget"],
  ] as const) {
    const fileError = validateInputFile(file, role);
    if (fileError) throw new Error(fileError);
  }

  const capsDate = parseCapsDate(capsFile.name);
  const capsSheetName = formatCapsSheetName(capsDate);
  const [manualWorkbook, capsWorkbook, attendanceBuffer, capsTargetBuffer] =
    await Promise.all([
      readWorkbook(workFile),
      readWorkbook(capsFile),
      safeFileBuffer(attendanceTargetFile),
      safeFileBuffer(capsTargetFile),
    ]);
  const workSheetName = resolveSheetName(manualWorkbook, config.workSheet);
  const manualMatrix = readMatrix(manualWorkbook, workSheetName);
  const manualHeader = findHeader(manualMatrix, WORK_HEADERS, [
    ...REQUIRED_WORK_HEADERS,
  ]);
  const workDate = detectWorkDate(manualMatrix, manualHeader.rowIndex);
  assertCapsDateFollowsWorkDate(workDate, capsDate);
  config = validateAttendanceConfig({
    ...config,
    targetSheet: formatSheetDate(workDate),
  });
  const validationSheetName = `검증리포트_${config.targetSheet}`.slice(0, 31);
  const manualRows = parseManualRows(
    manualMatrix,
    manualWorkbook.Sheets[workSheetName],
  );
  assertUniqueManualNames(manualRows, config.companyPrefix);
  const capsInputSheetName = resolveCapsInputSheetName(capsWorkbook, capsDate);
  const capsRows = parseCapsRows(
    readMatrix(capsWorkbook, capsInputSheetName),
    workDate,
  );
  const caps = aggregateCapsEvents(capsRows, config.companyPrefix);
  const { rows, issues: businessIssues } = buildReportRows(
    manualRows,
    caps,
    workDate,
    config,
  );

  const xlsxModule = (await import(
    "xlsx-populate/browser/xlsx-populate-no-encryption.min.js"
  )) as unknown as { default?: XlsxPopulateModule } & XlsxPopulateModule;
  const XlsxPopulate = xlsxModule.default ?? xlsxModule;

  const attendanceWorkbook = await XlsxPopulate.fromDataAsync(
    await normalizeSpreadsheetMlPrefixes(attendanceBuffer),
  );
  const attendanceSheetNames = (attendanceWorkbook.sheets() as any[]).map((sheet) =>
    sheet.name(),
  );
  if (!attendanceSheetNames.includes("출근부찐")) {
    throw new Error(
      "월별 출근부 누적 파일에서 기준 시트 '출근부찐'을 찾지 못했습니다. 최신 정상 누적 파일을 선택해 주세요.",
    );
  }
  const attendanceConfig = {
    ...config,
    templateSheet: attendanceSheetNames.includes(config.templateSheet)
      ? config.templateSheet
      : "",
    outputAfterSheet: "출근부찐",
  };
  const attendanceSheet = ensureTargetSheet(attendanceWorkbook, attendanceConfig);
  const attendanceLayout = detectDualAttendanceLayout(
    matrixFromPopulateSheet(attendanceSheet),
  );
  if (!attendanceLayout) {
    throw new Error(
      "월별 출근부 누적 파일에서 좌우 출근부 양식을 찾지 못했습니다. 최신 정상 출근부 누적 파일을 선택해 주세요.",
    );
  }
  placeSheetAfter(
    attendanceWorkbook,
    attendanceSheet,
    attendanceConfig.outputAfterSheet,
  );
  const attendanceIssues = writeDualAttendanceRows(
    attendanceSheet,
    rows,
    attendanceLayout,
  );

  const capsTargetWorkbook = await XlsxPopulate.fromDataAsync(
    await normalizeSpreadsheetMlPrefixes(capsTargetBuffer),
  );
  const capsTargetSheetNames = (capsTargetWorkbook.sheets() as any[]).map((sheet) =>
    sheet.name(),
  );
  const capsConfig = {
    ...config,
    templateSheet: capsTargetSheetNames.includes(config.templateSheet)
      ? config.templateSheet
      : "",
    outputAfterSheet: "",
  };
  const capsTemplateSheet = preferredTemplateSheetName(capsTargetSheetNames, capsConfig);
  const capsMutationSafety = await inspectTemplateMutationSafety(
    capsTargetBuffer,
    capsConfig.targetSheet,
    capsTemplateSheet,
  );
  const capsTargetSheet = ensureTargetSheet(capsTargetWorkbook, capsConfig);
  if (detectDualAttendanceLayout(matrixFromPopulateSheet(capsTargetSheet))) {
    throw new Error(
      "월별 CAPS 누적 파일에서 출근부 양식이 감지됐습니다. CAPS 보고서 누적 파일을 다시 선택해 주세요.",
    );
  }
  placeDatedSheetLatestFirst(capsTargetWorkbook, capsTargetSheet);
  writeCapsReference(
    capsTargetWorkbook,
    capsSheetName,
    caps,
    config.companyPrefix,
  );
  const effectiveCapsConfig = resolveTargetConfig(capsTargetSheet, capsConfig);
  const structuralIssues = writeReportRows(
    capsTargetSheet,
    rows,
    capsSheetName,
    effectiveCapsConfig,
    capsMutationSafety,
  );
  const issues = [...businessIssues, ...attendanceIssues, ...structuralIssues];
  writeValidationSheet(
    capsTargetWorkbook,
    validationSheetName,
    issues,
    rows.length,
  );

  const [attendanceBlob, capsBlob] = await Promise.all([
    populatedWorkbookBlob(attendanceWorkbook),
    populatedWorkbookBlob(capsTargetWorkbook),
  ]);
  const json = operationalJson(rows, issues, workDate, capsDate, capsSheetName);
  const intermediateJsonBlob = new Blob([JSON.stringify(json, null, 2)], {
    type: "application/json;charset=utf-8",
  });
  const executionLogBlob = new Blob(
    [
      executionLog(
        workFile,
        capsFile,
        attendanceTargetFile,
        capsTargetFile,
        rows,
        issues,
        workDate,
      ),
    ],
    { type: "text/plain;charset=utf-8" },
  );

  return {
    blob: capsBlob,
    outputFileName: cumulativeOutputName(capsTargetFile.name, capsDate),
    attendanceBlob,
    attendanceOutputFileName: cumulativeOutputName(
      attendanceTargetFile.name,
      capsDate,
    ),
    capsBlob,
    capsOutputFileName: cumulativeOutputName(capsTargetFile.name, capsDate),
    intermediateJsonBlob,
    intermediateJsonFileName: `OCR_중간결과_${config.targetSheet}.json`,
    executionLogBlob,
    executionLogFileName: `실행로그_${config.targetSheet}.txt`,
    workDate,
    capsDate,
    capsSheetName,
    validationSheetName,
    summary: summarize(rows, issues),
    issues,
  };
}

export async function processAttendanceFiles(
  workFile: File,
  capsFile: File,
  targetFile: File,
  config: AttendanceConfig,
): Promise<ProcessingResult> {
  config = validateAttendanceConfig(config);
  for (const [file, role] of [
    [workFile, "work"],
    [capsFile, "caps"],
    [targetFile, "target"],
  ] as const) {
    const fileError = validateInputFile(file, role);
    if (fileError) throw new Error(fileError);
  }
  const capsDate = parseCapsDate(capsFile.name);
  const capsSheetName = formatCapsSheetName(capsDate);
  const validationSheetName = `검증리포트_${config.targetSheet}`.slice(0, 31);

  const [manualWorkbook, capsWorkbook, templateBuffer] = await Promise.all([
    readWorkbook(workFile),
    readWorkbook(capsFile),
    safeFileBuffer(targetFile),
  ]);
  const templateSafety = await inspectTemplateMutationSafety(
    templateBuffer,
    config.targetSheet,
    config.templateSheet,
  );

  const workSheetName = resolveSheetName(manualWorkbook, config.workSheet);
  const manualMatrix = readMatrix(manualWorkbook, workSheetName);
  const manualHeader = findHeader(manualMatrix, WORK_HEADERS, [
    ...REQUIRED_WORK_HEADERS,
  ]);
  const workDate = detectWorkDate(manualMatrix, manualHeader.rowIndex);
  assertCapsDateFollowsWorkDate(workDate, capsDate);
  const manualRows = parseManualRows(
    manualMatrix,
    manualWorkbook.Sheets[workSheetName],
  );
  assertUniqueManualNames(manualRows, config.companyPrefix);
  const capsInputSheetName = resolveCapsInputSheetName(capsWorkbook, capsDate);
  const capsEvents = parseCapsRows(
    readMatrix(capsWorkbook, capsInputSheetName),
    workDate,
  );
  const caps = aggregateCapsEvents(capsEvents, config.companyPrefix);
  const { rows, issues: businessIssues } = buildReportRows(
    manualRows,
    caps,
    workDate,
    config,
  );

  const xlsxModule = (await import(
    "xlsx-populate/browser/xlsx-populate-no-encryption.min.js"
  )) as unknown as {
    default?: XlsxPopulateModule;
  } & XlsxPopulateModule;
  const XlsxPopulate = xlsxModule.default ?? xlsxModule;
  const workbook = await XlsxPopulate.fromDataAsync(
    await normalizeSpreadsheetMlPrefixes(templateBuffer),
  );
  const targetSheet = ensureTargetSheet(workbook, config);
  placeSheetAfter(workbook, targetSheet, config.outputAfterSheet);
  writeCapsReference(workbook, capsSheetName, caps, config.companyPrefix);
  const dualLayout = detectDualAttendanceLayout(
    matrixFromPopulateSheet(targetSheet),
  );
  const structuralIssues = dualLayout
    ? writeDualAttendanceRows(targetSheet, rows, dualLayout)
    : writeReportRows(
        targetSheet,
        rows,
        capsSheetName,
        resolveTargetConfig(targetSheet, config),
        templateSafety,
      );
  const issues = [...businessIssues, ...structuralIssues];
  writeValidationSheet(workbook, validationSheetName, issues, rows.length);

  const outputBuffer = (await workbook.outputAsync({
    type: "arraybuffer",
  })) as ArrayBuffer;
  const rawBlob = new Blob([outputBuffer], {
    type: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
  });
  const blob = await enableFullCalculation(rawBlob);

  return {
    blob,
    outputFileName: outputName(targetFile.name, config.targetSheet),
    workDate,
    capsDate,
    capsSheetName,
    validationSheetName,
    summary: summarize(rows, issues),
    issues,
  };
}

export async function inspectAttendanceFiles(
  workFile: File,
  capsFile: File,
  targetFile: File,
  config: AttendanceConfig,
): Promise<AttendancePreflight> {
  config = validateAttendanceConfig(config);
  for (const [file, role] of [
    [workFile, "work"],
    [capsFile, "caps"],
    [targetFile, "target"],
  ] as const) {
    const fileError = validateInputFile(file, role);
    if (fileError) throw new Error(fileError);
  }

  const capsDate = parseCapsDate(capsFile.name);
  const [manualWorkbook, capsWorkbook, targetWorkbook, targetBuffer] = await Promise.all([
    readWorkbook(workFile),
    readWorkbook(capsFile),
    readWorkbook(targetFile),
    safeFileBuffer(targetFile),
  ]);

  const workSheetName = resolveSheetName(manualWorkbook, config.workSheet);
  const capsSheetName = resolveCapsInputSheetName(capsWorkbook, capsDate);
  const manualMatrix = readMatrix(manualWorkbook, workSheetName);
  const capsMatrix = readMatrix(capsWorkbook, capsSheetName);
  const manualHeader = findHeader(manualMatrix, WORK_HEADERS, [
    ...REQUIRED_WORK_HEADERS,
  ]);
  const workDate = detectWorkDate(manualMatrix, manualHeader.rowIndex);
  assertCapsDateFollowsWorkDate(workDate, capsDate);
  const capsHeader = findHeader(capsMatrix, CAPS_HEADERS, ["name"]);
  const manualRows = parseManualRows(
    manualMatrix,
    manualWorkbook.Sheets[workSheetName],
  );
  assertUniqueManualNames(manualRows, config.companyPrefix);
  const capsRows = parseCapsRows(capsMatrix, workDate);
  const caps = aggregateCapsEvents(capsRows, config.companyPrefix);
  const manualNames = new Set(
    manualRows.map((row) => normalizeName(row.name, config.companyPrefix)),
  );
  const matchedPeople = [...manualNames].filter((name) => caps.has(name)).length;
  const capsOnlyPeople = [...caps.keys()].filter(
    (name) => !manualNames.has(name),
  ).length;
  const expectedOutputPeople = manualRows.length;

  const targetExists = targetWorkbook.SheetNames.includes(config.targetSheet);
  const configuredTemplate = config.templateSheet.trim();
  if (configuredTemplate && !targetWorkbook.SheetNames.includes(configuredTemplate)) {
    throw new Error(
      `템플릿 시트를 찾을 수 없습니다: ${configuredTemplate}. 사용 가능한 시트: ${targetWorkbook.SheetNames.join(
        ", ",
      )}`,
    );
  }
  const preferredTemplate = preferredTemplateSheetName(
    targetWorkbook.SheetNames,
    config,
  );
  let templateSheet = targetExists ? config.targetSheet : preferredTemplate;
  if (configuredTemplate && configuredTemplate !== config.targetSheet) {
    templateSheet = configuredTemplate;
  } else if (
    targetExists &&
    /^\d{4}$/.test(config.targetSheet) &&
    preferredTemplate &&
    preferredTemplate !== config.targetSheet
  ) {
    const existingLayout = detectDualAttendanceLayout(
      readMatrix(targetWorkbook, config.targetSheet),
    );
    const preferredLayout = detectDualAttendanceLayout(
      readMatrix(targetWorkbook, preferredTemplate),
    );
    if (!existingLayout && preferredLayout) templateSheet = preferredTemplate;
  }
  if (!templateSheet) throw new Error("최종 양식에 사용할 수 있는 시트가 없습니다.");
  const mutationSafety = await inspectTemplateMutationSafety(
    targetBuffer,
    config.targetSheet,
    templateSheet,
  );
  const targetMatrix = readMatrix(targetWorkbook, templateSheet);
  const dualLayout = detectDualAttendanceLayout(targetMatrix);
  const protectedBoundaryRow = dualLayout
    ? null
    : protectedBoundaryFromMatrix(targetMatrix, config.dataStartRow);
  let rowsToInsert = 0;
  if (dualLayout) {
    if (expectedOutputPeople > dualLayout.capacity) {
      throw new Error(
        `2단 출근부 양식은 최대 ${dualLayout.capacity}명까지 입력할 수 있지만 예상 인원은 ${expectedOutputPeople}명입니다. 양식 보존을 위해 처리를 중단했습니다.`,
      );
    }
  } else {
    const allowedEnd =
      config.dataEndRow > 0
        ? config.dataEndRow
        : protectedBoundaryRow
          ? protectedBoundaryRow - 1
          : Number.POSITIVE_INFINITY;
    const requiredEnd = config.dataStartRow + expectedOutputPeople - 1;
    rowsToInsert =
      requiredEnd > allowedEnd && config.dataEndRow === 0 && protectedBoundaryRow
        ? requiredEnd - allowedEnd
        : 0;
    if (requiredEnd > allowedEnd && !rowsToInsert) {
      throw new Error(
        `예상 인원 ${expectedOutputPeople}명을 입력하면 ${protectedBoundaryRow ?? config.dataEndRow}행의 보호 영역을 침범합니다.`,
      );
    }
    if (rowsToInsert && !mutationSafety.canInsertRows) {
      throw new Error(
        `예상 인원 ${expectedOutputPeople}명을 위해 행을 추가해야 하지만 양식의 ${mutationSafety.blockers.join(
          ", ",
        )} 구조는 브라우저 안전 삽입 대상이 아닙니다. 데이터 행이 충분한 양식을 사용해 주세요.`,
      );
    }
  }

  const warnings: string[] = [];
  const missingManualColumns = ["section", "category", "manualIn", "manualOut"].filter(
    (key) => manualHeader.indexes[key] === undefined,
  );
  if (missingManualColumns.length) {
    warnings.push(`수기 현황 선택 열 미감지: ${missingManualColumns.join(", ")}`);
  }
  if (!targetExists) {
    warnings.push(`대상 시트 '${config.targetSheet}'가 없어 '${templateSheet}' 시트를 복제합니다.`);
  } else if (templateSheet !== config.targetSheet) {
    warnings.push(
      `기존 대상 시트 '${config.targetSheet}'의 2단 양식이 손상되어 '${templateSheet}' 시트에서 다시 복제합니다.`,
    );
  } else {
    warnings.push(`기존 대상 시트 '${config.targetSheet}'의 데이터 영역을 갱신합니다.`);
  }
  const outputAnchorExists = targetWorkbook.SheetNames.includes(config.outputAfterSheet);
  if (config.outputAfterSheet && !outputAnchorExists) {
    warnings.push(
      `기준 시트 '${config.outputAfterSheet}'가 없어 대상 시트를 통합문서 끝에 둡니다.`,
    );
  }
  if (rowsToInsert) {
    warnings.push(
      `작업자 수가 데이터 영역을 초과해 합계 행 앞에 ${rowsToInsert}개 행을 자동 추가합니다.`,
    );
  }
  if (capsOnlyPeople) {
    warnings.push(
      `수기 명단에 없는 CAPS 기록 ${capsOnlyPeople}명은 최종 명단에 추가하지 않고 검증 리포트에만 기록합니다.`,
    );
  }
  if (dualLayout) {
    warnings.push(
      `좌우 2단 출근부 양식을 감지했습니다. 상단 1~${dualLayout.headerRowIndex + 1}행, 병합, 열 너비, 행 높이를 보존하고 출퇴근 값만 확정 기록합니다.`,
    );
    const panelCapacity =
      dualLayout.dataEndRow - dualLayout.dataStartRow + 1;
    const overflowingPanels = dualLayout.panels
      .map((_, panelIndex) => ({
        panelIndex,
        count: manualRows.filter((row) => row.panelIndex === panelIndex).length,
      }))
      .filter(({ count }) => count > panelCapacity);
    if (overflowingPanels.length) {
      warnings.push(
        `${overflowingPanels
          .map(
            ({ panelIndex, count }) =>
              `${dualPanelLabel(panelIndex)} ${count}명(${panelCapacity}칸)`,
          )
          .join(", ")}으로 한쪽 영역의 칸이 부족합니다. 전체 빈 칸 범위에서 반대쪽 여유 칸으로 자동 배치하고 검증 리포트에 기록합니다.`,
      );
    }
  }
  if (!dualLayout && !mutationSafety.canInsertRows && !rowsToInsert) {
    warnings.push(
      `양식에 ${mutationSafety.blockers.join(", ")} 구조가 있어 기존 데이터 영역 안에서만 안전하게 갱신합니다.`,
    );
  }
  if (!dualLayout && !config.dataEndRow && !protectedBoundaryRow) {
    warnings.push(
      "합계·서명·결재 보호 행을 자동 감지하지 못했습니다. 실제 양식의 데이터 마지막 행을 설정해 주세요.",
    );
  }
  if (!dualLayout && config.formulaMode === "values") {
    warnings.push("값 확정 모드에서는 CAPS 참조 시트를 수정해도 출퇴근 시간이 재계산되지 않습니다.");
  }
  if (config.timeToleranceMinutes > 0) {
    warnings.push(`수기/CAPS 시간 차이 ±${config.timeToleranceMinutes}분까지 정상으로 처리합니다.`);
  }

  return {
    capsDate,
    workDate,
    work: {
      sheetName: workSheetName,
      headerRow: manualHeader.rowIndex + 1,
      rowCount: manualRows.length,
      columns: detectedColumns(manualHeader.indexes),
    },
    caps: {
      sheetName: capsSheetName,
      headerRow: capsHeader.rowIndex + 1,
      rowCount: capsRows.length,
      columns: detectedColumns(capsHeader.indexes),
      uniquePeople: caps.size,
      duplicateEventCount: Math.max(0, capsRows.length - caps.size),
    },
    target: {
      sheetNames: [...targetWorkbook.SheetNames],
      targetSheet: config.targetSheet,
      targetExists,
      templateSheet,
      configuredColumns: { ...config.targetColumns },
      dataStartRow: dualLayout?.dataStartRow ?? config.dataStartRow,
      dataEndRow: dualLayout?.dataEndRow ?? config.dataEndRow,
      protectedBoundaryRow,
      rowsToInsert,
      autoInsertSafe: mutationSafety.canInsertRows,
      autoInsertBlockers: mutationSafety.blockers,
      outputAfterSheet: config.outputAfterSheet,
      outputAnchorExists,
      layoutMode: dualLayout ? "dual-attendance" : "single-table",
      layoutCapacity: dualLayout?.capacity ?? null,
    },
    expectedMatchedPeople: matchedPeople,
    expectedMissingCapsPeople: Math.max(0, manualNames.size - matchedPeople),
    expectedCapsOnlyPeople: capsOnlyPeople,
    expectedOutputPeople,
    warnings,
  };
}

export async function inspectMonthlyAttendanceFiles(
  workFile: File,
  capsFile: File,
  attendanceTargetFile: File,
  capsTargetFile: File,
  inputConfig: AttendanceConfig,
): Promise<AttendancePreflight> {
  for (const [file, role] of [
    [workFile, "work"],
    [capsFile, "caps"],
    [attendanceTargetFile, "attendanceTarget"],
    [capsTargetFile, "capsTarget"],
  ] as const) {
    const fileError = validateInputFile(file, role);
    if (fileError) throw new Error(fileError);
  }
  let config = validateAttendanceConfig(inputConfig);
  const workWorkbook = await readWorkbook(workFile);
  const workSheetName = resolveSheetName(workWorkbook, config.workSheet);
  const workMatrix = readMatrix(workWorkbook, workSheetName);
  const workHeader = findHeader(workMatrix, WORK_HEADERS, [
    ...REQUIRED_WORK_HEADERS,
  ]);
  const workDate = detectWorkDate(workMatrix, workHeader.rowIndex);
  config = validateAttendanceConfig({
    ...config,
    targetSheet: formatSheetDate(workDate),
    outputAfterSheet: "",
  });
  const base = await inspectAttendanceFiles(
    workFile,
    capsFile,
    capsTargetFile,
    config,
  );
  const attendanceWorkbook = await readWorkbook(attendanceTargetFile);
  const targetExists = attendanceWorkbook.SheetNames.includes(config.targetSheet);
  const attendanceTemplateConfig = {
    ...config,
    templateSheet: attendanceWorkbook.SheetNames.includes(config.templateSheet)
      ? config.templateSheet
      : "",
    outputAfterSheet: "출근부찐",
  };
  const templateSheet = targetExists
    ? config.targetSheet
    : preferredTemplateSheetName(
        attendanceWorkbook.SheetNames,
        attendanceTemplateConfig,
      );
  if (!templateSheet) {
    throw new Error("월별 출근부 누적 파일에서 복사할 정상 시트를 찾지 못했습니다.");
  }
  const layout = detectDualAttendanceLayout(
    readMatrix(attendanceWorkbook, templateSheet),
  );
  if (!layout) {
    throw new Error(
      "월별 출근부 누적 파일에서 좌우 출근부 양식을 찾지 못했습니다. 최신 정상 출근부 누적 파일을 선택해 주세요.",
    );
  }
  if (base.expectedOutputPeople > layout.capacity) {
    throw new Error(
      `출근부 양식은 최대 ${layout.capacity}명까지 입력할 수 있지만 수기 명단은 ${base.expectedOutputPeople}명입니다.`,
    );
  }
  const outputAnchorExists = attendanceWorkbook.SheetNames.includes("출근부찐");
  if (!outputAnchorExists) {
    throw new Error(
      "월별 출근부 누적 파일에서 기준 시트 '출근부찐'을 찾지 못했습니다. 최신 정상 누적 파일을 선택해 주세요.",
    );
  }
  return {
    ...base,
    attendanceTarget: {
      sheetNames: [...attendanceWorkbook.SheetNames],
      targetSheet: config.targetSheet,
      targetExists,
      templateSheet,
      outputAfterSheet: "출근부찐",
      outputAnchorExists,
      layoutCapacity: layout.capacity,
    },
    warnings: [
      ...base.warnings,
      targetExists
        ? `출근부 누적 파일의 기존 '${config.targetSheet}' 시트를 갱신합니다.`
        : `출근부 누적 파일의 '${templateSheet}' 시트를 복제해 '${config.targetSheet}' 시트를 생성합니다.`,
      "신규 출근부 시트를 '출근부찐' 바로 뒤에 배치합니다.",
    ],
  };
}
