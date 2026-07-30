import assert from "node:assert/strict";
import { File } from "node:buffer";
import test from "node:test";
import * as XLSX from "xlsx";

import {
  createManualWorkbookFromOcr,
  createManualWorkbookFromIntermediateJson,
  detectOcrWorkDate,
  createOcrRowsFromAttendanceTarget,
  layoutAttendanceOcrText,
  normalizeOcrTime,
  parseAttendanceOcrText,
  validateOcrRows,
  type OcrAttendanceRow,
} from "../app/lib/attendance/ocr.ts";

function ocrRow(overrides: Partial<OcrAttendanceRow>): OcrAttendanceRow {
  return {
    id: "1",
    side: "left",
    section: "A",
    company: "유진",
    category: "일반",
    name: "김백용",
    manualIn: "09:00",
    manualOut: "18:00",
    note: "",
    nameYellow: false,
    cancelled: false,
    ocrConfidence: 0.95,
    reviewRequired: false,
    sourceRegion: "left_day",
    sourceText: "",
    ...overrides,
  };
}

test("OCR 텍스트에서 근무일과 출퇴근 행을 추출한다", () => {
  const text = `
    근무일자 2026년 7월 20일
    구간 구분 이름 출근 퇴근
    A 09:00~18:00 일반 김백용 08:55 18:10
    B 장비/입고 김건우 0902 17.58
  `;
  assert.equal(detectOcrWorkDate(text), "2026-07-20");
  assert.deepEqual(
    parseAttendanceOcrText(text).map(({ section, category, name, manualIn, manualOut }) => ({
      section,
      category,
      name,
      manualIn,
      manualOut,
    })),
    [
      {
        section: "A 09:00~18:00",
        category: "일반",
        name: "김백용",
        manualIn: "08:55",
        manualOut: "18:10",
      },
      {
        section: "B",
        category: "장비/입고",
        name: "김건우",
        manualIn: "09:02",
        manualOut: "17:58",
      },
    ],
  );
});

test("OCR 시간과 검토 행을 엄격하게 검증한다", () => {
  assert.equal(normalizeOcrTime("9시 05분"), "09:05");
  assert.equal(normalizeOcrTime("24:00"), "24:00");
  assert.equal(normalizeOcrTime("2400"), "24:00");
  assert.equal(normalizeOcrTime("+03:38"), "+03:38");
  assert.equal(normalizeOcrTime("O1:00"), "01:00");
  assert.equal(normalizeOcrTime("l6:00"), "16:00");
  assert.equal(normalizeOcrTime("24:01"), "");
  assert.equal(normalizeOcrTime("2360"), "");
  assert.match(
    validateOcrRows([
      ocrRow({ name: "" }),
    ]) ?? "",
    /이름/,
  );
});

test("OCR 텍스트에서 자정 마감 24:00을 퇴근시간으로 보존한다", () => {
  const [row] = parseAttendanceOcrText("야간 일반 김봉준 14:00 24:00");
  assert.equal(row.manualIn, "14:00");
  assert.equal(row.manualOut, "24:00");
});

test("표 셀로 분리된 좌표 OCR을 좌우 작업자 행으로 재조립한다", () => {
  const line = (text: string, x0: number, y0: number, x1: number, y1: number) => ({
    text,
    bbox: { x0, y0, x1, y1 },
  });
  const text = layoutAttendanceOcrText([
    {
      paragraphs: [
        {
          lines: [
            line("유진", 330, 1045, 405, 1085),
            line("김건우", 505, 1045, 615, 1085),
            line("10:00", 730, 1045, 830, 1085),
            line("20:00", 935, 1045, 1040, 1085),
            line("관리", 1370, 1045, 1510, 1085),
            line("유진", 1785, 1045, 1860, 1085),
            line("아자다", 1960, 1045, 2070, 1085),
            line("14:00", 2185, 1045, 2285, 1085),
            line("02:00", 2390, 1045, 2500, 1085),
            line("관리", 2830, 1045, 3000, 1085),
            line("유진", 1830, 3840, 1905, 3880),
          ],
        },
      ],
    },
  ]);
  const rows = parseAttendanceOcrText(text);
  assert.deepEqual(
    rows.slice(0, 2).map(({ side, section, name, manualIn, manualOut }) => ({
      side,
      section,
      name,
      manualIn,
      manualOut,
    })),
    [
      { side: "left", section: "관리자", name: "김건우", manualIn: "10:00", manualOut: "20:00" },
      { side: "right", section: "석간", name: "아자다", manualIn: "14:00", manualOut: "02:00" },
    ],
  );
});

test("같은 날짜의 기존 2단 출근부를 OCR 재실행 기준값으로 복원한다", async () => {
  const workbook = XLSX.utils.book_new();
  const matrix = Array.from({ length: 12 }, () => Array<unknown>(14).fill(null));
  matrix[1][0] = "일자 : 2026-07-21(화요일)";
  matrix[8] = [
    "구간", "소속", "성명", "출근", "퇴근", "비고", "구분",
    "구간", "소속", "성명", "출근", "퇴근", "비고", "구분",
  ];
  matrix[9] = [
    "관리자", "유진", "김건우", "10:00", 20 / 24, "", "관리",
    "석간(A)", "유진", "아자다", "14:00", "02:00", "연장", "관리",
  ];
  matrix[10] = [
    "주간", "한울", "진성혁", "09:00", "18:00", "", "장비/입고",
    "파트타임", "유진", "윤건웅", "21:00", "01:00", "", "일반/출고",
  ];
  XLSX.utils.book_append_sheet(workbook, XLSX.utils.aoa_to_sheet(matrix), "0721");
  const source = new File(
    [XLSX.write(workbook, { type: "buffer", bookType: "xlsx" })],
    "7월(0721).xlsx",
  );
  const restored = await createOcrRowsFromAttendanceTarget(
    source as unknown as globalThis.File,
    "0721",
  );
  assert.equal(restored.detectedDate, "2026-07-21");
  assert.deepEqual(
    restored.rows.map(({ side, name, manualIn, manualOut }) => ({ side, name, manualIn, manualOut })),
    [
      { side: "left", name: "김건우", manualIn: "10:00", manualOut: "20:00" },
      { side: "left", name: "진성혁", manualIn: "09:00", manualOut: "18:00" },
      { side: "right", name: "아자다", manualIn: "14:00", manualOut: "02:00" },
      { side: "right", name: "윤건웅", manualIn: "21:00", manualOut: "01:00" },
    ],
  );
});

test("검토 완료한 OCR 행을 기존 파이프라인용 엑셀로 변환한다", async () => {
  const file = createManualWorkbookFromOcr(
    [
      ocrRow({
        section: "A 09:00~18:00",
        manualIn: "08:55",
        manualOut: "18:10",
        note: "V",
        nameYellow: true,
      }),
    ],
    new Date(2026, 6, 20),
  );
  const workbook = XLSX.read(await file.arrayBuffer(), { type: "array", cellDates: true });
  assert.deepEqual(workbook.SheetNames, ["0720"]);
  const rows = XLSX.utils.sheet_to_json<unknown[]>(workbook.Sheets["0720"], {
    header: 1,
    defval: null,
  });
  assert.equal(rows[2][2], "성명");
  assert.equal(rows[3][2], "김백용");
  assert.equal(rows[3][3], "08:55");
  assert.equal(rows[3][5], "V");
  assert.equal(rows[3][8], true);
});

test("검수 완료 JSON은 취소 행을 제외한 수기 임시 엑셀로 변환한다", async () => {
  const source = new File(
    [JSON.stringify({
      work_date: "2026-07-21",
      workers: [
        {
          side: "left",
          section: "주간 09:00~18:00",
          affiliation: "한울",
          name_raw: "김백용",
          check_in: "09:00",
          check_out: "18:00",
          original_note: "신규",
          category: "일반",
          name_yellow: true,
          ocr_confidence: 0.98,
          review_required: false,
        },
        { name_raw: "취소작업자", check_in: "09:00", check_out: "18:00", cancelled: true },
      ],
    })],
    "검수완료.json",
    { type: "application/json" },
  );
  const converted = await createManualWorkbookFromIntermediateJson(
    source as unknown as globalThis.File,
  );
  const workbook = XLSX.read(await converted.file.arrayBuffer(), { type: "array" });
  const rows = XLSX.utils.sheet_to_json<unknown[]>(workbook.Sheets["0721"], {
    header: 1,
    defval: null,
  });
  assert.equal(rows[3][2], "김백용");
  assert.equal(rows[4], undefined);
  assert.equal(rows[3][1], "한울");
  assert.equal(rows[3][8], true);
});
