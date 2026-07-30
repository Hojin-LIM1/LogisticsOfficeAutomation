import type {
  AttendanceConfig,
  CapsAggregate,
  CapsEventRow,
  ManualAttendanceRow,
  ProcessingSummary,
  ReportRow,
  ValidationIssue,
} from "./types.ts";

const DATE_IN_FILENAME = /(?:^|\D)(20\d{6})(?:\D|$)/;
const ATTENDANCE_STATUSES = new Set(["휴무", "연차", "결근", "반차", "조퇴"]);

export const NAME_ALIASES: Readonly<Record<string, string>> = {
  전현민: "천현민",
  서향규: "서형규",
};

export function parseCapsDate(fileName: string): Date {
  const matched = fileName.match(DATE_IN_FILENAME)?.[1];
  if (!matched) {
    throw new Error(
      "CAPS 파일명에서 8자리 날짜를 찾지 못했습니다. 예: 20260701.xls",
    );
  }

  const year = Number(matched.slice(0, 4));
  const month = Number(matched.slice(4, 6));
  const day = Number(matched.slice(6, 8));
  const parsed = new Date(year, month - 1, day);

  if (
    parsed.getFullYear() !== year ||
    parsed.getMonth() !== month - 1 ||
    parsed.getDate() !== day
  ) {
    throw new Error(`CAPS 파일명의 날짜가 올바르지 않습니다: ${matched}`);
  }

  return parsed;
}

export function previousDate(date: Date): Date {
  return new Date(date.getFullYear(), date.getMonth(), date.getDate() - 1);
}

export function nextDate(date: Date): Date {
  return new Date(date.getFullYear(), date.getMonth(), date.getDate() + 1);
}

export function sameDate(left: Date, right: Date): boolean {
  return (
    left.getFullYear() === right.getFullYear() &&
    left.getMonth() === right.getMonth() &&
    left.getDate() === right.getDate()
  );
}

export function formatSheetDate(date: Date): string {
  return `${String(date.getMonth() + 1).padStart(2, "0")}${String(
    date.getDate(),
  ).padStart(2, "0")}`;
}

export function formatCapsSheetName(date: Date): string {
  return `CAPS_${date.getFullYear()}${String(date.getMonth() + 1).padStart(
    2,
    "0",
  )}${String(date.getDate()).padStart(2, "0")}`;
}

export function normalizeName(name: unknown, prefix = "(유진)"): string {
  const compact = String(name ?? "")
    .replaceAll(prefix, "")
    .replace(/\s+/g, "")
    .trim();
  const company = prefix.replace(/[()\s]/g, "");
  const wrapped = company
    ? compact.match(new RegExp(`^${company.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}\\(([^()]+)\\)$`))
    : null;
  const unwrapped = wrapped?.[1] ?? compact;
  return NAME_ALIASES[unwrapped] ?? unwrapped;
}

export function formatDisplayName(name: string, prefix: string): string {
  const normalized = normalizeName(name, prefix);
  return normalized ? `${prefix}${normalized}` : "";
}

export function findDuplicateManualNames(
  rows: ManualAttendanceRow[],
  prefix: string,
): Array<{ name: string; sourceRows: number[] }> {
  const grouped = new Map<string, number[]>();
  for (const row of rows) {
    const name = normalizeName(row.name, prefix);
    if (!name) continue;
    const sourceRows = grouped.get(name) ?? [];
    sourceRows.push(row.sourceRow);
    grouped.set(name, sourceRows);
  }
  return [...grouped]
    .filter(([, sourceRows]) => sourceRows.length > 1)
    .map(([name, sourceRows]) => ({ name, sourceRows }));
}

export function classifyPosition(section: unknown, category: unknown): string {
  const normalizedSection = String(section ?? "").trim();
  const normalizedCategory = String(category ?? "").trim();

  if (/^(?:실제\s*)?관리자(?:$|\s|[-_/()])/u.test(normalizedSection)) return "관리자";
  if (normalizedCategory.includes("장비")) return "장비";
  if (normalizedCategory.includes("일반")) return "일반";
  if (normalizedCategory.includes("관리")) return "장비";
  return "미분류";
}

export function normalizeTime(value: unknown): string | null {
  if (value === null || value === undefined || value === "") return null;

  if (value instanceof Date && !Number.isNaN(value.getTime())) {
    return `${String(value.getHours()).padStart(2, "0")}:${String(
      value.getMinutes(),
    ).padStart(2, "0")}`;
  }

  if (typeof value === "number" && Number.isFinite(value)) {
    const fraction = ((value % 1) + 1) % 1;
    const totalMinutes = Math.round(fraction * 24 * 60) % (24 * 60);
    return `${String(Math.floor(totalMinutes / 60)).padStart(2, "0")}:${String(
      totalMinutes % 60,
    ).padStart(2, "0")}`;
  }

  const originalText = String(value).trim();
  if (ATTENDANCE_STATUSES.has(originalText)) return originalText;
  const text = originalText
    .replace(/[;；]/g, ":")
    .replace(/^[Oo](?=\d)/, "0")
    .replace(/^[lI|](?=\d)/, "1");
  const nextDay = text.match(/^\+\s*(\d{1,2})[:시](\d{1,2})(?:[:분]\d{1,2})?$/);
  if (nextDay) {
    const hour = Number(nextDay[1]);
    const minute = Number(nextDay[2]);
    if (hour <= 23 && minute <= 59) {
      return `+${String(hour).padStart(2, "0")}:${String(minute).padStart(
        2,
        "0",
      )}`;
    }
  }
  const compactNextDay = text.match(/^\+(\d{1,2})(\d{2})$/);
  if (compactNextDay) {
    const hour = Number(compactNextDay[1]);
    const minute = Number(compactNextDay[2]);
    if (hour <= 23 && minute <= 59) {
      return `+${String(hour).padStart(2, "0")}:${String(minute).padStart(
        2,
        "0",
      )}`;
    }
  }
  const hhmm = text.match(/(?:^|\s)(\d{1,2})[:시](\d{1,2})(?:[:분]\d{1,2})?/);
  if (hhmm) {
    const hour = Number(hhmm[1]);
    const minute = Number(hhmm[2]);
    if ((hour <= 23 && minute <= 59) || (hour === 24 && minute === 0)) {
      return `${String(hour).padStart(2, "0")}:${String(minute).padStart(
        2,
        "0",
      )}`;
    }
  }

  const compact = text.match(/^(\d{1,2})(\d{2})$/);
  if (compact) {
    const hour = Number(compact[1]);
    const minute = Number(compact[2]);
    if ((hour <= 23 && minute <= 59) || (hour === 24 && minute === 0)) {
      return `${String(hour).padStart(2, "0")}:${String(minute).padStart(
        2,
        "0",
      )}`;
    }
  }

  return null;
}

export function timeToMinutes(time: string | null): number | null {
  if (!time) return null;
  const matched = time.match(/^(\+)?(\d{2}):(\d{2})$/);
  if (!matched) return null;
  return (matched[1] ? 24 * 60 : 0) + Number(matched[2]) * 60 + Number(matched[3]);
}

function asNextDayWhenScheduled(time: string | null, scheduled: string | null): string | null {
  if (!time || !scheduled?.startsWith("+") || time.startsWith("+") || time === "24:00") {
    return time;
  }
  return `+${time}`;
}

export function timesDiffer(
  left: string | null,
  right: string | null,
  toleranceMinutes = 0,
): boolean {
  if (!left && !right) return false;
  if (!left || !right) return true;
  const leftMinutes = timeToMinutes(left);
  const rightMinutes = timeToMinutes(right);
  if (leftMinutes === null || rightMinutes === null) return left !== right;
  return Math.abs(leftMinutes - rightMinutes) > Math.max(0, toleranceMinutes);
}

export function parseScheduleRange(section: unknown): {
  scheduledIn: string | null;
  scheduledOut: string | null;
} {
  const text = String(section ?? "");
  const matches = [...text.matchAll(/(\d{1,2})\s*[:시]\s*(\d{1,2})/g)]
    .map((match) => normalizeTime(`${match[1]}:${match[2]}`))
    .filter((time): time is string => Boolean(time));
  const scheduledIn = matches[0] ?? null;
  let scheduledOut = matches[1] ?? null;
  const inMinutes = timeToMinutes(scheduledIn);
  const outMinutes = timeToMinutes(scheduledOut);
  if (
    scheduledOut &&
    scheduledOut !== "24:00" &&
    inMinutes !== null &&
    outMinutes !== null &&
    outMinutes <= inMinutes
  ) {
    scheduledOut = `+${scheduledOut}`;
  }
  return { scheduledIn, scheduledOut };
}

export function isPartTime(section: unknown, category: unknown): boolean {
  return /(?:파트\s*(?:time|타임)|part\s*time)/i.test(
    `${String(section ?? "")} ${String(category ?? "")}`,
  );
}

export function usesEquipmentShade(category: unknown): boolean {
  const value = String(category ?? "").replace(/\s+/g, "");
  if (value.includes("일반")) return false;
  return value.includes("장비/입고") || value.includes("장비/출고");
}

export function meaningfulAttendanceNote(value: unknown): string {
  const markers = /^(?:[oov0]|✓|✔|○|●|◯)$/i;
  const tokens = String(value ?? "")
    .split(/[\s,\/]+/)
    .map((token) => token.trim())
    .filter((token) => token && !markers.test(token));
  return [...new Set(tokens)].join("/");
}

export function combineAttendanceNotes(...values: Array<string | null | undefined>): string {
  const tokens = values
    .flatMap((value) => String(value ?? "").split("/"))
    .map((token) => token.trim())
    .filter(Boolean);
  return [...new Set(tokens)].join("/");
}

export function missingCapsNote(
  capsIn: string | null,
  capsOut: string | null,
): string {
  if (!capsIn && !capsOut) return "caps 상 기록 없음";
  if (!capsIn) return "Caps 상 출근 기록 없음";
  if (!capsOut) return "Caps 상 퇴근 기록 없음";
  return "";
}

export function earlyLateNote(
  actualIn: string | null,
  actualOut: string | null,
  scheduledIn: string | null,
  scheduledOut: string | null,
): string {
  const actualInMinutes = timeToMinutes(actualIn);
  const actualOutMinutes = timeToMinutes(asNextDayWhenScheduled(actualOut, scheduledOut));
  const scheduledInMinutes = timeToMinutes(scheduledIn);
  const scheduledOutMinutes = timeToMinutes(scheduledOut);
  const early =
    actualInMinutes !== null &&
    scheduledInMinutes !== null &&
    actualInMinutes < scheduledInMinutes;
  const late =
    actualOutMinutes !== null &&
    scheduledOutMinutes !== null &&
    actualOutMinutes > scheduledOutMinutes;
  if (early && late) return "조출/연장";
  if (early) return "조출";
  if (late) return "연장";
  return "";
}

function earliest(times: Array<string | null>): string | null {
  return (
    times
      .filter((time): time is string => Boolean(time))
      .sort((left, right) => (timeToMinutes(left) ?? 0) - (timeToMinutes(right) ?? 0))[0] ??
    null
  );
}

function latest(times: Array<string | null>): string | null {
  return (
    times
      .filter((time): time is string => Boolean(time))
      .sort((left, right) => (timeToMinutes(left) ?? 0) - (timeToMinutes(right) ?? 0))
      .at(-1) ?? null
  );
}

export function aggregateCapsEvents(
  events: CapsEventRow[],
  prefix: string,
): Map<string, CapsAggregate> {
  const grouped = new Map<string, CapsEventRow[]>();

  for (const event of events) {
    const name = normalizeName(event.name, prefix);
    if (!name) continue;
    grouped.set(name, [...(grouped.get(name) ?? []), event]);
  }

  return new Map(
    [...grouped].map(([name, rows]) => {
      const explicitIn = rows.map((row) => row.checkIn);
      const explicitOut = rows.map((row) => row.checkOut);
      const allEventTimes = rows.map((row) => row.eventTime);
      const incomingEvents = rows
        .filter((row) => /입|출근|IN/i.test(row.eventType))
        .map((row) => row.eventTime);
      const outgoingEvents = rows
        .filter((row) => /퇴|출문|OUT/i.test(row.eventType))
        .map((row) => row.eventTime);
      const hasTypedEvents = rows.some((row) =>
        /입|출근|IN|퇴|출문|OUT/i.test(row.eventType),
      );

      return [
        name,
        {
          name,
          checkIn:
            earliest(explicitIn) ??
            earliest(incomingEvents) ??
            (hasTypedEvents ? null : earliest(allEventTimes)),
          checkOut:
            latest(explicitOut) ??
            latest(outgoingEvents) ??
            (hasTypedEvents ? null : latest(allEventTimes)),
          sourceRows: rows.map((row) => row.sourceRow),
        },
      ];
    }),
  );
}

export function buildReportRows(
  manualRows: ManualAttendanceRow[],
  caps: Map<string, CapsAggregate>,
  workDate: Date,
  config: AttendanceConfig,
): { rows: ReportRow[]; issues: ValidationIssue[] } {
  const issues: ValidationIssue[] = [];
  const manualNames = new Set<string>();

  const rows = manualRows
    .filter((row) => normalizeName(row.name, config.companyPrefix))
    .map((row) => {
      const lookupName = normalizeName(row.name, config.companyPrefix);
      const capsRow = caps.get(lookupName);
      const position = classifyPosition(row.section, row.category);
      const manualIn = normalizeTime(row.manualIn);
      const manualOut = normalizeTime(row.manualOut);
      const capsIn = capsRow?.checkIn ?? null;
      const capsOut = capsRow?.checkOut ?? null;
      // CAPS 보고서는 실제 출입 기록을 우선하고, CAPS에 없는 필드만 수기값으로 보완한다.
      // 수기 출근부 출력은 별도로 manualIn/manualOut을 사용한다.
      const outputIn = capsIn ?? manualIn;
      const outputOut = capsOut ?? manualOut;
      const { scheduledIn, scheduledOut } = parseScheduleRange(row.section);
      const highlighted = config.highlightNames.some(
        (target) => normalizeName(target, config.companyPrefix) === lookupName,
      );
      manualNames.add(lookupName);

      const capsNote = missingCapsNote(capsIn, capsOut);
      const scheduleNote = earlyLateNote(
        manualIn,
        manualOut,
        scheduledIn,
        scheduledOut,
      );
      const manualNote = meaningfulAttendanceNote(row.note);
      const attendanceNote = combineAttendanceNotes(manualNote, scheduleNote);
      if (capsNote) {
        const category = !capsIn && !capsOut
          ? "CAPS 기록 없음"
          : !capsIn
            ? "CAPS 출근 기록 없음"
            : "CAPS 퇴근 기록 없음";
        issues.push({
          category,
          name: lookupName,
          detail: `${capsNote}. 수기 기록이 있는 시간은 수기값을 반영하고, 양쪽 모두 없으면 공란으로 둡니다.`,
          sourceRow: row.sourceRow,
          manualValue: `${manualIn ?? "-"}~${manualOut ?? "-"}`,
          capsValue: `${capsIn ?? "-"}~${capsOut ?? "-"}`,
          actionRequired: true,
        });
      }
      if (
        (manualIn || manualOut) &&
        (capsIn || capsOut) &&
        (timesDiffer(manualIn, capsIn, config.timeToleranceMinutes) ||
          timesDiffer(manualOut, capsOut, config.timeToleranceMinutes))
      ) {
        issues.push({
          category: "수기-CAPS 시간 불일치",
          name: lookupName,
          detail: `수기 ${manualIn ?? "-"}~${manualOut ?? "-"} / CAPS ${
            capsIn ?? "-"
          }~${capsOut ?? "-"}`,
          sourceRow: row.sourceRow,
          manualValue: `${manualIn ?? "-"}~${manualOut ?? "-"}`,
          capsValue: `${capsIn ?? "-"}~${capsOut ?? "-"}`,
          actionRequired: true,
        });
      }

      if (position === "미분류") {
        issues.push({
          category: "직급 미분류",
          name: lookupName,
          detail: `구간 '${row.section || "공란"}', 구분 '${row.category || "공란"}'`,
          sourceRow: row.sourceRow,
        });
      }

      const ocrConfidence =
        row.ocrConfidence === null || row.ocrConfidence === undefined
          ? null
          : row.ocrConfidence > 1
            ? row.ocrConfidence / 100
            : row.ocrConfidence;
      if (row.reviewRequired || (ocrConfidence !== null && ocrConfidence < 0.85)) {
        issues.push({
          category: "OCR 검수 필요",
          name: lookupName,
          detail: `OCR 신뢰도 ${ocrConfidence === null ? "미확인" : `${Math.round(ocrConfidence * 100)}%`} · 원본 사진과 이름·시간을 확인해 주세요.`,
          sourceRow: row.sourceRow,
          actionRequired: true,
        });
      }

      return {
        sourceRow: row.sourceRow,
        workDate,
        displayName: formatDisplayName(lookupName, config.companyPrefix),
        lookupName,
        rawName: row.name,
        position,
        section: row.section,
        category: row.category,
        company: row.company?.trim() || "유진",
        originalNote: String(row.note ?? "").trim(),
        manualNote,
        calculatedNote: scheduleNote,
        attendanceNote,
        capsNote,
        panelIndex: row.panelIndex ?? 0,
        capsOnly: false,
        manualIn,
        manualOut,
        capsIn,
        capsOut,
        outputIn,
        outputOut,
        scheduledIn,
        scheduledOut,
        note: capsNote,
        highlighted,
        manualHighlighted: row.nameYellow === true,
        ocrConfidence,
        reviewRequired:
          row.reviewRequired === true ||
          (ocrConfidence !== null && ocrConfidence < 0.85),
        equipmentShaded: usesEquipmentShade(row.category),
        partTime: isPartTime(row.section, row.category),
      };
    });

  for (const [capsName, capsRow] of caps) {
    if (!manualNames.has(capsName)) {
      const capsIn = capsRow.checkIn;
      const capsOut = capsRow.checkOut;
      const sourceRow = capsRow.sourceRows[0] ?? 0;
      issues.push({
        category: "CAPS 전용 인원",
        name: capsName,
        detail: `CAPS에는 있으나 수기 출퇴근 현황에 없어 최종 명단에는 추가하지 않았습니다. (${capsIn ?? "-"}~${capsOut ?? "-"})`,
        sourceRow,
        capsValue: `${capsIn ?? "-"}~${capsOut ?? "-"}`,
        actionRequired: true,
      });
    }
  }

  return { rows, issues };
}

export function summarize(
  rows: ReportRow[],
  issues: ValidationIssue[],
): ProcessingSummary {
  const affectedNames = new Set(issues.map((issue) => issue.name));
  return {
    totalPeople: rows.length,
    normalCount: rows.filter((row) => !affectedNames.has(row.lookupName)).length,
    issueCount: issues.length,
    missingCapsCount: issues.filter((issue) =>
      ["CAPS 기록 없음", "CAPS 출근 기록 없음", "CAPS 퇴근 기록 없음"].includes(
        issue.category,
      ),
    ).length,
    mismatchCount: issues.filter(
      (issue) => issue.category === "수기-CAPS 시간 불일치",
    ).length,
    capsOnlyCount: issues.filter((issue) => issue.category === "CAPS 전용 인원")
      .length,
    unclassifiedCount: issues.filter(
      (issue) => issue.category === "직급 미분류",
    ).length,
  };
}
