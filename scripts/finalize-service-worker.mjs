import { createHash } from "node:crypto";
import { readdir, readFile, writeFile } from "node:fs/promises";
import { join, relative, sep } from "node:path";

const clientDirectory = join(process.cwd(), "dist", "client");
const assetsDirectory = join(clientDirectory, "assets");
const ocrDirectory = join(clientDirectory, "ocr");
const serviceWorkerPath = join(clientDirectory, "sw.js");

async function walk(directory) {
  const entries = await readdir(directory, { withFileTypes: true });
  const files = [];
  for (const entry of entries) {
    const path = join(directory, entry.name);
    if (entry.isDirectory()) files.push(...(await walk(path)));
    else files.push(path);
  }
  return files;
}

const assetUrls = [...(await walk(assetsDirectory)), ...(await walk(ocrDirectory))]
  .map((file) => `/${relative(clientDirectory, file).split(sep).join("/")}`)
  .sort();
const version = createHash("sha256")
  .update(JSON.stringify(assetUrls))
  .digest("hex")
  .slice(0, 12);
let serviceWorker = await readFile(serviceWorkerPath, "utf8");
serviceWorker = serviceWorker
  .replace("__BUILD_CACHE_VERSION__", version)
  .replace("/*__BUILD_ASSETS__*/", assetUrls.map((url) => JSON.stringify(url)).join(",\n  "));
await writeFile(serviceWorkerPath, serviceWorker, "utf8");
console.log(`Service worker precache finalized: ${assetUrls.length} assets (${version})`);
