import assert from "node:assert/strict";
import test from "node:test";
import { validateAttendanceConfig } from "../app/lib/attendance/config.ts";
import { adjustFormulaForInsertedRows } from "../app/lib/attendance/formula.ts";
import { DEFAULT_CONFIG } from "../app/lib/attendance/types.ts";

test("행 삽입 시 현재 시트의 참조와 범위 끝만 안전하게 보정한다", () => {
  assert.equal(
    adjustFormulaForInsertedRows("SUM(F2:F3)", "0714", 4, 2),
    "SUM(F2:F5)",
  );
  assert.equal(
    adjustFormulaForInsertedRows("A4+'0714'!$B$5", "0714", 4, 2),
    "A6+'0714'!$B$7",
  );
});

test("다른 시트 참조와 문자열 리터럴은 행 삽입 보정에서 변경하지 않는다", () => {
  assert.equal(
    adjustFormulaForInsertedRows("'CAPS_20260714'!B4+A4+\"F4\"", "0714", 4, 2),
    "'CAPS_20260714'!B4+A6+\"F4\"",
  );
  assert.equal(adjustFormulaForInsertedRows("LOG10(A4)", "0714", 4, 2), "LOG10(A6)");
});

test("설정값은 런타임에서 정규화하고 잘못된 행·열·모드를 거부한다", () => {
  const validConfig = { ...DEFAULT_CONFIG, workSheet: "0713", targetSheet: "0714" };
  const normalized = validateAttendanceConfig({
    ...validConfig,
    highlightNames: [" 김백용 ", "김백용"],
    targetColumns: { ...DEFAULT_CONFIG.targetColumns, name: " j " },
  });
  assert.deepEqual(normalized.highlightNames, ["김백용"]);
  assert.equal(normalized.targetColumns.name, "J");
  assert.throws(
    () => validateAttendanceConfig({ ...validConfig, dataStartRow: 0 }),
    /시작 행/,
  );
  assert.throws(
    () =>
      validateAttendanceConfig({
        ...validConfig,
        targetColumns: { ...DEFAULT_CONFIG.targetColumns, name: "B" },
      }),
    /겹치지/,
  );
  assert.throws(
    () => validateAttendanceConfig({ ...validConfig, formulaMode: "future" as never }),
    /지원하지 않는/,
  );
});
