import { readFile, writeFile } from "node:fs/promises";
import { pathToFileURL } from "node:url";
import * as XLSX from "xlsx";

export interface UatDifference {
  scope: "workbook" | "sheet" | "cell";
  location: string;
  field: string;
  generated: unknown;
  expected: unknown;
}

export interface UatComparison {
  passed: boolean;
  sheetName: string;
  totalDifferences: number;
  truncated: boolean;
  differences: UatDifference[];
}

const CELL_ADDRESS = /^[A-Z]{1,3}\d+$/;

function stableValue(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(stableValue);
  if (value && typeof value === "object") {
    return Object.fromEntries(
      Object.entries(value as Record<string, unknown>)
        .sort(([left], [right]) => left.localeCompare(right))
        .map(([key, entry]) => [key, stableValue(entry)]),
    );
  }
  return value ?? null;
}

function signature(value: unknown): string {
  return JSON.stringify(stableValue(value));
}

function comparableCell(cell: XLSX.CellObject | undefined) {
  return {
    value: cell?.v ?? null,
    formula: cell?.f ?? null,
    numberFormat: cell?.z ?? null,
    style: stableValue(cell?.s ?? null),
  };
}

function comparableNames(workbook: XLSX.WorkBook) {
  return [...(workbook.Workbook?.Names ?? [])]
    .map((name) => ({ Name: name.Name, Ref: name.Ref, Sheet: name.Sheet ?? null }))
    .sort((left, right) => `${left.Name}:${left.Ref}`.localeCompare(`${right.Name}:${right.Ref}`));
}

function comparableSheetMetadata(workbook: XLSX.WorkBook) {
  return workbook.SheetNames.map((name, index) => ({
    name,
    hidden: workbook.Workbook?.Sheets?.[index]?.Hidden ?? 0,
  }));
}

export function compareUatWorkbooks(
  generatedData: ArrayBuffer | Uint8Array,
  expectedData: ArrayBuffer | Uint8Array,
  sheetName: string,
  maxReportedDifferences = 200,
): UatComparison {
  const generatedBook = XLSX.read(generatedData, { type: "array", cellStyles: true });
  const expectedBook = XLSX.read(expectedData, { type: "array", cellStyles: true });
  const differences: UatDifference[] = [];
  let totalDifferences = 0;
  const add = (difference: UatDifference) => {
    totalDifferences += 1;
    if (differences.length < maxReportedDifferences) differences.push(difference);
  };

  if (signature(generatedBook.SheetNames) !== signature(expectedBook.SheetNames)) {
    add({
      scope: "workbook",
      location: "시트 순서",
      field: "SheetNames",
      generated: generatedBook.SheetNames,
      expected: expectedBook.SheetNames,
    });
  }
  if (
    signature(comparableSheetMetadata(generatedBook)) !==
    signature(comparableSheetMetadata(expectedBook))
  ) {
    add({
      scope: "workbook",
      location: "시트 표시 상태",
      field: "Workbook.Sheets.Hidden",
      generated: comparableSheetMetadata(generatedBook),
      expected: comparableSheetMetadata(expectedBook),
    });
  }
  if (signature(comparableNames(generatedBook)) !== signature(comparableNames(expectedBook))) {
    add({
      scope: "workbook",
      location: "정의된 이름",
      field: "Workbook.Names",
      generated: comparableNames(generatedBook),
      expected: comparableNames(expectedBook),
    });
  }

  const generatedSheet = generatedBook.Sheets[sheetName];
  const expectedSheet = expectedBook.Sheets[sheetName];
  if (!generatedSheet || !expectedSheet) {
    add({
      scope: "sheet",
      location: sheetName,
      field: "존재 여부",
      generated: Boolean(generatedSheet),
      expected: Boolean(expectedSheet),
    });
  } else {
    const generatedAddresses = Object.keys(generatedSheet).filter((key) => CELL_ADDRESS.test(key));
    const expectedAddresses = Object.keys(expectedSheet).filter((key) => CELL_ADDRESS.test(key));
    const addresses = [...new Set([...generatedAddresses, ...expectedAddresses])].sort(
      (left, right) => {
        const leftCell = XLSX.utils.decode_cell(left);
        const rightCell = XLSX.utils.decode_cell(right);
        return leftCell.r - rightCell.r || leftCell.c - rightCell.c;
      },
    );
    for (const address of addresses) {
      const generatedCell = comparableCell(generatedSheet[address]);
      const expectedCell = comparableCell(expectedSheet[address]);
      for (const field of ["value", "formula", "numberFormat", "style"] as const) {
        if (signature(generatedCell[field]) !== signature(expectedCell[field])) {
          add({
            scope: "cell",
            location: `${sheetName}!${address}`,
            field,
            generated: generatedCell[field],
            expected: expectedCell[field],
          });
        }
      }
    }

    const sheetProperties = [
      "!ref",
      "!merges",
      "!autofilter",
      "!rows",
      "!cols",
      "!margins",
      "!protect",
    ] as const;
    for (const field of sheetProperties) {
      if (signature(generatedSheet[field]) !== signature(expectedSheet[field])) {
        add({
          scope: "sheet",
          location: sheetName,
          field,
          generated: stableValue(generatedSheet[field]),
          expected: stableValue(expectedSheet[field]),
        });
      }
    }
  }

  return {
    passed: totalDifferences === 0,
    sheetName,
    totalDifferences,
    truncated: totalDifferences > differences.length,
    differences,
  };
}

function markdownValue(value: unknown): string {
  const serialized = JSON.stringify(value) ?? "null";
  return `\`${serialized.replaceAll("`", "\\`").replaceAll("|", "\\|").slice(0, 240)}\``;
}

export function renderUatComparisonMarkdown(
  result: UatComparison,
  generatedFile: string,
  expectedFile: string,
): string {
  const lines = [
    "# 출퇴근 자동화 UAT 비교 리포트",
    "",
    `- 생성본: \`${generatedFile}\``,
    `- 정답본: \`${expectedFile}\``,
    `- 비교 시트: \`${result.sheetName}\``,
    `- 결과: **${result.passed ? "일치" : "차이 확인 필요"}**`,
    `- 전체 차이: ${result.totalDifferences}건`,
    "",
    "> 이 리포트는 로컬 PC에만 저장하십시오. 차이 값에 이름 등 개인정보가 포함될 수 있습니다.",
    "",
  ];
  if (!result.differences.length) {
    lines.push("비교 가능한 셀 값·수식·표시 형식·스타일·병합 및 시트 구조가 일치합니다.");
    return `${lines.join("\n")}\n`;
  }
  lines.push("| 범위 | 위치 | 항목 | 생성본 | 정답본 |", "|---|---|---|---|---|");
  for (const difference of result.differences) {
    lines.push(
      `| ${difference.scope} | ${difference.location} | ${difference.field} | ${markdownValue(
        difference.generated,
      )} | ${markdownValue(difference.expected)} |`,
    );
  }
  if (result.truncated) lines.push("", "표가 길어 일부 차이만 표시했습니다.");
  return `${lines.join("\n")}\n`;
}

async function main() {
  const [generatedPath, expectedPath, sheetName, outputPath = "UAT_비교리포트.md"] =
    process.argv.slice(2);
  if (!generatedPath || !expectedPath || !sheetName) {
    throw new Error(
      "사용법: npm run uat:compare -- <생성본.xlsx> <정답본.xlsx> <대상시트> [리포트.md]",
    );
  }
  const [generatedData, expectedData] = await Promise.all([
    readFile(generatedPath),
    readFile(expectedPath),
  ]);
  const result = compareUatWorkbooks(generatedData, expectedData, sheetName);
  await writeFile(
    outputPath,
    renderUatComparisonMarkdown(result, generatedPath, expectedPath),
    "utf8",
  );
  process.stdout.write(
    `${result.passed ? "UAT 일치" : "UAT 차이 발견"}: ${result.totalDifferences}건 (${outputPath})\n`,
  );
  if (!result.passed) process.exitCode = 1;
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  main().catch((error: unknown) => {
    process.stderr.write(`${error instanceof Error ? error.message : String(error)}\n`);
    process.exitCode = 2;
  });
}
