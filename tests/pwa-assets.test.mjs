import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";

const root = new URL("../", import.meta.url);

test("현장 설치용 PWA 매니페스트가 필수 아이콘과 독립 실행 모드를 제공한다", async () => {
  const manifest = JSON.parse(
    await readFile(new URL("public/manifest.webmanifest", root), "utf8"),
  );
  assert.equal(manifest.display, "standalone");
  assert.equal(manifest.start_url, "/#top");
  assert.ok(manifest.icons.some((icon) => icon.sizes === "192x192"));
  assert.ok(
    manifest.icons.some(
      (icon) => icon.sizes === "512x512" && icon.purpose.includes("maskable"),
    ),
  );
});

test("PWA 아이콘 파일은 선언한 PNG 크기와 일치한다", async () => {
  for (const [name, size] of [
    ["icon-192.png", 192],
    ["icon-512.png", 512],
    ["apple-touch-icon.png", 180],
  ]) {
    const file = await readFile(new URL(`public/icons/${name}`, root));
    assert.deepEqual([...file.subarray(0, 8)], [137, 80, 78, 71, 13, 10, 26, 10]);
    assert.equal(file.readUInt32BE(16), size);
    assert.equal(file.readUInt32BE(20), size);
  }
});

test("오프라인 캐시는 읽기 전용 앱 자산만 다룬다", async () => {
  const serviceWorker = await readFile(new URL("public/sw.js", root), "utf8");
  assert.match(serviceWorker, /request\.method !== "GET"/);
  assert.match(serviceWorker, /url\.pathname\.startsWith\("\/api\/"\)/);
  assert.doesNotMatch(serviceWorker, /FileReader|arrayBuffer\(\)|\.xlsx|\.xls/);
});

test("빌드된 서비스 워커는 실제 JS/CSS 자산과 고유 캐시 버전을 포함한다", async () => {
  const serviceWorker = await readFile(new URL("dist/client/sw.js", root), "utf8");
  assert.doesNotMatch(serviceWorker, /__BUILD_CACHE_VERSION__|__BUILD_ASSETS__/);
  assert.match(serviceWorker, /const CACHE_NAME = "loa-shell-[a-f0-9]{12}"/);
  assert.match(serviceWorker, /\/assets\/.+\.(?:js|css)/);
  assert.match(serviceWorker, /\/ocr\/worker\.min\.js/);
  assert.match(serviceWorker, /\/ocr\/lang\/kor\.traineddata/);
});

test("페이지 로드가 먼저 끝난 경우에도 서비스 워커를 즉시 등록한다", async () => {
  const registration = await readFile(new URL("app/PwaRegistration.tsx", root), "utf8");
  assert.match(registration, /document\.readyState === "complete"/);
  assert.match(registration, /navigator\.serviceWorker\s*\.register/);
  assert.match(registration, /updateViaCache: "none"/);
  assert.match(registration, /controllerchange/);
  assert.match(registration, /window\.location\.reload\(\)/);
});

test("새 서비스 워커는 즉시 활성화되고 열린 화면을 제어한다", async () => {
  const serviceWorker = await readFile(new URL("public/sw.js", root), "utf8");
  assert.match(serviceWorker, /then\(\(\) => self\.skipWaiting\(\)\)/);
  assert.match(serviceWorker, /then\(\(\) => self\.clients\.claim\(\)\)/);
  assert.match(serviceWorker, /event\.data\?\.type === "SKIP_WAITING"/);
});
