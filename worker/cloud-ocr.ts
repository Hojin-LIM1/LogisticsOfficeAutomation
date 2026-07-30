export type CloudOcrProvider = "google" | "naver";

export interface CloudOcrEnv {
  GOOGLE_VISION_API_KEY?: string;
  NAVER_OCR_INVOKE_URL?: string;
  NAVER_OCR_SECRET?: string;
}

type Fetcher = typeof fetch;

type GoogleWord = { confidence?: number };
type GoogleParagraph = { words?: GoogleWord[] };
type GoogleBlock = { paragraphs?: GoogleParagraph[] };
type GooglePage = { blocks?: GoogleBlock[] };
type GoogleVisionResponse = {
  responses?: Array<{
    error?: { message?: string };
    fullTextAnnotation?: { text?: string; pages?: GooglePage[] };
    textAnnotations?: Array<{ description?: string }>;
  }>;
};

type NaverField = {
  inferText?: string;
  inferConfidence?: number;
  lineBreak?: boolean;
};
type NaverOcrResponse = {
  images?: Array<{
    inferResult?: string;
    message?: string;
    fields?: NaverField[];
  }>;
};

const MAX_IMAGE_BYTES = 15 * 1024 * 1024;
// Google inline JSON requests are limited to 10 MB and base64 adds roughly 37%.
const GOOGLE_MAX_IMAGE_BYTES = 7 * 1024 * 1024;
const OCR_TIMEOUT_MS = 30_000;
const ALLOWED_IMAGE_TYPES = new Set(["image/jpeg", "image/png", "image/webp"]);

class OcrRequestError extends Error {
  readonly status: number;

  constructor(message: string, status: number) {
    super(message);
    this.status = status;
  }
}

function jsonResponse(data: unknown, status = 200): Response {
  return Response.json(data, {
    status,
    headers: {
      "Cache-Control": "no-store, max-age=0",
      "Referrer-Policy": "no-referrer",
      "X-Content-Type-Options": "nosniff",
    },
  });
}

function providerAvailability(env: CloudOcrEnv) {
  return {
    google: Boolean(env.GOOGLE_VISION_API_KEY?.trim()),
    naver: Boolean(
      env.NAVER_OCR_INVOKE_URL?.trim() && env.NAVER_OCR_SECRET?.trim(),
    ),
  };
}

function assertSameOrigin(request: Request) {
  const origin = request.headers.get("Origin");
  if (origin && origin !== new URL(request.url).origin) {
    throw new OcrRequestError("허용되지 않은 OCR 요청 출처입니다.", 403);
  }
}

function imageFormat(file: File, provider: CloudOcrProvider): "jpg" | "png" | "webp" {
  const extension = file.name.split(".").at(-1)?.toLowerCase();
  const format =
    file.type === "image/jpeg" || extension === "jpg" || extension === "jpeg"
      ? "jpg"
      : file.type === "image/png" || extension === "png"
        ? "png"
        : file.type === "image/webp" || extension === "webp"
          ? "webp"
          : null;
  if (!format || (file.type && !ALLOWED_IMAGE_TYPES.has(file.type))) {
    throw new OcrRequestError("OCR 사진은 JPG, PNG, WEBP 형식만 지원합니다.", 400);
  }
  if (provider === "naver" && format === "webp") {
    throw new OcrRequestError(
      "NAVER OCR은 WEBP 사진을 지원하지 않습니다. JPG·PNG를 사용하거나 Google·로컬 OCR을 선택해 주세요.",
      400,
    );
  }
  return format;
}

async function assertImageSignature(
  file: File,
  format: "jpg" | "png" | "webp",
): Promise<void> {
  const bytes = new Uint8Array(await file.slice(0, 12).arrayBuffer());
  const matches =
    format === "jpg"
      ? bytes.length >= 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff
      : format === "png"
        ? bytes.length >= 8 &&
          [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a].every(
            (value, index) => bytes[index] === value,
          )
        : bytes.length >= 12 &&
          String.fromCharCode(...bytes.subarray(0, 4)) === "RIFF" &&
          String.fromCharCode(...bytes.subarray(8, 12)) === "WEBP";
  if (!matches) {
    throw new OcrRequestError(
      "사진의 실제 내용과 파일 형식이 일치하지 않습니다. 원본 JPG·PNG·WEBP 파일을 사용해 주세요.",
      400,
    );
  }
}

async function validateImage(
  file: FormDataEntryValue | null,
  provider: CloudOcrProvider,
): Promise<File> {
  if (!(file instanceof File)) {
    throw new OcrRequestError("OCR 사진이 요청에 포함되지 않았습니다.", 400);
  }
  if (!file.size) throw new OcrRequestError("비어 있는 사진은 처리할 수 없습니다.", 400);
  if (file.size > MAX_IMAGE_BYTES) {
    throw new OcrRequestError("15MB를 초과한 사진은 OCR 처리할 수 없습니다.", 413);
  }
  if (provider === "google" && file.size > GOOGLE_MAX_IMAGE_BYTES) {
    throw new OcrRequestError(
      "Google Vision은 인라인 전송 한도 때문에 7MB 이하 사진만 지원합니다. 사진 크기를 줄이거나 NAVER·로컬 OCR을 선택해 주세요.",
      413,
    );
  }
  const format = imageFormat(file, provider);
  await assertImageSignature(file, format);
  return file;
}

function average(values: number[]): number | null {
  const valid = values.filter((value) => Number.isFinite(value));
  if (!valid.length) return null;
  return valid.reduce((sum, value) => sum + value, 0) / valid.length;
}

function encodeBase64(buffer: ArrayBuffer): string {
  const bytes = new Uint8Array(buffer);
  let binary = "";
  for (let offset = 0; offset < bytes.length; offset += 32_768) {
    binary += String.fromCharCode(...bytes.subarray(offset, offset + 32_768));
  }
  return btoa(binary);
}

async function fetchWithTimeout(
  fetcher: Fetcher,
  input: string,
  init: RequestInit,
): Promise<Response> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), OCR_TIMEOUT_MS);
  try {
    return await fetcher(input, { ...init, signal: controller.signal });
  } catch (error) {
    if (error instanceof Error && error.name === "AbortError") {
      throw new OcrRequestError("외부 OCR 응답 시간이 초과되었습니다.", 504);
    }
    throw new OcrRequestError("외부 OCR 서비스에 연결할 수 없습니다.", 502);
  } finally {
    clearTimeout(timer);
  }
}

export async function recognizeWithGoogle(
  file: File,
  env: CloudOcrEnv,
  fetcher: Fetcher = fetch,
) {
  const apiKey = env.GOOGLE_VISION_API_KEY?.trim();
  if (!apiKey) throw new OcrRequestError("Google Vision API 키가 설정되지 않았습니다.", 503);

  const response = await fetchWithTimeout(
    fetcher,
    "https://vision.googleapis.com/v1/images:annotate",
    {
      method: "POST",
      headers: {
        "Content-Type": "application/json; charset=utf-8",
        "X-goog-api-key": apiKey,
      },
      body: JSON.stringify({
        requests: [
          {
            image: { content: encodeBase64(await file.arrayBuffer()) },
            features: [{ type: "DOCUMENT_TEXT_DETECTION" }],
            imageContext: { languageHints: ["ko"] },
          },
        ],
      }),
    },
  );
  const payload = (await response.json().catch(() => null)) as GoogleVisionResponse | null;
  const annotation = payload?.responses?.[0];
  if (!response.ok || annotation?.error) {
    throw new OcrRequestError(
      "Google Vision OCR 요청에 실패했습니다. API 사용 설정·키 제한·할당량을 확인해 주세요.",
      response.status === 429 ? 429 : 502,
    );
  }
  const text =
    annotation?.fullTextAnnotation?.text?.trim() ||
    annotation?.textAnnotations?.[0]?.description?.trim() ||
    "";
  if (!text) throw new OcrRequestError("Google Vision이 사진에서 글자를 찾지 못했습니다.", 422);
  const confidences =
    annotation?.fullTextAnnotation?.pages
      ?.flatMap((page) => page.blocks ?? [])
      .flatMap((block) => block.paragraphs ?? [])
      .flatMap((paragraph) => paragraph.words ?? [])
      .map((word) => Number(word.confidence)) ?? [];
  const confidence = average(confidences);
  return { provider: "google" as const, text, confidence: confidence === null ? null : confidence * 100 };
}

function naverText(fields: NaverField[]): string {
  const lines: string[] = [];
  let current: string[] = [];
  for (const field of fields) {
    const text = field.inferText?.trim();
    if (text) current.push(text);
    if (field.lineBreak && current.length) {
      lines.push(current.join(" "));
      current = [];
    }
  }
  if (current.length) lines.push(current.join(" "));
  return lines.join("\n").trim();
}

export async function recognizeWithNaver(
  file: File,
  env: CloudOcrEnv,
  fetcher: Fetcher = fetch,
) {
  const invokeUrl = env.NAVER_OCR_INVOKE_URL?.trim();
  const secret = env.NAVER_OCR_SECRET?.trim();
  if (!invokeUrl || !secret) {
    throw new OcrRequestError("NAVER CLOVA OCR Invoke URL 또는 Secret이 설정되지 않았습니다.", 503);
  }
  let parsedUrl: URL;
  try {
    parsedUrl = new URL(invokeUrl);
  } catch {
    throw new OcrRequestError("NAVER CLOVA OCR Invoke URL 설정이 올바르지 않습니다.", 503);
  }
  if (parsedUrl.protocol !== "https:") {
    throw new OcrRequestError("NAVER CLOVA OCR Invoke URL은 HTTPS 주소여야 합니다.", 503);
  }

  const format = imageFormat(file, "naver");
  const body = new FormData();
  body.append(
    "message",
    JSON.stringify({
      version: "V2",
      requestId: crypto.randomUUID(),
      timestamp: Date.now(),
      lang: "ko",
      images: [{ format, name: "attendance" }],
    }),
  );
  body.append("file", file, file.name);
  const response = await fetchWithTimeout(fetcher, parsedUrl.toString(), {
    method: "POST",
    headers: { "X-OCR-SECRET": secret },
    body,
  });
  const payload = (await response.json().catch(() => null)) as NaverOcrResponse | null;
  const image = payload?.images?.[0];
  if (!response.ok || (image?.inferResult && image.inferResult !== "SUCCESS")) {
    throw new OcrRequestError(
      "NAVER CLOVA OCR 요청에 실패했습니다. Invoke URL·Secret·사용량을 확인해 주세요.",
      response.status === 429 ? 429 : 502,
    );
  }
  const fields = image?.fields ?? [];
  const text = naverText(fields);
  if (!text) throw new OcrRequestError("NAVER CLOVA OCR이 사진에서 글자를 찾지 못했습니다.", 422);
  const confidence = average(fields.map((field) => Number(field.inferConfidence)));
  return { provider: "naver" as const, text, confidence: confidence === null ? null : confidence * 100 };
}

export async function handleCloudOcrRequest(
  request: Request,
  env: CloudOcrEnv,
  fetcher: Fetcher = fetch,
): Promise<Response> {
  try {
    assertSameOrigin(request);
    const url = new URL(request.url);
    if (url.pathname === "/api/ocr/providers") {
      if (request.method !== "GET") {
        return jsonResponse({ error: "지원하지 않는 요청 방식입니다." }, 405);
      }
      return jsonResponse(providerAvailability(env));
    }
    if (url.pathname !== "/api/ocr") {
      return jsonResponse({ error: "OCR 경로를 찾을 수 없습니다." }, 404);
    }
    if (request.method !== "POST") {
      return jsonResponse({ error: "지원하지 않는 요청 방식입니다." }, 405);
    }
    if (request.headers.get("X-OCR-External-Consent") !== "confirmed") {
      throw new OcrRequestError("외부 OCR 전송 동의가 확인되지 않았습니다.", 400);
    }
    const form = await request.formData();
    const provider = form.get("provider");
    if (provider !== "google" && provider !== "naver") {
      throw new OcrRequestError("지원하지 않는 OCR 제공자입니다.", 400);
    }
    const file = await validateImage(form.get("image"), provider);
    const result =
      provider === "google"
        ? await recognizeWithGoogle(file, env, fetcher)
        : await recognizeWithNaver(file, env, fetcher);
    return jsonResponse(result);
  } catch (error) {
    if (error instanceof OcrRequestError) {
      return jsonResponse({ error: error.message }, error.status);
    }
    return jsonResponse({ error: "외부 OCR 처리 중 알 수 없는 오류가 발생했습니다." }, 500);
  }
}
