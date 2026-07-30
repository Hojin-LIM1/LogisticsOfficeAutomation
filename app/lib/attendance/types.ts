export type TargetColumnKey =
  | "workDate"
  | "name"
  | "position"
  | "checkIn"
  | "checkOut"
  | "fingerprint"
  | "summary"
  | "note"
  | "capsNote";

export type TargetColumns = Record<TargetColumnKey, string>;

export type FormulaMode = "xlookup" | "index-match" | "values";

export interface AttendanceConfig {
  companyPrefix: string;
  highlightNames: string[];
  workSheet: string;
  targetSheet: string;
  templateSheet: string;
  outputAfterSheet: string;
  dataStartRow: number;
  dataEndRow: number;
  timeToleranceMinutes: number;
  formulaMode: FormulaMode;
  targetColumns: TargetColumns;
}

export interface DetectedFileMapping {
  sheetName: string;
  headerRow: number;
  rowCount: number;
  columns: Record<string, string>;
}

export interface AttendancePreflight {
  capsDate: Date;
  workDate: Date;
  work: DetectedFileMapping;
  caps: DetectedFileMapping & {
    uniquePeople: number;
    duplicateEventCount: number;
  };
  target: {
    sheetNames: string[];
    targetSheet: string;
    targetExists: boolean;
    templateSheet: string;
    configuredColumns: TargetColumns;
    dataStartRow: number;
    dataEndRow: number;
    protectedBoundaryRow: number | null;
    rowsToInsert: number;
    autoInsertSafe: boolean;
    autoInsertBlockers: string[];
    outputAfterSheet: string;
    outputAnchorExists: boolean;
    layoutMode: "single-table" | "dual-attendance";
    layoutCapacity: number | null;
  };
  attendanceTarget?: {
    sheetNames: string[];
    targetSheet: string;
    targetExists: boolean;
    templateSheet: string;
    outputAfterSheet: string;
    outputAnchorExists: boolean;
    layoutCapacity: number;
  };
  expectedMatchedPeople: number;
  expectedMissingCapsPeople: number;
  expectedCapsOnlyPeople: number;
  expectedOutputPeople: number;
  warnings: string[];
}

export interface ManualAttendanceRow {
  sourceRow: number;
  name: string;
  section: string;
  category: string;
  company?: string;
  note?: string;
  side?: "left" | "right";
  nameYellow?: boolean;
  ocrConfidence?: number | null;
  reviewRequired?: boolean;
  panelIndex?: number;
  manualIn: string | null;
  manualOut: string | null;
}

export interface CapsEventRow {
  sourceRow: number;
  name: string;
  checkIn: string | null;
  checkOut: string | null;
  eventTime: string | null;
  eventType: string;
}

export interface CapsAggregate {
  name: string;
  checkIn: string | null;
  checkOut: string | null;
  sourceRows: number[];
}

export type ValidationCategory =
  | "CAPS 기록 없음"
  | "CAPS 출근 기록 없음"
  | "CAPS 퇴근 기록 없음"
  | "CAPS 전용 인원"
  | "수기-CAPS 시간 불일치"
  | "직급 미분류"
  | "수식 누락"
  | "요약 누락"
  | "(유진) 접두어 누락"
  | "CAPS 키 불일치"
  | "강조 확인"
  | "OCR 검수 필요"
  | "날짜 불일치"
  | "필수 컬럼 누락";

export interface ValidationIssue {
  category: ValidationCategory;
  name: string;
  detail: string;
  sourceRow?: number;
  sheetName?: string;
  manualValue?: string;
  capsValue?: string;
  actionRequired?: boolean;
}

export interface ReportRow {
  sourceRow: number;
  workDate: Date;
  displayName: string;
  lookupName: string;
  rawName: string;
  position: string;
  section: string;
  category: string;
  company: string;
  originalNote: string;
  manualNote: string;
  calculatedNote: string;
  attendanceNote: string;
  capsNote: string;
  panelIndex: number;
  capsOnly: boolean;
  manualIn: string | null;
  manualOut: string | null;
  capsIn: string | null;
  capsOut: string | null;
  outputIn: string | null;
  outputOut: string | null;
  scheduledIn: string | null;
  scheduledOut: string | null;
  note: string;
  highlighted: boolean;
  manualHighlighted: boolean;
  ocrConfidence: number | null;
  reviewRequired: boolean;
  equipmentShaded: boolean;
  partTime: boolean;
}

export interface ProcessingSummary {
  totalPeople: number;
  normalCount: number;
  issueCount: number;
  missingCapsCount: number;
  mismatchCount: number;
  capsOnlyCount: number;
  unclassifiedCount: number;
}

export interface ProcessingResult {
  blob: Blob;
  outputFileName: string;
  attendanceBlob?: Blob;
  attendanceOutputFileName?: string;
  capsBlob?: Blob;
  capsOutputFileName?: string;
  intermediateJsonBlob?: Blob;
  intermediateJsonFileName?: string;
  executionLogBlob?: Blob;
  executionLogFileName?: string;
  workDate: Date;
  capsDate: Date;
  capsSheetName: string;
  validationSheetName: string;
  summary: ProcessingSummary;
  issues: ValidationIssue[];
}

export const DEFAULT_CONFIG: AttendanceConfig = {
  companyPrefix: "(유진)",
  highlightNames: ["김백용", "김건우"],
  workSheet: "",
  targetSheet: "",
  templateSheet: "",
  outputAfterSheet: "출근부찐",
  dataStartRow: 2,
  dataEndRow: 0,
  timeToleranceMinutes: 0,
  formulaMode: "xlookup",
  targetColumns: {
    name: "A",
    workDate: "B",
    position: "C",
    checkIn: "D",
    checkOut: "E",
    fingerprint: "F",
    note: "G",
    summary: "H",
    capsNote: "I",
  },
};
