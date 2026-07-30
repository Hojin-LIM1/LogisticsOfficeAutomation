import assert from "node:assert/strict";
import { File } from "node:buffer";
import test from "node:test";

import { handleCloudOcrRequest } from "../worker/cloud-ocr.ts";

function ocrRequest(provider: "google" | "naver", consent = true): Request {
  const body = new FormData();
  body.append("provider", provider);
  body.append(
    "image",
    new File(
      [new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])],
      "attendance.png",
      { type: "image/png" },
    ) as unknown as Blob,
    "attendance.png",
  );
  return new Request("https://attendance.example/api/ocr", {
    method: "POST",
    headers: {
      Origin: "https://attendance.example",
      ...(consent ? { "X-OCR-External-Consent": "confirmed" } : {}),
    },
    body,
  });
}

test("외부에 노출하지 않고 설정된 OCR 제공자 상태만 반환한다", async () => {
  const response = await handleCloudOcrRequest(
    new Request("https://attendance.example/api/ocr/providers"),
    {
      GOOGLE_VISION_API_KEY: "google-secret",
      NAVER_OCR_INVOKE_URL: "https://naver.example/invoke",
      NAVER_OCR_SECRET: "naver-secret",
    },
  );
  assert.equal(response.status, 200);
  assert.deepEqual(await response.json(), { google: true, naver: true });
  assert.equal(response.headers.get("cache-control"), "no-store, max-age=0");
});

test("Google Vision은 서버 키 헤더와 문서 OCR 모드로 호출한다", async () => {
  let upstreamUrl = "";
  let upstreamInit: RequestInit | undefined;
  const fetcher = (async (input: string | URL | Request, init?: RequestInit) => {
    upstreamUrl = String(input);
    upstreamInit = init;
    return Response.json({
      responses: [
        {
          fullTextAnnotation: {
            text: "근무일자 2026-07-20\n김백용 09:00 18:00",
            pages: [{ blocks: [{ paragraphs: [{ words: [{ confidence: 0.94 }] }] }] }],
          },
        },
      ],
    });
  }) as typeof fetch;

  const response = await handleCloudOcrRequest(
    ocrRequest("google"),
    { GOOGLE_VISION_API_KEY: "google-secret" },
    fetcher,
  );
  assert.equal(response.status, 200);
  assert.equal(upstreamUrl, "https://vision.googleapis.com/v1/images:annotate");
  assert.equal(new Headers(upstreamInit?.headers).get("x-goog-api-key"), "google-secret");
  const requestBody = JSON.parse(String(upstreamInit?.body));
  assert.equal(requestBody.requests[0].features[0].type, "DOCUMENT_TEXT_DETECTION");
  assert.deepEqual(requestBody.requests[0].imageContext.languageHints, ["ko"]);
  assert.ok(requestBody.requests[0].image.content);
  assert.deepEqual(await response.json(), {
    provider: "google",
    text: "근무일자 2026-07-20\n김백용 09:00 18:00",
    confidence: 94,
  });
});

test("NAVER CLOVA OCR은 Invoke URL과 Secret으로 호출하고 줄을 복원한다", async () => {
  let upstreamInit: RequestInit | undefined;
  const fetcher = (async (_input: string | URL | Request, init?: RequestInit) => {
    upstreamInit = init;
    return Response.json({
      images: [
        {
          inferResult: "SUCCESS",
          fields: [
            { inferText: "근무일자", inferConfidence: 0.99 },
            { inferText: "2026-07-20", inferConfidence: 0.97, lineBreak: true },
            { inferText: "김백용", inferConfidence: 0.96 },
            { inferText: "09:00", inferConfidence: 0.95 },
            { inferText: "18:00", inferConfidence: 0.93, lineBreak: true },
          ],
        },
      ],
    });
  }) as typeof fetch;

  const response = await handleCloudOcrRequest(
    ocrRequest("naver"),
    {
      NAVER_OCR_INVOKE_URL: "https://naver.example/invoke",
      NAVER_OCR_SECRET: "naver-secret",
    },
    fetcher,
  );
  assert.equal(response.status, 200);
  assert.equal(new Headers(upstreamInit?.headers).get("x-ocr-secret"), "naver-secret");
  assert.ok(upstreamInit?.body instanceof FormData);
  const payload = (await response.json()) as { text: string; confidence: number };
  assert.equal(payload.text, "근무일자 2026-07-20\n김백용 09:00 18:00");
  assert.equal(Math.round(payload.confidence), 96);
});

test("외부 전송 동의와 동일 출처를 서버에서도 강제한다", async () => {
  const noConsent = await handleCloudOcrRequest(ocrRequest("google", false), {
    GOOGLE_VISION_API_KEY: "secret",
  });
  assert.equal(noConsent.status, 400);
  assert.match(JSON.stringify(await noConsent.json()), /동의/);

  const crossOrigin = await handleCloudOcrRequest(
    new Request("https://attendance.example/api/ocr/providers", {
      headers: { Origin: "https://attacker.example" },
    }),
    {},
  );
  assert.equal(crossOrigin.status, 403);
});

test("확장자만 이미지인 파일은 외부 OCR로 보내지 않는다", async () => {
  const body = new FormData();
  body.append("provider", "google");
  body.append(
    "image",
    new File(["not-an-image"], "fake.png", { type: "image/png" }) as unknown as Blob,
    "fake.png",
  );
  const response = await handleCloudOcrRequest(
    new Request("https://attendance.example/api/ocr", {
      method: "POST",
      headers: {
        Origin: "https://attendance.example",
        "X-OCR-External-Consent": "confirmed",
      },
      body,
    }),
    { GOOGLE_VISION_API_KEY: "secret" },
  );
  assert.equal(response.status, 400);
  assert.match(JSON.stringify(await response.json()), /파일 형식/);
});
