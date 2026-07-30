import assert from "node:assert/strict";
import test from "node:test";
import path from "node:path";

import { startProductionServer } from "../scripts/start-production.mjs";

test("production server serves rendered HTML and its hashed assets", async (t) => {
  const { server, port } = await startProductionServer({
    host: "127.0.0.1",
    port: 0,
    outDir: path.resolve("dist"),
  });

  t.after(
    () =>
      new Promise((resolve, reject) => {
        server.close((error) => (error ? reject(error) : resolve()));
      }),
  );

  const origin = `http://127.0.0.1:${port}`;
  const pageResponse = await fetch(`${origin}/`);
  const html = await pageResponse.text();

  assert.equal(pageResponse.status, 200);
  assert.match(html, /출퇴근 기록 자동화/);

  const assetPaths = [
    ...html.matchAll(/(?:href|src)="(\/assets\/[^"]+)"/g),
  ].map((match) => match[1]);

  assert.ok(assetPaths.some((assetPath) => assetPath.endsWith(".css")));
  assert.ok(assetPaths.some((assetPath) => assetPath.endsWith(".js")));

  for (const assetPath of new Set(assetPaths)) {
    const assetResponse = await fetch(`${origin}${assetPath}`);
    assert.equal(assetResponse.status, 200, `${assetPath} should be served`);
  }

  for (const ocrAssetPath of [
    "/ocr/worker.min.js",
    "/ocr/lang/kor.traineddata",
    "/ocr/core/tesseract-core-simd-lstm.wasm.js",
  ]) {
    const ocrAssetResponse = await fetch(`${origin}${ocrAssetPath}`);
    assert.equal(ocrAssetResponse.status, 200, `${ocrAssetPath} should be served`);
    assert.ok((await ocrAssetResponse.arrayBuffer()).byteLength > 0);
  }
});
