import {
  detectOcrWorkDate,
  createOcrRegionFiles,
  parseAttendanceOcrText,
  type AttendanceOcrResult,
} from "./ocr";
import type { CloudOcrProvider } from "./ocr-provider";

type CloudOcrPayload = {
  provider?: CloudOcrProvider;
  text?: string;
  confidence?: number | null;
  error?: string;
};

export async function recognizeAttendanceImageWithCloud(
  image: File,
  provider: CloudOcrProvider,
): Promise<AttendanceOcrResult> {
  const regionFiles = await createOcrRegionFiles(image);
  const textParts: string[] = [];
  const rows: AttendanceOcrResult["rows"] = [];
  const confidences: number[] = [];
  for (const regionFile of regionFiles) {
    const recognized = await recognizeCloudRegion(regionFile, provider);
    if (!recognized.text) continue;
    const regionId = regionFile.name.replace(/\.jpg$/i, "") || "full";
    const markedText = `##REGION:${regionId}##\n${recognized.text}`;
    textParts.push(markedText);
    if (recognized.confidence !== null) confidences.push(recognized.confidence);
    rows.push(
      ...parseAttendanceOcrText(markedText).map((row) => ({
        ...row,
        ocrConfidence:
          recognized.confidence === null ? null : recognized.confidence / 100,
        reviewRequired:
          recognized.confidence === null || recognized.confidence < 85,
      })),
    );
  }
  const text = textParts.join("\n");
  if (!text) throw new Error("외부 OCR에서 인식된 글자가 없습니다.");
  const confidence = confidences.length
    ? confidences.reduce((sum, value) => sum + value, 0) / confidences.length
    : null;
  return {
    text,
    confidence,
    rows,
    detectedDate: detectOcrWorkDate(text),
  };
}

async function recognizeCloudRegion(
  image: File,
  provider: CloudOcrProvider,
): Promise<{ text: string; confidence: number | null }> {
  const body = new FormData();
  body.append("provider", provider);
  body.append("image", image, image.name);
  const response = await fetch("/api/ocr", {
    method: "POST",
    headers: { "X-OCR-External-Consent": "confirmed" },
    body,
  });
  const payload = (await response.json().catch(() => null)) as CloudOcrPayload | null;
  if (response.status === 422) return { text: "", confidence: null };
  if (!response.ok) {
    throw new Error(payload?.error || "외부 OCR 요청을 처리할 수 없습니다.");
  }
  const text = payload?.text?.trim() ?? "";
  if (!text) return { text: "", confidence: null };
  return {
    text,
    confidence:
      typeof payload?.confidence === "number" && Number.isFinite(payload.confidence)
        ? payload.confidence
        : null,
  };
}
