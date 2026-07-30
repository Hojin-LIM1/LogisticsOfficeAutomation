import assert from "node:assert/strict";
import test from "node:test";
import * as XLSX from "xlsx";
import {
  compareUatWorkbooks,
  renderUatComparisonMarkdown,
} from "../scripts/compare-uat-workbooks.ts";

function workbook(rows: unknown[][], formula = "SUM(C2:C3)"): Uint8Array {
  const book = XLSX.utils.book_new();
  const sheet = XLSX.utils.aoa_to_sheet(rows);
  sheet.C4 = { t: "n", f: formula, v: 2, z: "0" };
  sheet["!ref"] = "A1:C4";
  sheet["!merges"] = [XLSX.utils.decode_range("A1:C1")];
  XLSX.utils.book_append_sheet(book, sheet, "0714");
  return XLSX.write(book, { type: "buffer", bookType: "xlsx", cellStyles: true });
}

test("동일한 생성본과 정답본은 UAT 비교를 통과한다", () => {
  const data = workbook([["출근부", null, null], ["김백용", "09:00", 1]]);
  const result = compareUatWorkbooks(data, data, "0714");
  assert.equal(result.passed, true);
  assert.equal(result.totalDifferences, 0);
  assert.match(renderUatComparisonMarkdown(result, "생성.xlsx", "정답.xlsx"), /결과: \*\*일치\*\*/);
});

test("셀 값과 합계 수식 차이를 위치별로 보고한다", () => {
  const generated = workbook([["출근부", null, null], ["김백용", "09:00", 1]]);
  const expected = workbook(
    [["출근부", null, null], ["김백용", "09:05", 1]],
    "SUM(C2:C4)",
  );
  const result = compareUatWorkbooks(generated, expected, "0714");
  assert.equal(result.passed, false);
  assert.ok(result.differences.some((difference) => difference.location === "0714!B2"));
  assert.ok(
    result.differences.some(
      (difference) => difference.location === "0714!C4" && difference.field === "formula",
    ),
  );
});
