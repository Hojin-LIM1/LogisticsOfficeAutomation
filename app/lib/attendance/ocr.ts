import * as XLSX from "xlsx";
import { assertSpreadsheetArchiveSafe } from "./archive-safety.ts";

export interface OcrAttendanceRow {
  id: string;
  side: "left" | "right";
  section: string;
  company: string;
  category: string;
  name: string;
  manualIn: string;
  manualOut: string;
  note: string;
  nameYellow: boolean;
  cancelled: boolean;
  ocrConfidence: number | null;
  reviewRequired: boolean;
  targetRow?: number;
  sourceRegion: string;
  sourceText: string;
}

export interface AttendanceOcrResult {
  text: string;
  confidence: number | null;
  rows: OcrAttendanceRow[];
  detectedDate: string;
}

export interface OcrProgress {
  progress: number;
  status: string;
}

const HEADER_PATTERN =
  /^(?:번호|순번|구간|구분|성명|이름|출근|퇴근|출근시간|퇴근시간|수기시간|비고|합계|총원)+$/;
const CATEGORY_PATTERN =
  /^(?:일반(?:\/입고|\/출고)?|장비(?:조|\/입고|\/출고|\/재고)?|관리(?:자|지원|\/주간|\/야간)?|파트(?:\s*time|타임|\/일반|\/장비))$/i;
const TIME_PATTERN = /(?:^|\s)(\+?\s*(?:24\s*(?::|\.|시)\s*00\s*(?:분)?|(?:[01]?\d|2[0-3])\s*(?::|\.|시)\s*[0-5]\d\s*(?:분)?|2400|(?:[01]\d|2[0-3])[0-5]\d))(?=\s|$)/g;
const STATUS_PATTERN = /(?:휴무|연차|결근|반차|조퇴)/;
const SECTION_TOKEN_PATTERN = /^(?:관리자|관리|주간|야간|석간|파트|타임|파트타임)$/;
const OCR_NAME_ALIASES: Record<string, string> = {
  온역수: "옥영수",
  노숭보: "노승보",
  윤건응: "윤건웅",
  조훈회: "조훈희",
};

export const OCR_REGIONS = [
  { id: "date", label: "날짜", x: 0, y: 0, width: 1, height: 0.18 },
  { id: "left_manager", label: "왼쪽 관리자", x: 0, y: 0.12, width: 0.5, height: 0.22 },
  { id: "left_day", label: "왼쪽 주간", x: 0, y: 0.28, width: 0.5, height: 0.3 },
  { id: "left_night", label: "왼쪽 야간", x: 0, y: 0.55, width: 0.5, height: 0.28 },
  { id: "left_extra", label: "왼쪽 하단 추가", x: 0, y: 0.8, width: 0.5, height: 0.2 },
  { id: "right_evening", label: "오른쪽 석간", x: 0.5, y: 0.12, width: 0.5, height: 0.45 },
  { id: "right_parttime", label: "오른쪽 파트타임", x: 0.5, y: 0.52, width: 0.5, height: 0.48 },
] as const;

const REGION_DEFAULTS: Record<string, { side: "left" | "right"; section: string }> = {
  left_manager: { side: "left", section: "관리자" },
  left_day: { side: "left", section: "주간" },
  left_night: { side: "left", section: "야간" },
  left_extra: { side: "left", section: "추가" },
  right_evening: { side: "right", section: "석간" },
  right_parttime: { side: "right", section: "파트타임" },
};

function pad(value: number): string {
  return String(value).padStart(2, "0");
}

function validDate(year: number, month: number, day: number): string {
  const date = new Date(year, month - 1, day);
  if (
    date.getFullYear() !== year ||
    date.getMonth() !== month - 1 ||
    date.getDate() !== day
  ) {
    return "";
  }
  return `${year}-${pad(month)}-${pad(day)}`;
}

export function detectOcrWorkDate(text: string): string {
  const full = text.match(
    /(?:^|\D)(20\d{2})\s*(?:년|[-./])\s*(\d{1,2})\s*(?:월|[-./])\s*(\d{1,2})\s*(?:일)?(?:\D|$)/,
  );
  if (full) return validDate(Number(full[1]), Number(full[2]), Number(full[3]));

  const compact = text.match(/(?:^|\D)(20\d{2})(\d{2})(\d{2})(?:\D|$)/);
  if (compact) {
    return validDate(Number(compact[1]), Number(compact[2]), Number(compact[3]));
  }
  return "";
}

export function normalizeOcrTime(value: string): string {
  const original = value.trim();
  if (STATUS_PATTERN.test(original)) return original.match(STATUS_PATTERN)?.[0] ?? "";
  const nextDay = original.startsWith("+");
  const digits = original
    .replace(/^\+\s*/, "")
    .replace(/\s*(?:분)\s*/g, "")
    .replace(/[;；]/g, ":")
    .replace(/^[Oo](?=\d)/, "0")
    .replace(/^[lI|](?=\d)/, "1")
    .trim();
  const separated = digits.match(/^(\d{1,2})\s*(?::|\.|시)\s*(\d{2})$/);
  const compact = digits.match(/^(\d{2})(\d{2})$/);
  const hour = Number(separated?.[1] ?? compact?.[1]);
  const minute = Number(separated?.[2] ?? compact?.[2]);
  if (
    !Number.isInteger(hour) ||
    !Number.isInteger(minute) ||
    minute > 59 ||
    (hour > 23 && !(hour === 24 && minute === 0))
  ) {
    return "";
  }
  return `${nextDay ? "+" : ""}${pad(hour)}:${pad(minute)}`;
}

function cleanToken(token: string): string {
  return token
    .replace(/^[\d①-⑳]+[.)\-]?/, "")
    .replace(/^[^0-9A-Za-z가-힣(]+|[^0-9A-Za-z가-힣)]+$/g, "")
    .trim();
}

function nameFromTokens(tokens: string[]): string {
  const normalized = tokens.map((token) =>
    token.replace(/^\([^)]*\)/, "").replace(/^한을$/, "한울"),
  );
  const candidate =
    normalized.find(
      (token) =>
        /^[가-힣]{2,5}$/.test(token) &&
        !HEADER_PATTERN.test(token) &&
        !CATEGORY_PATTERN.test(token) &&
        !SECTION_TOKEN_PATTERN.test(token) &&
        !/^(?:유진|한울)$/.test(token),
    ) ?? "";
  return OCR_NAME_ALIASES[candidate] ?? candidate;
}

type OcrBlockLine = {
  text?: string;
  confidence?: number;
  bbox?: { x0: number; y0: number; x1: number; y1: number };
};

type OcrBlock = {
  paragraphs?: Array<{ lines?: OcrBlockLine[] }>;
};

/**
 * 표 사진은 셀마다 별도 OCR 줄로 분리되므로 좌표가 없으면 이름과 시간이 연결되지 않는다.
 * 전체 사진의 OCR 줄을 좌/우 및 실제 표 행으로 다시 묶어 기존 텍스트 파서가 읽을 수 있게 한다.
 */
export function layoutAttendanceOcrText(blocks: OcrBlock[] | null): string {
  const lines = (blocks ?? [])
    .flatMap((block) => block.paragraphs ?? [])
    .flatMap((paragraph) => paragraph.lines ?? [])
    .filter(
      (line): line is Required<Pick<OcrBlockLine, "text" | "bbox">> & OcrBlockLine =>
        Boolean(line.text?.trim() && line.bbox),
    )
    .map((line) => ({
      text: line.text.trim(),
      bbox: line.bbox,
      centerX: (line.bbox.x0 + line.bbox.x1) / 2,
      centerY: (line.bbox.y0 + line.bbox.y1) / 2,
    }));
  if (!lines.length) return "";

  const pageWidth = Math.max(...lines.map((line) => line.bbox.x1));
  const pageHeight = Math.max(...lines.map((line) => line.bbox.y1));
  if (!pageWidth || !pageHeight) return "";

  const rowLines = lines.filter((line) => line.centerY > pageHeight * 0.255);
  const rowTolerance = Math.max(18, pageHeight * 0.018);
  const parts: string[] = [];

  for (const side of ["left", "right"] as const) {
    const candidates = rowLines
      .filter((line) =>
        side === "left"
          ? line.centerX < pageWidth * 0.515
          : line.centerX >= pageWidth * 0.515,
      )
      .sort((a, b) => a.centerY - b.centerY || a.bbox.x0 - b.bbox.x0);
    const groups: Array<{ centerY: number; lines: typeof candidates }> = [];
    for (const line of candidates) {
      const current = groups.at(-1);
      if (!current || Math.abs(line.centerY - current.centerY) > rowTolerance) {
        groups.push({ centerY: line.centerY, lines: [line] });
      } else {
        current.lines.push(line);
        current.centerY =
          current.lines.reduce((sum, item) => sum + item.centerY, 0) / current.lines.length;
      }
    }

    for (const group of groups) {
      const ratio = group.centerY / pageHeight;
      const region =
        side === "left"
          ? ratio < 0.35
            ? "left_manager"
            : ratio < 0.52
              ? "left_day"
              : ratio < 0.9
                ? "left_night"
                : "left_extra"
          : ratio < 0.78
            ? "right_evening"
            : "right_parttime";
      const rowText = group.lines
        .sort((a, b) => a.bbox.x0 - b.bbox.x0)
        .map((line) => line.text)
        .join(" ")
        .replace(/\s+/g, " ")
        .trim();
      if (rowText) parts.push(`##REGION:${region}##\n${rowText}`);
    }
  }
  return parts.join("\n");
}

function rowScore(row: OcrAttendanceRow): number {
  return [row.manualIn, row.manualOut, row.category, row.section, row.note].filter(Boolean).length;
}

export function parseAttendanceOcrText(text: string): OcrAttendanceRow[] {
  const rows: OcrAttendanceRow[] = [];
  const rowIndexes = new Map<string, number>();
  let sourceRegion = "full";
  const lines = text
    .replace(/\r/g, "")
    .split("\n")
    .map((line) => line.replace(/[|｜]/g, " ").replace(/\s+/g, " ").trim())
    .filter(Boolean);

  for (const line of lines) {
    const regionMarker = line.match(/^##REGION:([a-z_]+)##$/i);
    if (regionMarker) {
      sourceRegion = regionMarker[1].toLowerCase();
      continue;
    }
    if (/근무일자|작성일|출퇴근\s*현황/.test(line)) continue;
    const correctedLine = line
      .replace(/\b[Oo](?=\d)/g, "0")
      .replace(/\b[lI|](?=\d)/g, "1")
      .replace(/(?<=\d)[;；](?=\d)/g, ":");
    // 일정 구분자(~)가 시간 바로 뒤에 붙어 있어도 네 개의 시간을 모두 읽는다.
    // 예: "09:00~18:00 김백용 08:55 18:10"
    const timeScanLine = correctedLine.replace(/[~～]/g, " ");
    TIME_PATTERN.lastIndex = 0;
    const timeMatches = [...timeScanLine.matchAll(TIME_PATTERN)];
    TIME_PATTERN.lastIndex = 0;
    const status = correctedLine.match(STATUS_PATTERN)?.[0] ?? "";
    const defaults = REGION_DEFAULTS[sourceRegion] ?? {
      side: "left" as const,
      section: "",
    };
    const isPositionalTableRow = Boolean(REGION_DEFAULTS[sourceRegion]);
    if (!timeMatches.length && !status && !isPositionalTableRow) continue;

    const times = timeMatches.map((match) => normalizeOcrTime(match[1])).filter(Boolean);
    if (!times.length && !status && !isPositionalTableRow) continue;
    const manualIn = times.length >= 2 ? times.at(-2) ?? "" : times[0];
    const manualOut = times.length >= 2 ? times.at(-1) ?? "" : "";
    const schedule = times.length >= 4 ? `${times[0]}~${times[1]}` : "";
    const withoutTimes = timeScanLine.replace(TIME_PATTERN, " ").replace(/\s+/g, " ").trim();
    TIME_PATTERN.lastIndex = 0;
    const tokens = withoutTimes.split(" ").map(cleanToken).filter(Boolean);
    const name = nameFromTokens(tokens);
    if (!name) continue;
    const category = tokens.find((token) => CATEGORY_PATTERN.test(token)) ?? "";
    const company =
      tokens
        .map((token) => token.replace(/^한을$/, "한울"))
        .find((token) => /^(?:유진|한울)$/.test(token)) ?? "유진";
    // 표의 마지막 "구분" 값(예: 관리)은 근무 구간명이 아니다.
    // 좌표로 구간을 이미 판정한 행에서는 분류 토큰이 REGION_DEFAULTS를 덮지 않게 한다.
    const detectedSection =
      tokens.find((token) => SECTION_TOKEN_PATTERN.test(token) && token !== category) ?? "";
    const sectionTokens = tokens.filter(
      (token) =>
        token !== name &&
        token !== category &&
        token !== company &&
        !HEADER_PATTERN.test(token),
    );
    const section = [detectedSection || defaults.section || sectionTokens.join(" "), schedule]
      .filter(Boolean)
      .join(" ");

    const row: OcrAttendanceRow = {
      id: `ocr-${rows.length + 1}`,
      side: defaults.side,
      section,
      company,
      category,
      name,
      manualIn: manualIn ?? "",
      manualOut,
      note: status,
      nameYellow: false,
      cancelled: false,
      ocrConfidence: null,
      reviewRequired: true,
      sourceRegion,
      sourceText: line,
    };
    const key = `${row.side}|${row.company}|${row.name.replace(/\s+/g, "")}`;
    const existingIndex = rowIndexes.get(key);
    if (existingIndex === undefined) {
      rowIndexes.set(key, rows.length);
      rows.push(row);
    } else {
      const existing = rows[existingIndex];
      const primary = rowScore(row) > rowScore(existing) ? row : existing;
      const secondary = primary === row ? existing : row;
      rows[existingIndex] = {
        ...secondary,
        ...primary,
        manualIn: primary.manualIn || secondary.manualIn,
        manualOut: primary.manualOut || secondary.manualOut,
        category: primary.category || secondary.category,
        section: primary.section || secondary.section,
        note: primary.note || secondary.note,
      };
    }
  }

  return rows;
}

export async function createOcrRegionFiles(image: File): Promise<File[]> {
  if (typeof document === "undefined" || typeof createImageBitmap === "undefined") {
    return [image];
  }
  const bitmap = await createImageBitmap(image);
  try {
    const files: File[] = [];
    for (const region of OCR_REGIONS) {
      const sx = Math.floor(bitmap.width * region.x);
      const sy = Math.floor(bitmap.height * region.y);
      const width = Math.max(1, Math.floor(bitmap.width * region.width));
      const height = Math.max(1, Math.floor(bitmap.height * region.height));
      const canvas = document.createElement("canvas");
      canvas.width = width;
      canvas.height = height;
      const context = canvas.getContext("2d");
      if (!context) continue;
      context.drawImage(bitmap, sx, sy, width, height, 0, 0, width, height);
      const blob = await new Promise<Blob | null>((resolve) =>
        canvas.toBlob(resolve, "image/jpeg", 0.94),
      );
      if (blob) {
        files.push(
          new File([blob], `${region.id}.jpg`, { type: "image/jpeg" }),
        );
      }
    }
    return files.length ? files : [image];
  } finally {
    bitmap.close();
  }
}

function linesFromBlocks(blocks: OcrBlock[] | null) {
  if (!blocks) return "";
  return blocks
    .flatMap((block) => block.paragraphs ?? [])
    .flatMap((paragraph) => paragraph.lines ?? [])
    .map((line) => line.text?.trim() ?? "")
    .filter(Boolean)
    .join("\n");
}

export async function recognizeAttendanceImage(
  image: File,
  onProgress: (progress: OcrProgress) => void,
): Promise<AttendanceOcrResult> {
  const { createWorker, OEM, PSM } = await import("tesseract.js");
  const worker = await createWorker("kor", OEM.LSTM_ONLY, {
    workerPath: "/ocr/worker.min.js",
    langPath: "/ocr/lang",
    corePath: "/ocr/core",
    gzip: false,
    logger: ({ progress, status }) => onProgress({ progress, status }),
  });

  try {
    await worker.setParameters({
      tessedit_pageseg_mode: PSM.SPARSE_TEXT,
      preserve_interword_spaces: "1",
      user_defined_dpi: "300",
    });
    const result = await worker.recognize(
      image,
      { rotateAuto: true },
      { text: true, blocks: true },
    );
    const structuredText = linesFromBlocks(result.data.blocks);
    const layoutText = layoutAttendanceOcrText(result.data.blocks);
    const text = [result.data.text || structuredText, layoutText].filter(Boolean).join("\n");
    const confidence = Number.isFinite(result.data.confidence) ? result.data.confidence : 0;
    onProgress({ progress: 1, status: "표의 좌우 행을 정렬하는 중" });
    const rows = parseAttendanceOcrText(text).map((row) => ({
      ...row,
      ocrConfidence: confidence / 100,
      reviewRequired: confidence < 85,
    }));
    return {
      text,
      confidence,
      rows,
      detectedDate: detectOcrWorkDate(text),
    };
  } finally {
    await worker.terminate();
  }
}

function formatWorkbookTime(cell: XLSX.CellObject | undefined): string {
  if (!cell) return "";
  const raw = cell.v;
  if (typeof raw === "string") return normalizeOcrTime(raw) || raw.trim();
  if (typeof raw === "number" && Number.isFinite(raw)) {
    const fraction = ((raw % 1) + 1) % 1;
    const totalMinutes = Math.round(fraction * 24 * 60) % (24 * 60);
    return `${pad(Math.floor(totalMinutes / 60))}:${pad(totalMinutes % 60)}`;
  }
  const displayed = String(cell.w ?? "").trim();
  return normalizeOcrTime(displayed) || displayed;
}

function isYellowCell(cell: XLSX.CellObject | undefined): boolean {
  const style = cell?.s as
    | {
        fill?: { fgColor?: { rgb?: string; indexed?: number } };
        fgColor?: { rgb?: string; indexed?: number };
      }
    | undefined;
  const fill = style?.fill?.fgColor ?? style?.fgColor;
  const rawRgb = fill?.rgb?.toUpperCase() ?? "";
  const rgb = rawRgb.length === 8 ? rawRgb.slice(2) : rawRgb;
  return ["FFFF00", "FFF200", "FFF2CC", "FFEB9C", "FFD966", "FFC000"].includes(rgb) || fill?.indexed === 6;
}

/** 기존 누적 출근부에 같은 날짜 시트가 있으면 재실행 기준값으로 복원한다. */
export async function createOcrRowsFromAttendanceTarget(
  source: File,
  targetSheet: string,
): Promise<{ rows: OcrAttendanceRow[]; detectedDate: string }> {
  const sourceBuffer = await source.arrayBuffer();
  assertSpreadsheetArchiveSafe(sourceBuffer, source.name);
  const workbook = XLSX.read(sourceBuffer, {
    type: "array",
    cellDates: true,
    cellStyles: true,
  });
  const sheet = workbook.Sheets[targetSheet];
  if (!sheet) return { rows: [], detectedDate: "" };
  const range = XLSX.utils.decode_range(sheet["!ref"] ?? "A1");
  let headerRow = -1;
  for (let row = range.s.r; row <= Math.min(range.e.r, range.s.r + 20); row += 1) {
    const names = [2, 9].map((column) =>
      String(sheet[XLSX.utils.encode_cell({ r: row, c: column })]?.v ?? "")
        .replace(/\s+/g, "")
        .trim(),
    );
    if (names.every((name) => /^(?:성명|이름)$/.test(name))) {
      headerRow = row;
      break;
    }
  }
  if (headerRow < 0) return { rows: [], detectedDate: "" };

  const detectedDate = detectOcrWorkDate(
    String(sheet[XLSX.utils.encode_cell({ r: Math.max(0, headerRow - 7), c: 0 })]?.v ?? ""),
  );
  const rows: OcrAttendanceRow[] = [];
  for (const side of ["left", "right"] as const) {
    const offset = side === "left" ? 0 : 7;
    let section = "";
    for (let row = headerRow + 1; row <= range.e.r; row += 1) {
      const value = (column: number) =>
        String(sheet[XLSX.utils.encode_cell({ r: row, c: offset + column })]?.v ?? "").trim();
      section = value(0) || section;
      const nameCell = sheet[XLSX.utils.encode_cell({ r: row, c: offset + 2 })];
      const name = String(nameCell?.v ?? "").trim();
      if (!name) continue;
      rows.push({
        id: `target-${side}-${row + 1}`,
        side,
        section,
        company: value(1) || "유진",
        category: value(6),
        name,
        manualIn: formatWorkbookTime(
          sheet[XLSX.utils.encode_cell({ r: row, c: offset + 3 })],
        ),
        manualOut: formatWorkbookTime(
          sheet[XLSX.utils.encode_cell({ r: row, c: offset + 4 })],
        ),
        note: value(5),
        nameYellow: isYellowCell(nameCell),
        cancelled: false,
        ocrConfidence: 1,
        reviewRequired: false,
        targetRow: row + 1,
        sourceRegion: "existing_target",
        sourceText: `${targetSheet}!${XLSX.utils.encode_cell({ r: row, c: offset + 2 })}`,
      });
    }
  }
  return { rows, detectedDate };
}

export function createEmptyOcrRow(index: number): OcrAttendanceRow {
  return {
    id: `manual-${Date.now()}-${index}`,
    side: "left",
    section: "",
    company: "유진",
    category: "",
    name: "",
    manualIn: "",
    manualOut: "",
    note: "",
    nameYellow: false,
    cancelled: false,
    ocrConfidence: null,
    reviewRequired: true,
    sourceRegion: "manual",
    sourceText: "",
  };
}

export function validateOcrRows(rows: OcrAttendanceRow[]): string | null {
  const activeRows = rows.filter((row) => !row.cancelled);
  if (!activeRows.length) return "확인할 출근 기록이 없습니다. 행을 추가해 주세요.";
  const missingName = activeRows.findIndex((row) => !row.name.trim());
  if (missingName >= 0) return `${missingName + 1}번째 행의 이름을 입력해 주세요.`;
  const invalidTime = activeRows.findIndex(
    (row) =>
      (row.manualIn && !/^(?:\+?\d{2}:\d{2}|휴무|연차|결근|반차|조퇴)$/.test(normalizeOcrTime(row.manualIn))) ||
      (row.manualOut && !/^(?:\+?\d{2}:\d{2}|휴무|연차|결근|반차|조퇴)$/.test(normalizeOcrTime(row.manualOut))),
  );
  if (invalidTime >= 0) return `${invalidTime + 1}번째 행의 시간을 HH:MM 형식으로 확인해 주세요.`;
  return null;
}

export function createManualWorkbookFromOcr(
  rows: OcrAttendanceRow[],
  workDate: Date,
): File {
  const sheetName = `${pad(workDate.getMonth() + 1)}${pad(workDate.getDate())}`;
  const matrix: unknown[][] = [
    ["근무일자", workDate],
    [],
    ["구간", "소속", "성명", "출근", "퇴근", "원본비고", "구분", "방향", "이름노랑", "OCR신뢰도", "검수필요", "원본행"],
    ...rows.filter((row) => !row.cancelled).map((row) => [
      row.section?.trim() ?? "",
      row.company?.trim() ?? "유진",
      row.name?.trim() ?? "",
      normalizeOcrTime(row.manualIn) || null,
      normalizeOcrTime(row.manualOut) || null,
      row.note?.trim() ?? "",
      row.category?.trim() ?? "",
      row.side ?? "left",
      row.nameYellow === true,
      row.ocrConfidence ?? null,
      row.reviewRequired !== false,
      row.targetRow ?? null,
    ]),
  ];
  const sheet = XLSX.utils.aoa_to_sheet(matrix, { cellDates: true });
  sheet["!cols"] = [
    { wch: 24 },
    { wch: 15 },
    { wch: 10 },
    { wch: 10 },
    { wch: 10 },
    { wch: 16 },
    { wch: 14 },
    { wch: 9 },
    { wch: 10 },
    { wch: 12 },
    { wch: 10 },
    { wch: 10 },
  ];
  const workbook = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(workbook, sheet, sheetName);
  const buffer = XLSX.write(workbook, {
    bookType: "xlsx",
    type: "array",
    cellDates: true,
  });
  return new File([buffer], `수기출근현황_OCR_${sheetName}.xlsx`, {
    type: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
  });
}

type IntermediateWorker = {
  side?: unknown;
  section?: unknown;
  affiliation?: unknown;
  company?: unknown;
  name_raw?: unknown;
  name_normalized?: unknown;
  name?: unknown;
  check_in?: unknown;
  check_out?: unknown;
  original_note?: unknown;
  category?: unknown;
  name_yellow?: unknown;
  cancelled?: unknown;
  ocr_confidence?: unknown;
  review_required?: unknown;
  row?: unknown;
  target_row?: unknown;
};

export async function createManualWorkbookFromIntermediateJson(
  source: File,
): Promise<{ file: File; workDate: Date }> {
  let payload: { work_date?: unknown; workers?: unknown };
  try {
    payload = JSON.parse(await source.text()) as { work_date?: unknown; workers?: unknown };
  } catch {
    throw new Error("검수 JSON을 읽을 수 없습니다. 올바른 JSON 파일인지 확인해 주세요.");
  }
  const dateText = String(payload.work_date ?? "").trim();
  const matched = dateText.match(/^(20\d{2})-(\d{2})-(\d{2})$/);
  if (!matched) throw new Error("검수 JSON의 work_date는 YYYY-MM-DD 형식이어야 합니다.");
  const workDate = new Date(Number(matched[1]), Number(matched[2]) - 1, Number(matched[3]));
  if (
    workDate.getFullYear() !== Number(matched[1]) ||
    workDate.getMonth() !== Number(matched[2]) - 1 ||
    workDate.getDate() !== Number(matched[3])
  ) {
    throw new Error("검수 JSON의 work_date가 올바른 날짜가 아닙니다.");
  }
  if (!Array.isArray(payload.workers)) {
    throw new Error("검수 JSON에서 workers 목록을 찾지 못했습니다.");
  }
  const asBoolean = (value: unknown) =>
    value === true || /^(?:true|1|y|yes|예|필요|노랑)$/i.test(String(value ?? "").trim());
  const rows = (payload.workers as IntermediateWorker[]).map((worker, index) => ({
    id: `json-${index + 1}`,
    side: String(worker.side ?? "").toLowerCase() === "right" ? "right" as const : "left" as const,
    section: String(worker.section ?? "").trim(),
    company: String(worker.affiliation ?? worker.company ?? "유진").trim() || "유진",
    category: String(worker.category ?? "").trim(),
    name: String(worker.name_raw ?? worker.name_normalized ?? worker.name ?? "").trim(),
    manualIn: String(worker.check_in ?? "").trim(),
    manualOut: String(worker.check_out ?? "").trim(),
    note: String(worker.original_note ?? "").trim(),
    nameYellow: asBoolean(worker.name_yellow),
    cancelled: asBoolean(worker.cancelled),
    ocrConfidence: Number.isFinite(Number(worker.ocr_confidence))
      ? Number(worker.ocr_confidence)
      : null,
    reviewRequired: asBoolean(worker.review_required),
    targetRow: Number.isInteger(Number(worker.target_row ?? worker.row))
      ? Number(worker.target_row ?? worker.row)
      : undefined,
    sourceRegion: "reviewed_json",
    sourceText: "",
  }));
  const validationError = validateOcrRows(rows);
  if (validationError) throw new Error(`검수 JSON 오류: ${validationError}`);
  return { file: createManualWorkbookFromOcr(rows, workDate), workDate };
}
