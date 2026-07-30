import assert from "node:assert/strict";
import test from "node:test";
import {
  aggregateCapsEvents,
  buildReportRows,
  classifyPosition,
  earlyLateNote,
  findDuplicateManualNames,
  formatCapsSheetName,
  formatSheetDate,
  isPartTime,
  missingCapsNote,
  normalizeName,
  normalizeTime,
  parseCapsDate,
  parseScheduleRange,
  previousDate,
  summarize,
  timeToMinutes,
  timesDiffer,
  usesEquipmentShade,
} from "../app/lib/attendance/core.ts";
import { DEFAULT_CONFIG } from "../app/lib/attendance/types.ts";

test("CAPS 파일명에서 기준일과 근무일을 계산한다", () => {
  const capsDate = parseCapsDate("20260701.xls");
  const workDate = previousDate(capsDate);
  assert.equal(formatSheetDate(capsDate), "0701");
  assert.equal(formatSheetDate(workDate), "0630");
  assert.equal(formatCapsSheetName(capsDate), "CAPS_20260701");
  assert.throws(() => parseCapsDate("CAPS오늘.xls"), /8자리 날짜/);
});

test("시간과 이름을 비교 가능한 값으로 정규화한다", () => {
  assert.equal(normalizeName(" (유진) 김 백 용 "), "김백용");
  assert.equal(normalizeName("유진(박광현)"), "박광현");
  assert.equal(normalizeName("전현민"), "천현민");
  assert.equal(normalizeName("서향규"), "서형규");
  assert.equal(normalizeTime("9:00"), "09:00");
  assert.equal(normalizeTime("09:00:00"), "09:00");
  assert.equal(normalizeTime("7;00"), "07:00");
  assert.equal(normalizeTime("O1:00"), "01:00");
  assert.equal(normalizeTime("l6:00"), "16:00");
  assert.equal(normalizeTime("+03:38"), "+03:38");
  assert.equal(normalizeTime("+338"), "+03:38");
  assert.equal(normalizeTime("24:00"), "24:00");
  assert.equal(timeToMinutes("24:00"), 24 * 60);
  assert.equal(timeToMinutes("+03:38"), 24 * 60 + 3 * 60 + 38);
  assert.equal(normalizeTime(0.375), "09:00");
  assert.equal(normalizeTime("잘못된 값"), null);
});

test("접두어와 공백 정규화 후 중복되는 수기 이름을 원본 행과 함께 찾는다", () => {
  assert.deepEqual(
    findDuplicateManualNames(
      [
        { sourceRow: 3, name: "김 백용", section: "A", category: "일반", manualIn: null, manualOut: null },
        { sourceRow: 7, name: "(유진)김백용", section: "B", category: "일반", manualIn: null, manualOut: null },
        { sourceRow: 8, name: "김건우", section: "B", category: "일반", manualIn: null, manualOut: null },
      ],
      "(유진)",
    ),
    [{ name: "김백용", sourceRows: [3, 7] }],
  );
});

test("설정한 허용 오차 안의 시간 차이는 정상으로 본다", () => {
  assert.equal(timesDiffer("09:00", "09:05", 5), false);
  assert.equal(timesDiffer("09:00", "09:06", 5), true);
  assert.equal(timesDiffer("09:00", null, 10), true);
  assert.equal(timesDiffer(null, null, 0), false);
});

test("구간과 구분으로 직급을 분류한다", () => {
  assert.equal(classifyPosition("관리자", ""), "관리자");
  assert.equal(classifyPosition("관리자 09:00~18:00", ""), "관리자");
  assert.equal(classifyPosition("비관리자", "일반"), "일반");
  assert.equal(classifyPosition("A", "장비조"), "장비");
  assert.equal(classifyPosition("A", "관리 지원"), "장비");
  assert.equal(classifyPosition("A", "장비/일반"), "장비");
  assert.equal(classifyPosition("A", "일반"), "일반");
  assert.equal(classifyPosition("A", "기타"), "미분류");
});

test("구간 시간대와 구분에 따라 조출·연장과 음영 정책을 계산한다", () => {
  assert.deepEqual(parseScheduleRange("A구간 09:00~18:00"), {
    scheduledIn: "09:00",
    scheduledOut: "18:00",
  });
  assert.equal(earlyLateNote("08:50", "18:10", "09:00", "18:00"), "조출/연장");
  assert.equal(earlyLateNote("09:00", "18:10", "09:00", "18:00"), "연장");
  assert.equal(usesEquipmentShade("장비/입고"), true);
  assert.equal(usesEquipmentShade("장비/출고 일반"), false);
  assert.equal(isPartTime("파트TIME", "일반"), true);
  assert.equal(isPartTime("파트\n타임", "일반/출고"), true);
});

test("CAPS 일부 누락은 누락 종류별 문구를 만든다", () => {
  assert.equal(missingCapsNote(null, null), "caps 상 기록 없음");
  assert.equal(missingCapsNote(null, "18:00"), "Caps 상 출근 기록 없음");
  assert.equal(missingCapsNote("09:00", null), "Caps 상 퇴근 기록 없음");
});

test("중복 CAPS 기록은 최초 출근과 최종 퇴근으로 집계한다", () => {
  const aggregate = aggregateCapsEvents(
    [
      { sourceRow: 2, name: "김백용", checkIn: null, checkOut: null, eventTime: "08:58", eventType: "입문" },
      { sourceRow: 3, name: "김백용", checkIn: null, checkOut: null, eventTime: "12:01", eventType: "출문" },
      { sourceRow: 4, name: "김백용", checkIn: null, checkOut: null, eventTime: "13:00", eventType: "입문" },
      { sourceRow: 5, name: "김백용", checkIn: null, checkOut: null, eventTime: "18:17", eventType: "출문" },
    ],
    "(유진)",
  );
  assert.deepEqual(aggregate.get("김백용"), {
    name: "김백용",
    checkIn: "08:58",
    checkOut: "18:17",
    sourceRows: [2, 3, 4, 5],
  });
});

test("CAPS 익일 표시는 날짜 순서를 보존해 마지막 퇴근으로 집계한다", () => {
  const aggregate = aggregateCapsEvents(
    [
      { sourceRow: 2, name: "야간작업자", checkIn: null, checkOut: null, eventTime: "20:00", eventType: "IN" },
      { sourceRow: 3, name: "야간작업자", checkIn: null, checkOut: null, eventTime: "23:50", eventType: "OUT" },
      { sourceRow: 4, name: "야간작업자", checkIn: null, checkOut: null, eventTime: "+03:38", eventType: "OUT" },
    ],
    "(유진)",
  );

  assert.equal(aggregate.get("야간작업자")?.checkIn, "20:00");
  assert.equal(aggregate.get("야간작업자")?.checkOut, "+03:38");
});

test("CAPS 출근 이벤트만 있으면 퇴근 기록을 임의 생성하지 않는다", () => {
  const aggregate = aggregateCapsEvents(
    [
      { sourceRow: 2, name: "김백용", checkIn: null, checkOut: null, eventTime: "09:00", eventType: "IN" },
    ],
    "(유진)",
  );
  assert.equal(aggregate.get("김백용")?.checkIn, "09:00");
  assert.equal(aggregate.get("김백용")?.checkOut, null);
});

test("보고서 행과 검증 이슈를 함께 만든다", () => {
  const caps = aggregateCapsEvents(
    [
      { sourceRow: 2, name: "김백용", checkIn: "09:02", checkOut: "18:00", eventTime: null, eventType: "" },
      { sourceRow: 3, name: "수기없음", checkIn: "09:00", checkOut: "18:00", eventTime: null, eventType: "" },
    ],
    "(유진)",
  );
  const { rows, issues } = buildReportRows(
    [
      { sourceRow: 2, name: "김백용", section: "A", category: "일반", manualIn: "09:00", manualOut: "18:00" },
      { sourceRow: 3, name: "미등록", section: "A", category: "기타", manualIn: "09:00", manualOut: "18:00" },
    ],
    caps,
    new Date(2026, 5, 30),
    DEFAULT_CONFIG,
  );
  assert.equal(rows[0].displayName, "(유진)김백용");
  assert.equal(rows[0].outputIn, "09:02");
  assert.equal(rows[0].note, "");
  assert.equal(rows[0].highlighted, true);
  assert.equal(rows[1].note, "caps 상 기록 없음");
  assert.equal(rows.length, 2);
  assert.deepEqual(
    new Set(issues.map((issue) => issue.category)),
    new Set(["수기-CAPS 시간 불일치", "CAPS 기록 없음", "직급 미분류", "CAPS 전용 인원"]),
  );
  const summary = summarize(rows, issues);
  assert.equal(summary.totalPeople, 2);
  assert.equal(summary.mismatchCount, 1);
  assert.equal(summary.missingCapsCount, 1);
  assert.equal(summary.capsOnlyCount, 1);
});

test("CAPS 시간을 우선하고 CAPS에 없는 필드만 수기 시간으로 보완한다", () => {
  const caps = aggregateCapsEvents(
    [
      { sourceRow: 2, name: "퇴근누락", checkIn: "09:05", checkOut: null, eventTime: null, eventType: "" },
      { sourceRow: 3, name: "수기시간누락", checkIn: "10:00", checkOut: "16:00", eventTime: null, eventType: "" },
      { sourceRow: 4, name: "양쪽퇴근누락", checkIn: "09:00", checkOut: null, eventTime: null, eventType: "" },
    ],
    "(유진)",
  );
  const { rows } = buildReportRows(
    [
      { sourceRow: 2, name: "퇴근누락", section: "A", category: "일반", manualIn: "09:00", manualOut: "18:00" },
      { sourceRow: 3, name: "수기시간누락", section: "파트TIME", category: "일반", manualIn: null, manualOut: null },
      { sourceRow: 4, name: "양쪽퇴근누락", section: "A", category: "일반", manualIn: "09:00", manualOut: null },
    ],
    caps,
    new Date(2026, 5, 30),
    DEFAULT_CONFIG,
  );

  assert.equal(rows[0].outputIn, "09:05");
  assert.equal(rows[0].outputOut, "18:00");
  assert.equal(rows[0].note, "Caps 상 퇴근 기록 없음");
  assert.equal(rows[1].outputIn, "10:00");
  assert.equal(rows[1].outputOut, "16:00");
  assert.equal(rows[2].outputOut, null);
  assert.equal(rows[2].note, "Caps 상 퇴근 기록 없음");
});

test("500명 규모에서도 모든 인원을 누락 없이 처리한다", () => {
  const manualRows = Array.from({ length: 500 }, (_, index) => ({
    sourceRow: index + 2,
    name: `작업자${String(index + 1).padStart(3, "0")}`,
    section: "A",
    category: "일반",
    manualIn: "09:00",
    manualOut: "18:00",
  }));
  const capsEvents = manualRows.map((row) => ({
    sourceRow: row.sourceRow,
    name: row.name,
    checkIn: "09:00",
    checkOut: "18:00",
    eventTime: null,
    eventType: "",
  }));
  const caps = aggregateCapsEvents(capsEvents, "(유진)");
  const { rows, issues } = buildReportRows(
    manualRows,
    caps,
    new Date(2026, 5, 30),
    DEFAULT_CONFIG,
  );
  assert.equal(rows.length, 500);
  assert.equal(issues.length, 0);
});
