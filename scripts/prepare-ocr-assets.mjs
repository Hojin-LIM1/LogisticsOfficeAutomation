import { copyFile, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { dirname, join, resolve, sep } from "node:path";
import { promisify } from "node:util";
import { gunzip } from "node:zlib";

const projectRoot = process.cwd();
const publicDirectory = resolve(projectRoot, "public");
const ocrDirectory = resolve(publicDirectory, "ocr");

if (!ocrDirectory.startsWith(`${publicDirectory}${sep}`)) {
  throw new Error("OCR 자산 경로가 public 디렉터리를 벗어났습니다.");
}

const copies = [
  ["node_modules/tesseract.js/dist/worker.min.js", "worker.min.js"],
  [
    "node_modules/tesseract.js-core/tesseract-core-lstm.wasm.js",
    "core/tesseract-core-lstm.wasm.js",
  ],
  [
    "node_modules/tesseract.js-core/tesseract-core-simd-lstm.wasm.js",
    "core/tesseract-core-simd-lstm.wasm.js",
  ],
  [
    "node_modules/tesseract.js-core/tesseract-core-relaxedsimd-lstm.wasm.js",
    "core/tesseract-core-relaxedsimd-lstm.wasm.js",
  ],
];

for (const [source, destination] of copies) {
  const targetPath = join(ocrDirectory, destination);
  await mkdir(dirname(targetPath), { recursive: true });
  await copyFile(resolve(projectRoot, source), targetPath);
}

const compressedLanguagePath = resolve(
  projectRoot,
  "node_modules/@tesseract.js-data/kor/4.0.0_best_int/kor.traineddata.gz",
);
const languagePath = join(ocrDirectory, "lang", "kor.traineddata");
await mkdir(dirname(languagePath), { recursive: true });
await writeFile(languagePath, await promisify(gunzip)(await readFile(compressedLanguagePath)));
await rm(join(ocrDirectory, "lang", "kor.traineddata.gz"), { force: true });

console.log(`Prepared ${copies.length + 1} local OCR assets.`);
