import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { deflateSync } from "node:zlib";

const outputDirectory = join(process.cwd(), "public", "icons");

function crc32(buffer) {
  let crc = 0xffffffff;
  for (const byte of buffer) {
    crc ^= byte;
    for (let bit = 0; bit < 8; bit += 1) {
      crc = (crc >>> 1) ^ (crc & 1 ? 0xedb88320 : 0);
    }
  }
  return (crc ^ 0xffffffff) >>> 0;
}

function chunk(type, data) {
  const typeBuffer = Buffer.from(type, "ascii");
  const length = Buffer.alloc(4);
  length.writeUInt32BE(data.length);
  const checksum = Buffer.alloc(4);
  checksum.writeUInt32BE(crc32(Buffer.concat([typeBuffer, data])));
  return Buffer.concat([length, typeBuffer, data, checksum]);
}

function createIcon(size) {
  const pixels = Buffer.alloc(size * size * 4);
  const setPixel = (x, y, color) => {
    if (x < 0 || x >= size || y < 0 || y >= size) return;
    const offset = (Math.floor(y) * size + Math.floor(x)) * 4;
    pixels[offset] = color[0];
    pixels[offset + 1] = color[1];
    pixels[offset + 2] = color[2];
    pixels[offset + 3] = color[3] ?? 255;
  };
  const fillRoundedRect = (left, top, right, bottom, radius, color) => {
    for (let y = Math.floor(top); y < Math.ceil(bottom); y += 1) {
      for (let x = Math.floor(left); x < Math.ceil(right); x += 1) {
        const nearestX = Math.max(left + radius, Math.min(x, right - radius));
        const nearestY = Math.max(top + radius, Math.min(y, bottom - radius));
        if ((x - nearestX) ** 2 + (y - nearestY) ** 2 <= radius ** 2) {
          setPixel(x, y, color);
        }
      }
    }
  };
  const fillCircle = (centerX, centerY, radius, color) => {
    for (let y = centerY - radius; y <= centerY + radius; y += 1) {
      for (let x = centerX - radius; x <= centerX + radius; x += 1) {
        if ((x - centerX) ** 2 + (y - centerY) ** 2 <= radius ** 2) {
          setPixel(x, y, color);
        }
      }
    }
  };
  const drawLine = (x1, y1, x2, y2, width, color) => {
    const steps = Math.max(Math.abs(x2 - x1), Math.abs(y2 - y1));
    for (let step = 0; step <= steps; step += 1) {
      const ratio = steps ? step / steps : 0;
      fillCircle(x1 + (x2 - x1) * ratio, y1 + (y2 - y1) * ratio, width / 2, color);
    }
  };

  const navy = [23, 50, 77, 255];
  const mint = [39, 161, 139, 255];
  const white = [255, 255, 255, 255];
  fillRoundedRect(0, 0, size, size, size * 0.18, navy);
  fillRoundedRect(size * 0.22, size * 0.18, size * 0.78, size * 0.82, size * 0.08, white);
  for (const y of [0.34, 0.5, 0.66]) {
    fillCircle(size * 0.34, size * y, size * 0.035, mint);
    fillRoundedRect(
      size * 0.43,
      size * (y - 0.025),
      size * 0.67,
      size * (y + 0.025),
      size * 0.02,
      navy,
    );
  }
  drawLine(size * 0.59, size * 0.75, size * 0.67, size * 0.82, size * 0.035, mint);
  drawLine(size * 0.67, size * 0.82, size * 0.84, size * 0.61, size * 0.035, mint);

  const scanlines = Buffer.alloc((size * 4 + 1) * size);
  for (let row = 0; row < size; row += 1) {
    const destination = row * (size * 4 + 1);
    scanlines[destination] = 0;
    pixels.copy(scanlines, destination + 1, row * size * 4, (row + 1) * size * 4);
  }
  const header = Buffer.alloc(13);
  header.writeUInt32BE(size, 0);
  header.writeUInt32BE(size, 4);
  header[8] = 8;
  header[9] = 6;
  return Buffer.concat([
    Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
    chunk("IHDR", header),
    chunk("IDAT", deflateSync(scanlines, { level: 9 })),
    chunk("IEND", Buffer.alloc(0)),
  ]);
}

await mkdir(outputDirectory, { recursive: true });
await Promise.all([
  writeFile(join(outputDirectory, "icon-192.png"), createIcon(192)),
  writeFile(join(outputDirectory, "icon-512.png"), createIcon(512)),
  writeFile(join(outputDirectory, "apple-touch-icon.png"), createIcon(180)),
]);

console.log(`PWA icons created: ${outputDirectory}`);
