import assert from "node:assert/strict";
import test from "node:test";

async function render() {
  const workerUrl = new URL("../dist/server/index.js", import.meta.url);
  workerUrl.searchParams.set("test", `${process.pid}-${Date.now()}`);
  const { default: worker } = await import(workerUrl.href);
  return worker.fetch(
    new Request("http://localhost/", { headers: { accept: "text/html" } }),
    {
      ASSETS: { fetch: async () => new Response("Not found", { status: 404 }) },
    },
    { waitUntil() {}, passThroughOnException() {} },
  );
}

test("출퇴근 자동화 운영 화면을 서버 렌더링한다", async () => {
  const response = await render();
  assert.equal(response.status, 200);
  assert.match(response.headers.get("content-type") ?? "", /^text\/html\b/i);

  const html = await response.text();
  assert.match(html, /<html lang="ko">/i);
  assert.match(html, /출퇴근 기록 자동화/);
  assert.match(html, /출퇴근 기록,/);
  assert.match(html, /파일 구조 사전검사/);
  assert.match(html, /엑셀 또는 사진 OCR/);
  assert.match(html, /로컬 OCR/);
  assert.match(html, /Google Vision/);
  assert.match(html, /NAVER CLOVA/);
  assert.match(html, /manifest\.webmanifest/);
  assert.match(html, /icon-192\.png/);
  assert.doesNotMatch(html, /codex-preview|react-loading-skeleton/i);
});
