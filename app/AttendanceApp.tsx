"use client";

/* eslint-disable @next/next/no-img-element -- OCR previews use short-lived local object URLs. */

import {
  AlertTriangle,
  ArrowRight,
  Building2,
  CalendarDays,
  Check,
  CheckCircle2,
  ChevronDown,
  ClipboardCheck,
  Clock3,
  DatabaseZap,
  Download,
  FileCheck2,
  FileImage,
  FileOutput,
  FileSpreadsheet,
  LockKeyhole,
  Plus,
  RefreshCw,
  ScanLine,
  Settings2,
  ShieldCheck,
  Sparkles,
  Trash2,
  UploadCloud,
  Users,
  X,
} from "lucide-react";
import { useEffect, useId, useMemo, useRef, useState } from "react";
import {
  formatSheetDate,
  parseCapsDate,
  previousDate,
} from "./lib/attendance/core";
import {
  DEFAULT_CONFIG,
  type AttendancePreflight,
  type AttendanceConfig,
  type ProcessingResult,
  type TargetColumnKey,
} from "./lib/attendance/types";
import type { OcrAttendanceRow } from "./lib/attendance/ocr";
import {
  fetchCloudOcrAvailability,
  isCloudOcrProvider,
  OCR_PROVIDER_LABELS,
  type CloudOcrAvailability,
  type OcrProvider,
} from "./lib/attendance/ocr-provider";

type FileKey = "work" | "caps" | "attendanceTarget" | "capsTarget";
type FilesState = Record<FileKey, File | null>;

interface InstallPromptEvent extends Event {
  prompt(): Promise<void>;
  userChoice: Promise<{ outcome: "accepted" | "dismissed"; platform: string }>;
}

interface OcrSession {
  sourceFile: File;
  previewUrl: string;
  provider: OcrProvider;
  stage: "consent" | "recognizing" | "review";
  progress: number;
  status: string;
  confidence: number | null;
  rawText: string;
  rows: OcrAttendanceRow[];
  workDate: string;
}

const FILE_SLOTS = [
  {
    key: "work" as const,
    eyebrow: "01 · 수기 현황",
    title: "출퇴근현황 엑셀·사진",
    help: "검수 JSON·엑셀 또는 로컬·Google·NAVER 사진 OCR",
    accept: ".json,.xlsx,image/jpeg,image/png,image/webp",
    icon: FileSpreadsheet,
    tone: "blue",
  },
  {
    key: "caps" as const,
    eyebrow: "02 · 출입 기록",
    title: "CAPS 원본 파일",
    help: "파일명 날짜 기준 · .xls/.xlsx 지원",
    accept: ".xls,.xlsx",
    icon: DatabaseZap,
    tone: "mint",
  },
  {
    key: "attendanceTarget" as const,
    eyebrow: "03 · 출근부 누적",
    title: "최신 월별 출근부",
    help: "신규 근무일 시트를 출근부찐 뒤에 추가",
    accept: ".xlsx",
    icon: FileOutput,
    tone: "navy",
  },
  {
    key: "capsTarget" as const,
    eyebrow: "04 · CAPS 누적",
    title: "최신 월별 CAPS 보고서",
    help: "신규 날짜·참조·검증 시트를 이어서 추가",
    accept: ".xlsx",
    icon: FileCheck2,
    tone: "blue",
  },
] as const;

const COLUMN_LABELS: Record<TargetColumnKey, string> = {
  workDate: "근무일자",
  name: "이름",
  position: "직급",
  checkIn: "출근",
  checkOut: "퇴근",
  fingerprint: "지문",
  summary: "요약",
  note: "비고",
  capsNote: "CAPS 특이사항",
};

function humanFileSize(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / 1024 / 1024).toFixed(1)} MB`;
}

function isOcrImage(file: File): boolean {
  return (
    file.type.startsWith("image/") ||
    /\.(?:jpe?g|png|webp)$/i.test(file.name)
  );
}

function formatDate(date: Date | null): string {
  if (!date) return "파일 선택 후 자동 계산";
  return new Intl.DateTimeFormat("ko-KR", {
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    weekday: "short",
  }).format(date);
}

function FileSlot({
  slot,
  file,
  ready = Boolean(file),
  status,
  onChange,
}: {
  slot: (typeof FILE_SLOTS)[number];
  file: File | null;
  ready?: boolean;
  status?: string;
  onChange: (file: File | null) => void;
}) {
  const inputId = useId();
  const Icon = slot.icon;
  const [dragging, setDragging] = useState(false);

  return (
    <article className={`file-card file-card-${slot.tone} ${ready ? "is-ready" : ""}`}>
      <div className="file-card-heading">
        <div className="file-icon" aria-hidden="true">
          <Icon size={20} strokeWidth={1.9} />
        </div>
        <div>
          <span>{slot.eyebrow}</span>
          <h3>{slot.title}</h3>
        </div>
        {ready ? (
          <span className="ready-check" aria-label="선택 완료">
            <Check size={15} />
          </span>
        ) : null}
      </div>

      {file ? (
        <div className="selected-file">
          <div className={`excel-mark ${isOcrImage(file) ? "image-mark" : ""}`}>
            {isOcrImage(file) ? "IMG" : "XL"}
          </div>
          <div className="selected-file-copy">
            <strong title={file.name}>{file.name}</strong>
            <span>{humanFileSize(file.size)} · {status ?? "준비 완료"}</span>
          </div>
          <button
            className="icon-button"
            type="button"
            onClick={() => onChange(null)}
            aria-label={`${slot.title} 선택 해제`}
          >
            <X size={16} />
          </button>
        </div>
      ) : (
        <label
          className={`drop-zone ${dragging ? "is-dragging" : ""}`}
          htmlFor={inputId}
          onDragEnter={(event) => {
            event.preventDefault();
            setDragging(true);
          }}
          onDragOver={(event) => event.preventDefault()}
          onDragLeave={() => setDragging(false)}
          onDrop={(event) => {
            event.preventDefault();
            setDragging(false);
            onChange(event.dataTransfer.files[0] ?? null);
          }}
        >
          <UploadCloud size={23} aria-hidden="true" />
          <strong>파일을 놓거나 선택하세요</strong>
          <span>{slot.help}</span>
          <input
            id={inputId}
            type="file"
            accept={slot.accept}
            onChange={(event) => onChange(event.target.files?.[0] ?? null)}
          />
        </label>
      )}
    </article>
  );
}

export function AttendanceApp() {
  const [files, setFiles] = useState<FilesState>({
    work: null,
    caps: null,
    attendanceTarget: null,
    capsTarget: null,
  });
  const [config, setConfig] = useState<AttendanceConfig>(DEFAULT_CONFIG);
  const [advancedOpen, setAdvancedOpen] = useState(false);
  const [processing, setProcessing] = useState(false);
  const [processingLabel, setProcessingLabel] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [result, setResult] = useState<ProcessingResult | null>(null);
  const [preflight, setPreflight] = useState<AttendancePreflight | null>(null);
  const [preflightConfirmed, setPreflightConfirmed] = useState(false);
  const [issuesAcknowledged, setIssuesAcknowledged] = useState(false);
  const [installPrompt, setInstallPrompt] = useState<InstallPromptEvent | null>(null);
  const [appInstalled, setAppInstalled] = useState(
    () => typeof window !== "undefined" && window.matchMedia("(display-mode: standalone)").matches,
  );
  const [ocrSession, setOcrSession] = useState<OcrSession | null>(null);
  const [ocrProvider, setOcrProvider] = useState<OcrProvider>("local");
  const [cloudOcrConsent, setCloudOcrConsent] = useState(false);
  const [cloudOcrAvailability, setCloudOcrAvailability] =
    useState<CloudOcrAvailability>({ google: false, naver: false });
  const [cloudOcrAvailabilityChecked, setCloudOcrAvailabilityChecked] = useState(false);
  const ocrRequestId = useRef(0);
  const ocrPreviewUrl = useRef("");

  useEffect(() => {
    const captureInstallPrompt = (event: Event) => {
      event.preventDefault();
      setInstallPrompt(event as InstallPromptEvent);
    };
    const markInstalled = () => {
      setAppInstalled(true);
      setInstallPrompt(null);
    };
    window.addEventListener("beforeinstallprompt", captureInstallPrompt);
    window.addEventListener("appinstalled", markInstalled);
    return () => {
      window.removeEventListener("beforeinstallprompt", captureInstallPrompt);
      window.removeEventListener("appinstalled", markInstalled);
    };
  }, []);

  useEffect(
    () => () => {
      if (ocrPreviewUrl.current) URL.revokeObjectURL(ocrPreviewUrl.current);
    },
    [],
  );

  useEffect(() => {
    let active = true;
    void fetchCloudOcrAvailability()
      .then((availability) => {
        if (active) setCloudOcrAvailability(availability);
      })
      .catch(() => undefined)
      .finally(() => {
        if (active) setCloudOcrAvailabilityChecked(true);
      });
    return () => {
      active = false;
    };
  }, []);

  const readyCount = Object.values(files).filter(Boolean).length;
  const ocrReviewPending = Boolean(ocrSession?.sourceFile && !files.work);
  const attachedCount = readyCount + (ocrReviewPending ? 1 : 0);
  const capsDate = useMemo(() => {
    if (!files.caps) return null;
    try {
      return parseCapsDate(files.caps.name);
    } catch {
      return null;
    }
  }, [files.caps]);
  const workDate = capsDate ? previousDate(capsDate) : null;
  const displayedWorkDate = preflight?.workDate ?? workDate;
  const effectiveConfig = useMemo<AttendanceConfig>(
    () => ({
      ...config,
      workSheet: config.workSheet || (workDate ? formatSheetDate(workDate) : ""),
      targetSheet: config.targetSheet || (workDate ? formatSheetDate(workDate) : ""),
    }),
    [config, workDate],
  );
  const activeOcrProvider = ocrSession?.provider ?? ocrProvider;
  const cloudOcrActive = isCloudOcrProvider(activeOcrProvider);

  function clearOcrSession() {
    ocrRequestId.current += 1;
    if (ocrPreviewUrl.current) URL.revokeObjectURL(ocrPreviewUrl.current);
    ocrPreviewUrl.current = "";
    setOcrSession(null);
    setCloudOcrConsent(false);
  }

  function invalidatePreparedResult() {
    setResult(null);
    setPreflight(null);
    setPreflightConfirmed(false);
  }

  function startImageOcr(file: File) {
    const extension = file.name.split(".").at(-1)?.toLowerCase() ?? "";
    if (!["jpg", "jpeg", "png", "webp"].includes(extension)) {
      setError("OCR 사진은 JPG, PNG, WEBP 형식만 지원합니다.");
      return;
    }
    if (ocrProvider === "naver" && extension === "webp") {
      setError("NAVER CLOVA OCR은 JPG 또는 PNG 사진만 지원합니다.");
      return;
    }
    const maxImageSizeMb = ocrProvider === "google" ? 7 : 15;
    if (file.size > maxImageSizeMb * 1024 * 1024) {
      setError(
        `${OCR_PROVIDER_LABELS[ocrProvider]}은 ${maxImageSizeMb}MB 이하 사진만 처리할 수 있습니다: ${file.name}`,
      );
      return;
    }
    if (file.size === 0) {
      setError(`비어 있는 파일입니다: ${file.name}`);
      return;
    }

    const requestId = ocrRequestId.current + 1;
    ocrRequestId.current = requestId;
    if (ocrPreviewUrl.current) URL.revokeObjectURL(ocrPreviewUrl.current);
    const previewUrl = URL.createObjectURL(file);
    ocrPreviewUrl.current = previewUrl;
    setFiles((current) => ({ ...current, work: null }));
    invalidatePreparedResult();
    setError(null);
    setOcrSession({
      sourceFile: file,
      previewUrl,
      provider: ocrProvider,
      stage: isCloudOcrProvider(ocrProvider) ? "consent" : "recognizing",
      progress: 0,
      status: isCloudOcrProvider(ocrProvider)
        ? "외부 OCR 전송 동의 필요"
        : "한국어 OCR 준비 중",
      confidence: null,
      rawText: "",
      rows: [],
      workDate: workDate
        ? `${workDate.getFullYear()}-${String(workDate.getMonth() + 1).padStart(2, "0")}-${String(workDate.getDate()).padStart(2, "0")}`
        : "",
    });

    if (!isCloudOcrProvider(ocrProvider)) {
      void runImageOcr(file, ocrProvider, requestId);
    }
  }

  async function runImageOcr(file: File, provider: OcrProvider, requestId: number) {
    setOcrSession((current) =>
      current
        ? {
            ...current,
            stage: "recognizing",
            progress: provider === "local" ? 0 : 15,
            status:
              provider === "local"
                ? "한국어 OCR 준비 중"
                : `${OCR_PROVIDER_LABELS[provider]}에 연결하는 중`,
          }
        : current,
    );
    setError(null);
    try {
      const { createEmptyOcrRow, recognizeAttendanceImage } = await import("./lib/attendance/ocr");
      const recognized =
        provider === "local"
          ? await recognizeAttendanceImage(file, ({ progress, status }) => {
              if (ocrRequestId.current !== requestId) return;
              const statusLabel = status.includes("recognizing")
                ? "사진에서 글자를 읽는 중"
                : status.includes("language")
                  ? "한국어 인식 모델 준비 중"
                  : "OCR 엔진 준비 중";
              setOcrSession((current) =>
                current
                  ? {
                      ...current,
                      progress: Math.max(current.progress, Math.round(progress * 100)),
                      status: statusLabel,
                    }
                  : current,
              );
            })
          : await import("./lib/attendance/cloud-ocr").then(
              ({ recognizeAttendanceImageWithCloud }) =>
                recognizeAttendanceImageWithCloud(file, provider),
            );
      if (ocrRequestId.current !== requestId) return;
      setOcrSession((current) =>
        current
          ? {
              ...current,
              stage: "review",
              progress: 100,
              status: recognized.rows.length ? "OCR 결과 검토 필요" : "직접 입력 필요",
              confidence: recognized.confidence,
              rawText: recognized.text,
              rows: recognized.rows.length ? recognized.rows : [createEmptyOcrRow(0)],
              workDate: recognized.detectedDate || current.workDate,
            }
          : current,
      );
    } catch (caught) {
      if (ocrRequestId.current !== requestId) return;
      const { createEmptyOcrRow } = await import("./lib/attendance/ocr");
      setOcrSession((current) =>
        current
          ? {
              ...current,
              stage: "review",
              status: "OCR 실패 · 직접 입력 가능",
              rows: [createEmptyOcrRow(0)],
            }
          : current,
      );
      setError(
        caught instanceof Error
          ? `사진 자동 인식에 실패했습니다. 아래 표에 직접 입력할 수 있습니다: ${caught.message}`
          : "사진 자동 인식에 실패했습니다. 아래 표에 직접 입력해 주세요.",
      );
    }
  }

  function confirmAndStartCloudOcr() {
    if (!ocrSession || !isCloudOcrProvider(ocrSession.provider)) return;
    if (!cloudOcrConsent) {
      setError("수기 이미지의 외부 OCR 전송 동의를 확인해 주세요.");
      return;
    }
    const requestId = ocrRequestId.current + 1;
    ocrRequestId.current = requestId;
    void runImageOcr(ocrSession.sourceFile, ocrSession.provider, requestId);
  }

  function updateFile(key: FileKey, file: File | null) {
    if (key === "work" && file && isOcrImage(file)) {
      startImageOcr(file);
      return;
    }
    if (file) {
      const extension = file.name.split(".").at(-1)?.toLowerCase() ?? "";
      const allowed = key === "caps" ? ["xls", "xlsx"] : key === "work" ? ["xlsx", "json"] : ["xlsx"];
      if (!allowed.includes(extension)) {
        setError(`지원하지 않는 파일 형식입니다: ${file.name}`);
        return;
      }
      if (file.size > 25 * 1024 * 1024) {
        setError(`25MB를 초과한 파일은 처리할 수 없습니다: ${file.name}`);
        return;
      }
      if (file.size === 0) {
        setError(`비어 있는 파일입니다: ${file.name}`);
        return;
      }
      if (key === "work" && extension === "json") {
        setProcessing(true);
        setProcessingLabel("검수 JSON을 확인하는 중");
        void import("./lib/attendance/ocr")
          .then(({ createManualWorkbookFromIntermediateJson }) =>
            createManualWorkbookFromIntermediateJson(file),
          )
          .then(({ file: generated, workDate }) => {
            clearOcrSession();
            setFiles((current) => ({ ...current, work: generated }));
            setConfig((current) => ({ ...current, workSheet: formatSheetDate(workDate) }));
            invalidatePreparedResult();
            setError(null);
          })
          .catch((caught) =>
            setError(caught instanceof Error ? caught.message : "검수 JSON을 처리할 수 없습니다."),
          )
          .finally(() => {
            setProcessing(false);
            setProcessingLabel("");
          });
        return;
      }
    }
    if (key === "work") clearOcrSession();
    if (key === "caps" && file) {
      try {
        const inferred = previousDate(parseCapsDate(file.name));
        const inferredDate = `${inferred.getFullYear()}-${String(inferred.getMonth() + 1).padStart(2, "0")}-${String(inferred.getDate()).padStart(2, "0")}`;
        setOcrSession((current) =>
          current && !current.workDate ? { ...current, workDate: inferredDate } : current,
        );
      } catch {
        // 기존 준비상태 검증에서 CAPS 파일명 오류를 구체적으로 안내합니다.
      }
    }
    setFiles((current) => ({ ...current, [key]: file }));
    invalidatePreparedResult();
    setError(null);
  }

  function updateOcrRow(id: string, patch: Partial<OcrAttendanceRow>) {
    setOcrSession((current) =>
      current
        ? {
            ...current,
            status: "수정 내용 검토 필요",
            rows: current.rows.map((row) => (row.id === id ? { ...row, ...patch } : row)),
          }
        : current,
    );
    setFiles((current) => ({ ...current, work: null }));
    invalidatePreparedResult();
  }

  async function addOcrRow() {
    const { createEmptyOcrRow } = await import("./lib/attendance/ocr");
    setOcrSession((current) =>
      current
        ? {
            ...current,
            status: "추가 행 검토 필요",
            rows: [...current.rows, createEmptyOcrRow(current.rows.length)],
          }
        : current,
    );
    setFiles((current) => ({ ...current, work: null }));
    invalidatePreparedResult();
  }

  function removeOcrRow(id: string) {
    setOcrSession((current) =>
      current
        ? { ...current, status: "수정 내용 검토 필요", rows: current.rows.filter((row) => row.id !== id) }
        : current,
    );
    setFiles((current) => ({ ...current, work: null }));
    invalidatePreparedResult();
  }

  async function confirmOcrRows() {
    if (!ocrSession) return;
    const {
      createManualWorkbookFromOcr,
      createOcrRowsFromAttendanceTarget,
      validateOcrRows,
    } = await import(
      "./lib/attendance/ocr"
    );
    let confirmedRows = ocrSession.rows;
    let confirmedWorkDate = ocrSession.workDate;
    let restoredFromExistingTarget = false;
    const untouchedRecognition = [
      "OCR 결과 검토 필요",
      "직접 입력 필요",
      "OCR 실패 · 직접 입력 가능",
    ].includes(ocrSession.status);
    if (untouchedRecognition && files.attendanceTarget && effectiveConfig.targetSheet) {
      try {
        const restored = await createOcrRowsFromAttendanceTarget(
          files.attendanceTarget,
          effectiveConfig.targetSheet,
        );
        if (restored.rows.length) {
          confirmedRows = restored.rows;
          confirmedWorkDate = restored.detectedDate || confirmedWorkDate;
          restoredFromExistingTarget = true;
        }
      } catch {
        // 같은 날짜 시트가 없거나 손상된 경우에는 원래 OCR 검토행을 그대로 사용한다.
      }
    }
    const activeNamedRows = confirmedRows.filter(
      (row) => !row.cancelled && row.name.trim(),
    );
    if (!activeNamedRows.length) {
      setError(
        "사진 OCR에서 작업자 이름을 찾지 못했습니다. 이름 행을 직접 추가하거나 Google/NAVER OCR을 선택해 다시 분석해 주세요.",
      );
      return;
    }
    const rowError = validateOcrRows(confirmedRows);
    if (rowError) {
      setError(rowError);
      return;
    }
    const matched = confirmedWorkDate.match(/^(20\d{2})-(\d{2})-(\d{2})$/);
    if (!matched) {
      setError("OCR 검토 영역에서 근무일을 선택해 주세요.");
      return;
    }
    const date = new Date(Number(matched[1]), Number(matched[2]) - 1, Number(matched[3]));
    if (
      date.getFullYear() !== Number(matched[1]) ||
      date.getMonth() !== Number(matched[2]) - 1 ||
      date.getDate() !== Number(matched[3])
    ) {
      setError("올바른 근무일을 선택해 주세요.");
      return;
    }
    const generated = createManualWorkbookFromOcr(confirmedRows, date);
    setFiles((current) => ({ ...current, work: generated }));
    setConfig((current) => ({ ...current, workSheet: formatSheetDate(date) }));
    setOcrSession((current) =>
      current
        ? {
            ...current,
            rows: confirmedRows,
            workDate: confirmedWorkDate,
            status: restoredFromExistingTarget
              ? `기존 ${effectiveConfig.targetSheet} 기준값 ${confirmedRows.length}명 복원 · 검토 완료`
              : "OCR 검토 완료",
          }
        : current,
    );
    invalidatePreparedResult();
    setError(null);
  }

  function updateConfig(updater: (current: AttendanceConfig) => AttendanceConfig) {
    setConfig(updater);
    setResult(null);
    setPreflight(null);
    setPreflightConfirmed(false);
    setError(null);
  }

  function validateReadyState(): string | null {
    if (ocrReviewPending) {
      return "수기 이미지의 OCR 결과를 확인한 뒤 '검토 완료 · 수기 파일로 적용'을 눌러 주세요.";
    }
    if (!files.work || !files.caps || !files.attendanceTarget || !files.capsTarget) {
      return "필수 파일 4개를 모두 선택해 주세요.";
    }
    if (!capsDate) {
      return "CAPS 파일명에 8자리 날짜가 필요합니다. 예: 20260701.xls";
    }
    if (!effectiveConfig.workSheet || !effectiveConfig.targetSheet) {
      return "수기 시트와 대상 시트 이름을 확인해 주세요.";
    }
    return null;
  }

  async function inspectFiles() {
    const readyError = validateReadyState();
    if (
      readyError ||
      !files.work ||
      !files.caps ||
      !files.attendanceTarget ||
      !files.capsTarget
    ) {
      setError(readyError);
      return;
    }
    setProcessing(true);
    setProcessingLabel("파일 구조와 열 매핑을 확인하는 중");
    setError(null);
    try {
      const { inspectMonthlyAttendanceFiles } = await import("./lib/attendance/excel");
      const inspected = await inspectMonthlyAttendanceFiles(
        files.work,
        files.caps,
        files.attendanceTarget,
        files.capsTarget,
        effectiveConfig,
      );
      setPreflight(inspected);
      setPreflightConfirmed(false);
    } catch (caught) {
      setError(
        caught instanceof Error ? caught.message : "파일 사전검사 중 오류가 발생했습니다.",
      );
    } finally {
      setProcessing(false);
      setProcessingLabel("");
    }
  }

  function updateColumn(key: TargetColumnKey, value: string) {
    updateConfig((current) => ({
      ...current,
      targetColumns: {
        ...current.targetColumns,
        [key]: value.toUpperCase().replace(/[^A-Z]/g, "").slice(0, 3),
      },
    }));
  }

  async function processFiles() {
    const readyError = validateReadyState();
    if (
      readyError ||
      !files.work ||
      !files.caps ||
      !files.attendanceTarget ||
      !files.capsTarget ||
      !preflight ||
      !preflightConfirmed
    ) {
      setError(readyError ?? "사전검사 결과를 확인하고 확인란을 선택해 주세요.");
      return;
    }

    setProcessing(true);
    setResult(null);
    setError(null);
    try {
      setProcessingLabel("입력 파일 구조를 확인하는 중");
      await new Promise((resolve) => requestAnimationFrame(resolve));
      const { processMonthlyAttendanceFiles, validateColumns } = await import(
        "./lib/attendance/excel"
      );
      const columnError = validateColumns(effectiveConfig.targetColumns);
      if (columnError) throw new Error(columnError);
      setProcessingLabel("CAPS 기록을 이름별로 집계하는 중");
      const processed = await processMonthlyAttendanceFiles(
        files.work,
        files.caps,
        files.attendanceTarget,
        files.capsTarget,
        effectiveConfig,
      );
      setProcessingLabel("검증 리포트를 마무리하는 중");
      setResult(processed);
      setIssuesAcknowledged(false);
    } catch (caught) {
      setError(
        caught instanceof Error ? caught.message : "처리 중 알 수 없는 오류가 발생했습니다.",
      );
    } finally {
      setProcessing(false);
      setProcessingLabel("");
    }
  }

  function downloadArtifact(blob: Blob | undefined, fileName: string | undefined) {
    if (!blob || !fileName) return;
    const url = URL.createObjectURL(blob);
    const anchor = document.createElement("a");
    anchor.href = url;
    anchor.download = fileName;
    document.body.appendChild(anchor);
    anchor.click();
    anchor.remove();
    window.setTimeout(() => URL.revokeObjectURL(url), 60_000);
  }

  async function installDesktopApp() {
    if (!installPrompt) return;
    await installPrompt.prompt();
    const choice = await installPrompt.userChoice;
    if (choice.outcome === "accepted") setAppInstalled(true);
    setInstallPrompt(null);
  }

  function reset() {
    clearOcrSession();
    setOcrProvider("local");
    setFiles({ work: null, caps: null, attendanceTarget: null, capsTarget: null });
    setConfig(DEFAULT_CONFIG);
    setResult(null);
    setPreflight(null);
    setPreflightConfirmed(false);
    setIssuesAcknowledged(false);
    setError(null);
  }

  return (
    <main className="app-shell">
      <header className="topbar">
        <a className="brand" href="#top" aria-label="출퇴근 자동화 홈">
          <span className="brand-mark">LOA</span>
          <span>
            <strong>Logistics Office</strong>
            <small>근태 운영 자동화</small>
          </span>
        </a>
        <div className="topbar-actions">
          <span className="privacy-chip">
            <LockKeyhole size={14} /> 보안 v2 · {cloudOcrActive ? "Excel 로컬 · OCR 선택 전송" : "브라우저 내부 처리"}
          </span>
          {installPrompt && !appInstalled ? (
            <button className="ghost-button install-button" type="button" onClick={installDesktopApp}>
              <Download size={15} /> <span>바탕화면 앱 설치</span>
            </button>
          ) : null}
          <button className="ghost-button" type="button" onClick={reset}>
            <RefreshCw size={15} /> 처음부터
          </button>
        </div>
      </header>

      <section className="hero" id="top">
        <div className="hero-copy">
          <span className="section-kicker">
            <Sparkles size={14} /> DAILY ATTENDANCE WORKFLOW
          </span>
          <h1>
            출퇴근 기록,
            <br />
            <em>검증까지 한 번에.</em>
          </h1>
          <p>
            수기 현황과 CAPS 기록을 교차검증해 월별 출근부와 CAPS 누적 파일을
            동시에 이어서 완성합니다.
          </p>
        </div>
        <div className="hero-aside">
          <div className="date-card">
            <span>자동 계산된 근무일</span>
            <strong>{formatDate(displayedWorkDate)}</strong>
            <small>
              <CalendarDays size={14} /> 수기 시트 상단 날짜로 최종 확인
            </small>
          </div>
          <div className="flow-line" aria-label="진행 단계">
            {[
              ["1", "파일 선택"],
              ["2", "자동 처리"],
              ["3", "결과 검토"],
            ].map(([number, label], index) => (
              <div
                className={
                  index === 0 || (index === 1 && readyCount === 4) || (index === 2 && result)
                    ? "is-active"
                    : ""
                }
                key={number}
              >
                <span>{result && index < 2 ? <Check size={13} /> : number}</span>
                <small>{label}</small>
              </div>
            ))}
          </div>
        </div>
      </section>

      <section className="workspace-section" aria-labelledby="files-title">
        <div className="section-heading">
          <div>
            <span className="section-number">STEP 01</span>
            <h2 id="files-title">오늘 처리할 파일</h2>
          </div>
          <p>
            필수 파일 <strong>{attachedCount}/4</strong>
          </p>
        </div>

        <div className="file-grid">
          {FILE_SLOTS.map((slot) => (
            <FileSlot
              key={slot.key}
              slot={slot}
              file={slot.key === "work" ? ocrSession?.sourceFile ?? files.work : files[slot.key]}
              ready={slot.key === "work" ? Boolean(files.work) : Boolean(files[slot.key])}
              status={
                slot.key === "work" && ocrSession
                  ? ocrSession.stage === "recognizing"
                    ? `${ocrSession.status} ${ocrSession.progress}%`
                    : ocrSession.status
                  : undefined
              }
              onChange={(file) => updateFile(slot.key, file)}
            />
          ))}
        </div>

        <div className="ocr-provider-row">
          <div>
            <span>사진 OCR 방식</span>
            <strong>{OCR_PROVIDER_LABELS[ocrProvider]}</strong>
            <small>
              {ocrProvider === "local"
                ? "사진을 외부로 보내지 않고 이 기기에서 처리합니다."
                : ocrProvider === "google"
                  ? "7MB 이하 수기 사진만 동의 후 Google에 전송하며 Excel·CAPS 파일은 전송하지 않습니다."
                  : "15MB 이하 JPG·PNG 수기 사진만 동의 후 NAVER에 전송하며 Excel·CAPS 파일은 전송하지 않습니다."}
            </small>
          </div>
          <label>
            인식 엔진
            <select
              value={ocrProvider}
              disabled={Boolean(ocrSession)}
              onChange={(event) => {
                setOcrProvider(event.target.value as OcrProvider);
                setCloudOcrConsent(false);
                setError(null);
              }}
            >
              <option value="local">로컬 OCR · 외부 전송 없음</option>
              <option value="google" disabled={!cloudOcrAvailability.google}>
                Google Vision{cloudOcrAvailability.google ? " · 사용 가능" : " · API 키 필요"}
              </option>
              <option value="naver" disabled={!cloudOcrAvailability.naver}>
                NAVER CLOVA{cloudOcrAvailability.naver ? " · 사용 가능" : " · Secret 필요"}
              </option>
            </select>
          </label>
          <span className="ocr-provider-status">
            {cloudOcrAvailabilityChecked
              ? `Google ${cloudOcrAvailability.google ? "연결 가능" : "미설정"} · NAVER ${cloudOcrAvailability.naver ? "연결 가능" : "미설정"}`
              : "클라우드 OCR 설정 확인 중"}
          </span>
        </div>
      </section>

      {ocrSession ? (
        <section className="ocr-review-panel" aria-labelledby="ocr-review-title">
          <div className="ocr-review-heading">
            <span className="ocr-review-icon"><ScanLine size={20} /></span>
            <div>
              <span>수기 이미지 {OCR_PROVIDER_LABELS[activeOcrProvider]}</span>
              <h2 id="ocr-review-title">
                {ocrSession.stage === "consent"
                  ? "외부 OCR 전송을 확인해 주세요"
                  : ocrSession.stage === "recognizing"
                    ? "사진을 분석하고 있습니다"
                    : "인식 결과를 확인해 주세요"}
              </h2>
            </div>
            <span className={`ocr-security-badge ${cloudOcrActive ? "is-cloud" : ""}`}>
              {cloudOcrActive ? <UploadCloud size={13} /> : <ShieldCheck size={13} />}
              {cloudOcrActive ? "선택 이미지 외부 전송" : "외부 업로드 없음"}
            </span>
          </div>

          {ocrSession.stage === "consent" ? (
            <div className="ocr-consent-panel">
              <div className="ocr-preview compact">
                <img src={ocrSession.previewUrl} alt="외부 OCR 전송 전 수기출근부 미리보기" />
              </div>
              <div>
                <strong>{OCR_PROVIDER_LABELS[ocrSession.provider]}로 정확도 향상</strong>
                <p>
                  선택한 수기 출근부 사진 한 장이 OCR 분석을 위해 외부 업체로 전송됩니다.
                  Excel·CAPS 파일과 생성 결과는 전송하지 않으며 이 앱은 사진을 저장하지 않습니다.
                </p>
                <label className="ocr-consent-check">
                  <input
                    type="checkbox"
                    checked={cloudOcrConsent}
                    onChange={(event) => setCloudOcrConsent(event.target.checked)}
                  />
                  <span>개인정보가 포함된 수기 사진의 외부 OCR 전송에 동의합니다.</span>
                </label>
                <button
                  className="ocr-cloud-start"
                  type="button"
                  disabled={!cloudOcrConsent}
                  onClick={confirmAndStartCloudOcr}
                >
                  <UploadCloud size={16} /> 동의하고 OCR 분석 시작
                </button>
              </div>
            </div>
          ) : ocrSession.stage === "recognizing" ? (
            <div className="ocr-progress" role="status" aria-live="polite">
              <div className="ocr-preview compact">
                {/* object URL은 사용자가 선택한 로컬 사진만 가리킵니다. */}
                <img src={ocrSession.previewUrl} alt="선택한 수기출근부 미리보기" />
              </div>
              <div>
                <strong>{ocrSession.status}</strong>
                <span>
                  {ocrSession.provider === "local"
                    ? "첫 실행은 한국어 인식 모델을 준비하느라 조금 더 걸릴 수 있습니다."
                    : "암호화된 연결로 수기 사진만 전송하며 응답을 받은 뒤 검토 표로 변환합니다."}
                </span>
                <div className="progress-track" aria-hidden="true">
                  <span style={{ width: `${ocrSession.progress}%` }} />
                </div>
                <small>{ocrSession.progress}%</small>
              </div>
            </div>
          ) : (
            <>
              <div className="ocr-review-layout">
                <aside className="ocr-source-panel">
                  <div className="ocr-preview">
                    <img src={ocrSession.previewUrl} alt="OCR 원본 수기출근부" />
                  </div>
                  <div className="ocr-source-meta">
                    <FileImage size={16} />
                    <div>
                      <strong>{ocrSession.sourceFile.name}</strong>
                      <span>
                        {ocrSession.confidence === null
                          ? "인식률 확인 불가"
                          : `글자 인식 신뢰도 ${Math.round(ocrSession.confidence)}%`}
                      </span>
                    </div>
                  </div>
                  {ocrSession.rawText ? (
                    <details className="ocr-raw-text">
                      <summary>OCR 원문 보기</summary>
                      <pre>{ocrSession.rawText}</pre>
                    </details>
                  ) : null}
                </aside>

                <div className="ocr-editor">
                  <div className="ocr-editor-toolbar">
                    <label>
                      근무일
                      <input
                        type="date"
                        value={ocrSession.workDate}
                        onChange={(event) => {
                          const value = event.target.value;
                          setOcrSession((current) =>
                            current ? { ...current, workDate: value, status: "근무일 검토 필요" } : current,
                          );
                          setFiles((current) => ({ ...current, work: null }));
                          invalidatePreparedResult();
                        }}
                      />
                    </label>
                    <div>
                      <strong>{ocrSession.rows.length}명 인식</strong>
                      <span>틀린 값은 표에서 바로 수정하세요.</span>
                    </div>
                  </div>

                  <div className="ocr-table-wrap">
                    <table className="ocr-table">
                      <thead>
                        <tr>
                          <th>좌/우</th>
                          <th>구간</th>
                          <th>소속</th>
                          <th>구분</th>
                          <th>이름</th>
                          <th>출근</th>
                          <th>퇴근</th>
                          <th>비고</th>
                          <th>노랑</th>
                          <th>취소</th>
                          <th>검수</th>
                          <th><span className="sr-only">행 삭제</span></th>
                        </tr>
                      </thead>
                      <tbody>
                        {ocrSession.rows.map((row, index) => (
                          <tr key={row.id}>
                            <td>
                              <select
                                aria-label={`${index + 1}행 좌우 영역`}
                                value={row.side}
                                onChange={(event) =>
                                  updateOcrRow(row.id, {
                                    side: event.target.value as "left" | "right",
                                  })
                                }
                              >
                                <option value="left">왼쪽</option>
                                <option value="right">오른쪽</option>
                              </select>
                            </td>
                            {(["section", "company", "category", "name", "manualIn", "manualOut", "note"] as const).map((key) => (
                              <td key={key}>
                                <input
                                  aria-label={`${index + 1}행 ${key === "section" ? "구간" : key === "company" ? "소속" : key === "category" ? "구분" : key === "name" ? "이름" : key === "manualIn" ? "출근" : key === "manualOut" ? "퇴근" : "비고"}`}
                                  value={row[key]}
                                  placeholder={key === "manualIn" || key === "manualOut" ? "HH:MM" : ""}
                                  onChange={(event) => updateOcrRow(row.id, { [key]: event.target.value })}
                                />
                              </td>
                            ))}
                            <td className="ocr-check-cell">
                              <input
                                type="checkbox"
                                aria-label={`${index + 1}행 이름 노란색`}
                                checked={row.nameYellow}
                                onChange={(event) =>
                                  updateOcrRow(row.id, { nameYellow: event.target.checked })
                                }
                              />
                            </td>
                            <td className="ocr-check-cell">
                              <input
                                type="checkbox"
                                aria-label={`${index + 1}행 취소선·제외`}
                                checked={row.cancelled}
                                onChange={(event) =>
                                  updateOcrRow(row.id, { cancelled: event.target.checked })
                                }
                              />
                            </td>
                            <td className="ocr-check-cell">
                              <input
                                type="checkbox"
                                aria-label={`${index + 1}행 추가 검수 필요`}
                                checked={row.reviewRequired}
                                onChange={(event) =>
                                  updateOcrRow(row.id, { reviewRequired: event.target.checked })
                                }
                              />
                            </td>
                            <td>
                              <button
                                className="ocr-row-remove"
                                type="button"
                                onClick={() => removeOcrRow(row.id)}
                                aria-label={`${index + 1}행 삭제`}
                              >
                                <Trash2 size={15} />
                              </button>
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>

                  <div className="ocr-editor-actions">
                    <button className="ocr-add-row" type="button" onClick={() => void addOcrRow()}>
                      <Plus size={15} /> 행 추가
                    </button>
                    <button className="ocr-confirm-button" type="button" onClick={() => void confirmOcrRows()}>
                      <ClipboardCheck size={16} /> 검토 완료 · 수기 파일로 적용
                    </button>
                  </div>
                </div>
              </div>
              <p className="ocr-caution">
                <AlertTriangle size={14} /> 손글씨와 흐린 사진은 오인식될 수 있습니다. 이름·시간·근무일을 확인한 뒤 적용하세요.
              </p>
            </>
          )}
        </section>
      ) : null}

      <section className="control-grid">
        <article className="panel config-panel">
          <div className="panel-heading">
            <div className="panel-icon">
              <Settings2 size={18} />
            </div>
            <div>
              <span>처리 기준</span>
              <h2>날짜와 시트 설정</h2>
            </div>
            <span className="auto-badge">AUTO</span>
          </div>

          <div className="config-summary">
            <div>
              <span>근무일</span>
              <strong>{formatDate(displayedWorkDate)}</strong>
            </div>
            <div>
              <span>수기 시트</span>
              <strong>{effectiveConfig.workSheet || "—"}</strong>
            </div>
            <div>
              <span>대상 시트</span>
              <strong>{effectiveConfig.targetSheet || "—"}</strong>
            </div>
          </div>

          <button
            className={`advanced-toggle ${advancedOpen ? "is-open" : ""}`}
            type="button"
            onClick={() => setAdvancedOpen((current) => !current)}
            aria-expanded={advancedOpen}
          >
            <span>
              <Settings2 size={15} /> 양식이 다를 때만 세부 설정
            </span>
            <ChevronDown size={17} />
          </button>

          {advancedOpen ? (
            <div className="advanced-settings">
              <div className="field-grid">
                <label>
                  수기 시트명
                  <input
                    value={config.workSheet}
                    placeholder={workDate ? formatSheetDate(workDate) : "예: 0630"}
                    onChange={(event) =>
                      updateConfig((current) => ({
                        ...current,
                        workSheet: event.target.value.trim(),
                      }))
                    }
                  />
                </label>
                <label>
                  대상 시트명
                  <input
                    value={config.targetSheet}
                    placeholder={workDate ? formatSheetDate(workDate) : "예: 0721"}
                    onChange={(event) =>
                      updateConfig((current) => ({
                        ...current,
                        targetSheet: event.target.value.trim(),
                      }))
                    }
                  />
                </label>
                <label>
                  템플릿 시트명
                  <input
                    value={config.templateSheet}
                    placeholder="공란이면 첫 번째 시트"
                    onChange={(event) =>
                      updateConfig((current) => ({
                        ...current,
                        templateSheet: event.target.value.trim(),
                      }))
                    }
                  />
                </label>
                <label>
                  출근부 배치 기준 · 정책 고정
                  <input
                    value="출근부찐"
                    disabled
                  />
                </label>
                <label>
                  데이터 시작 행
                  <input
                    type="number"
                    min="1"
                    value={config.dataStartRow}
                    onChange={(event) =>
                      updateConfig((current) => ({
                        ...current,
                        dataStartRow: Math.max(1, Number(event.target.value) || 1),
                      }))
                    }
                  />
                </label>
                <label>
                  데이터 마지막 행
                  <input
                    type="number"
                    min="0"
                    value={config.dataEndRow}
                    placeholder="0 = 자동 감지"
                    onChange={(event) =>
                      updateConfig((current) => ({
                        ...current,
                        dataEndRow: Math.max(0, Number(event.target.value) || 0),
                      }))
                    }
                  />
                </label>
                <label>
                  시간 허용 오차
                  <select
                    value={config.timeToleranceMinutes}
                    onChange={(event) =>
                      updateConfig((current) => ({
                        ...current,
                        timeToleranceMinutes: Number(event.target.value),
                      }))
                    }
                  >
                    <option value="0">0분 · 정확히 비교</option>
                    <option value="5">±5분</option>
                    <option value="10">±10분</option>
                  </select>
                </label>
                <label>
                  Excel 호환 모드
                  <select
                    value={config.formulaMode}
                    onChange={(event) =>
                      updateConfig((current) => ({
                        ...current,
                        formulaMode: event.target.value as AttendanceConfig["formulaMode"],
                      }))
                    }
                  >
                    <option value="xlookup">XLOOKUP · 최신 Excel</option>
                    <option value="index-match">INDEX/MATCH · 구형 Excel</option>
                    <option value="values">값 확정 · 수식 없음</option>
                  </select>
                </label>
                <label>
                  CAPS 이름 접두어 · 정책 고정
                  <input
                    value="(유진)"
                    disabled
                  />
                </label>
                <label>
                  CAPS 이름 노랑 · 정책 고정
                  <input
                    value="김백용, 김건우"
                    disabled
                  />
                </label>
              </div>
              <div className="column-fields">
                <span>CAPS 보고서 열 위치 · 헤더명 우선 자동 탐지</span>
                <div>
                  {(Object.keys(COLUMN_LABELS) as TargetColumnKey[]).map((key) => (
                    <label key={key}>
                      {COLUMN_LABELS[key]}
                      <input
                        aria-label={`${COLUMN_LABELS[key]} 열 위치`}
                        value={config.targetColumns[key]}
                        onChange={(event) => updateColumn(key, event.target.value)}
                      />
                    </label>
                  ))}
                </div>
              </div>
            </div>
          ) : null}
        </article>

        <article className="panel run-panel">
          <div className="run-panel-top">
            <span className={`status-orb ${readyCount === 4 ? "is-ready" : ""}`}>
              {readyCount === 4 ? <Check size={17} /> : ocrReviewPending ? <ScanLine size={17} /> : attachedCount}
            </span>
            <div>
              <span>자동화 준비 상태</span>
              <h2>
                {readyCount === 4
                  ? "모든 파일이 준비됐어요"
                  : ocrReviewPending && attachedCount === 4
                    ? "수기 이미지 검토를 완료해 주세요"
                    : `${4 - attachedCount}개 파일이 더 필요해요`}
              </h2>
            </div>
          </div>

          <ul className="automation-list">
            <li><CheckCircle2 size={16} /> 병합셀 구간값 자동 전파</li>
            <li><CheckCircle2 size={16} /> 중복 CAPS 기록 최초·최종 집계</li>
            <li><CheckCircle2 size={16} /> 수기 명단만 출력 · CAPS 전용 인원은 검증</li>
          </ul>

          <button
            className="primary-button"
            type="button"
            disabled={
              readyCount !== 4 ||
              processing ||
              Boolean(preflight && !preflightConfirmed)
            }
            onClick={preflight ? processFiles : inspectFiles}
          >
            {processing ? (
              <>
                <span className="spinner" /> {processingLabel}
              </>
            ) : (
              <>
                {ocrReviewPending
                  ? "OCR 검토 완료 후 사전검사"
                  : preflight
                    ? "확인한 설정으로 보고서 생성"
                    : "파일 구조 사전검사"}{" "}
                <ArrowRight size={18} />
              </>
            )}
          </button>
          <p className="privacy-note">
            <ShieldCheck size={15} />
            {cloudOcrActive
              ? "수기 이미지만 선택한 OCR 업체로 전송하며 Excel·CAPS 파일은 업로드하지 않습니다."
              : "선택한 파일은 서버에 업로드되지 않습니다."}
          </p>
        </article>
      </section>

      {preflight ? (
        <section className="preflight-panel" aria-labelledby="preflight-title">
          <div className="preflight-heading">
            <span className="preflight-icon"><ClipboardCheck size={20} /></span>
            <div>
              <span>생성 전 확인</span>
              <h2 id="preflight-title">파일 구조와 예상 처리 결과</h2>
            </div>
            <span className="complete-badge"><Check size={14} /> 사전검사 완료</span>
          </div>
          <div className="preflight-grid">
            <article>
              <span>수기 현황</span>
              <strong>{preflight.work.rowCount}명 · {preflight.work.sheetName} 시트</strong>
              <small>머리글 {preflight.work.headerRow}행 · 이름 {preflight.work.columns.name ?? "미감지"}열</small>
            </article>
            <article>
              <span>CAPS 기록</span>
              <strong>{preflight.caps.uniquePeople}명 · {preflight.caps.rowCount}건</strong>
              <small>중복 출입 {preflight.caps.duplicateEventCount}건 집계</small>
            </article>
            {preflight.attendanceTarget ? (
              <article>
                <span>출근부 누적 파일</span>
                <strong>
                  {preflight.attendanceTarget.targetSheet} · {preflight.attendanceTarget.targetExists ? "기존 시트 갱신" : "새 시트 추가"}
                </strong>
                <small>
                  {preflight.attendanceTarget.outputAnchorExists
                    ? "출근부찐 바로 뒤 배치"
                    : "출근부찐 시트 미감지"}
                  {` · 최대 ${preflight.attendanceTarget.layoutCapacity}명`}
                </small>
              </article>
            ) : null}
            <article>
              <span>CAPS 누적 파일</span>
              <strong>{preflight.target.targetSheet} · {preflight.target.targetExists ? "기존 시트 갱신" : "새 시트 생성"}</strong>
              <small>
                최신 날짜 시트 앞에 배치
                {preflight.target.rowsToInsert
                  ? ` · 합계 앞 ${preflight.target.rowsToInsert}행 추가`
                  : preflight.target.protectedBoundaryRow
                    ? ` · ${preflight.target.protectedBoundaryRow}행 보호`
                    : " · 마지막 행 자동"}
              </small>
            </article>
            <article>
              <span>예상 결과</span>
              <strong>최종 {preflight.expectedOutputPeople}명</strong>
              <small>
                매칭 {preflight.expectedMatchedPeople}명 · CAPS 미등록 {preflight.expectedMissingCapsPeople}명
                {preflight.expectedCapsOnlyPeople
                  ? ` · CAPS 전용 ${preflight.expectedCapsOnlyPeople}명 검증만 기록`
                  : ""}
              </small>
            </article>
          </div>
          <div className="mapping-row">
            {Object.entries(preflight.target.configuredColumns).map(([key, column]) => (
              <span key={key}>{COLUMN_LABELS[key as TargetColumnKey]} <strong>{String(column)}</strong></span>
            ))}
          </div>
          {preflight.warnings.length ? (
            <ul className="preflight-warnings">
              {preflight.warnings.map((warning) => <li key={warning}><AlertTriangle size={14} /> {warning}</li>)}
            </ul>
          ) : null}
          <label className="confirm-check">
            <input
              type="checkbox"
              checked={preflightConfirmed}
              onChange={(event) => setPreflightConfirmed(event.target.checked)}
            />
            <span>근무일, 대상 인원, 감지된 시트와 열 위치를 확인했습니다.</span>
          </label>
        </section>
      ) : null}

      {error ? (
        <section className="error-banner" role="alert">
          <AlertTriangle size={19} />
          <div>
            <strong>처리할 수 없습니다</strong>
            <span>{error}</span>
          </div>
          <button type="button" onClick={() => setError(null)} aria-label="오류 닫기">
            <X size={17} />
          </button>
        </section>
      ) : null}

      <section className={`result-section ${result ? "has-result" : ""}`}>
        <div className="section-heading">
          <div>
            <span className="section-number">STEP 02</span>
            <h2>처리 결과와 검증</h2>
          </div>
          {result ? <span className="complete-badge"><Check size={14} /> 생성 완료</span> : null}
        </div>

        {result ? (
          <div className="result-layout">
            <div>
              <div className="metric-grid">
                <div className="metric-card">
                  <Users size={18} />
                  <span>처리 인원</span>
                  <strong>{result.summary.totalPeople}</strong>
                  <small>명</small>
                </div>
                <div className="metric-card success">
                  <CheckCircle2 size={18} />
                  <span>자동 검증 정상</span>
                  <strong>{result.summary.normalCount}</strong>
                  <small>명</small>
                </div>
                <div className="metric-card warning">
                  <AlertTriangle size={18} />
                  <span>사람 확인 필요</span>
                  <strong>{result.summary.issueCount}</strong>
                  <small>건</small>
                </div>
                <div className="metric-card">
                  <Clock3 size={18} />
                  <span>시간 상이</span>
                  <strong>{result.summary.mismatchCount}</strong>
                  <small>건</small>
                </div>
              </div>

              <div className="issue-panel">
                <div className="issue-panel-heading">
                  <div>
                    <span>검증 미리보기</span>
                    <h3>{result.issues.length ? "확인이 필요한 항목" : "모든 자동 검증 통과"}</h3>
                  </div>
                  <span>{result.issues.length}건</span>
                </div>
                {result.issues.length ? (
                  <ul>
                    {result.issues.slice(0, 6).map((issue, index) => (
                      <li key={`${issue.category}-${issue.name}-${index}`}>
                        <span>{issue.category}</span>
                        <strong>{issue.name}</strong>
                        <small>{issue.detail}</small>
                      </li>
                    ))}
                  </ul>
                ) : (
                  <div className="empty-issues">
                    <ShieldCheck size={25} /> 자동 검증 항목을 모두 통과했습니다.
                  </div>
                )}
              </div>
            </div>

            <aside className="download-card">
              <div className="output-icon"><FileCheck2 size={28} /></div>
              <span>최종 운영 산출물</span>
              <h3>누적 엑셀 2개와 검수 자료</h3>
              <ul>
                <li><Check size={14} /> {result.attendanceOutputFileName}</li>
                <li><Check size={14} /> {result.capsOutputFileName}</li>
                <li><Check size={14} /> {result.capsSheetName}</li>
                <li><Check size={14} /> {result.validationSheetName}</li>
                <li><Check size={14} /> {config.formulaMode === "values" ? "CAPS 시간값 확정 입력" : "열 때 수식 자동 재계산"}</li>
              </ul>
              {result.issues.length ? (
                <label className="download-confirm">
                  <input
                    type="checkbox"
                    checked={issuesAcknowledged}
                    onChange={(event) => setIssuesAcknowledged(event.target.checked)}
                  />
                  <span>확인 필요 {result.issues.length}건을 검토하겠습니다.</span>
                </label>
              ) : null}
              <div className="download-actions">
                <button
                  className="download-button"
                  type="button"
                  onClick={() => downloadArtifact(result.attendanceBlob, result.attendanceOutputFileName)}
                  disabled={result.issues.length > 0 && !issuesAcknowledged}
                >
                  <Download size={18} /> 출근부 누적본 받기
                </button>
                <button
                  className="download-button secondary"
                  type="button"
                  onClick={() => downloadArtifact(result.capsBlob, result.capsOutputFileName)}
                  disabled={result.issues.length > 0 && !issuesAcknowledged}
                >
                  <Download size={18} /> CAPS 누적본 받기
                </button>
                <button
                  className="artifact-button"
                  type="button"
                  onClick={() => downloadArtifact(result.intermediateJsonBlob, result.intermediateJsonFileName)}
                >
                  OCR 중간 JSON
                </button>
                <button
                  className="artifact-button"
                  type="button"
                  onClick={() => downloadArtifact(result.executionLogBlob, result.executionLogFileName)}
                >
                  개인정보 최소 실행로그
                </button>
              </div>
              <small>두 엑셀을 모두 받은 뒤 CAPS 누적본의 검증 시트를 먼저 확인해 주세요.</small>
            </aside>
          </div>
        ) : (
          <div className="empty-result">
            <div className="empty-result-visual">
              <FileCheck2 size={28} />
              <span><Sparkles size={13} /></span>
            </div>
            <div>
              <h3>완성본과 검증 결과가 여기에 표시됩니다</h3>
              <p>필수 파일 네 개를 선택하고 자동 생성을 시작해 주세요.</p>
            </div>
            <div className="empty-result-tags">
              <span>XLOOKUP</span><span>CAPS 집계</span><span>검증 리포트</span>
            </div>
          </div>
        )}
      </section>

      <footer>
        <span><Building2 size={15} /> Logistics Office Automation</span>
        <small>Phase 1 · Excel workflow draft</small>
      </footer>
    </main>
  );
}
