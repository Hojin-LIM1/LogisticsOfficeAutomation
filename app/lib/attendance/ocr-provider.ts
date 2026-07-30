export type OcrProvider = "local" | "google" | "naver";
export type CloudOcrProvider = Exclude<OcrProvider, "local">;

export interface CloudOcrAvailability {
  google: boolean;
  naver: boolean;
}

export const OCR_PROVIDER_LABELS: Record<OcrProvider, string> = {
  local: "로컬 OCR",
  google: "Google Vision",
  naver: "NAVER CLOVA OCR",
};

export function isCloudOcrProvider(provider: OcrProvider): provider is CloudOcrProvider {
  return provider !== "local";
}

export async function fetchCloudOcrAvailability(): Promise<CloudOcrAvailability> {
  const response = await fetch("/api/ocr/providers", {
    cache: "no-store",
    headers: { Accept: "application/json" },
  });
  if (!response.ok) return { google: false, naver: false };
  const payload = (await response.json()) as Partial<CloudOcrAvailability>;
  return { google: payload.google === true, naver: payload.naver === true };
}
