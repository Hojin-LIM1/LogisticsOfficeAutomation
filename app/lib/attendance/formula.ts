function shiftReference(
  reference: string,
  startRow: number,
  count: number,
  rangeEnd = false,
): string {
  const matched = reference.match(/^(\$?[A-Z]{1,3})(\$?)(\d+)$/);
  if (!matched) return reference;
  const row = Number(matched[3]);
  const shouldShift = row >= startRow || (rangeEnd && row === startRow - 1);
  return `${matched[1]}${matched[2]}${shouldShift ? row + count : row}`;
}

function normalizedSheetQualifier(qualifier: string): string {
  const withoutBang = qualifier.slice(0, -1);
  if (withoutBang.startsWith("'") && withoutBang.endsWith("'")) {
    return withoutBang.slice(1, -1).replaceAll("''", "'");
  }
  return withoutBang;
}

function adjustFormulaSegment(
  segment: string,
  currentSheetName: string,
  startRow: number,
  count: number,
): string {
  const referencePattern =
    /(?<![A-Za-z0-9_.])(?:('(?:[^']|'')+'!|[A-Za-z_][A-Za-z0-9_.]*!))?(\$?[A-Z]{1,3}\$?\d+)(?::(\$?[A-Z]{1,3}\$?\d+))?(?![A-Za-z0-9_.(])/g;
  return segment.replace(
    referencePattern,
    (match, qualifier: string | undefined, first: string, second?: string) => {
      if (
        qualifier &&
        normalizedSheetQualifier(qualifier).localeCompare(currentSheetName, undefined, {
          sensitivity: "accent",
        }) !== 0
      ) {
        return match;
      }
      const shiftedFirst = shiftReference(first, startRow, count);
      if (!second) return `${qualifier ?? ""}${shiftedFirst}`;
      return `${qualifier ?? ""}${shiftedFirst}:${shiftReference(second, startRow, count, true)}`;
    },
  );
}

export function adjustFormulaForInsertedRows(
  formula: string,
  currentSheetName: string,
  startRow: number,
  count: number,
): string {
  let output = "";
  let segmentStart = 0;
  let index = 0;
  while (index < formula.length) {
    if (formula[index] !== '"') {
      index += 1;
      continue;
    }
    output += adjustFormulaSegment(
      formula.slice(segmentStart, index),
      currentSheetName,
      startRow,
      count,
    );
    const stringStart = index;
    index += 1;
    while (index < formula.length) {
      if (formula[index] === '"' && formula[index + 1] === '"') {
        index += 2;
      } else if (formula[index] === '"') {
        index += 1;
        break;
      } else {
        index += 1;
      }
    }
    output += formula.slice(stringStart, index);
    segmentStart = index;
  }
  output += adjustFormulaSegment(
    formula.slice(segmentStart),
    currentSheetName,
    startRow,
    count,
  );
  return output;
}
