/**
 * Reads ZIP central-directory metadata without expanding file contents.
 * This check runs before SheetJS or JSZip parse an OOXML workbook so a small
 * compressed upload cannot expand into an unexpectedly large in-memory file.
 */

export interface SpreadsheetArchiveSafety {
  entryCount: number;
  totalCompressedBytes: number;
  totalUncompressedBytes: number;
}

export const MAX_OOXML_ENTRY_COUNT = 5_000;
export const MAX_OOXML_CENTRAL_DIRECTORY_BYTES = 10 * 1024 * 1024;
export const MAX_OOXML_SINGLE_ENTRY_BYTES = 64 * 1024 * 1024;
export const MAX_OOXML_TOTAL_UNCOMPRESSED_BYTES = 128 * 1024 * 1024;
export const MAX_OOXML_COMPRESSION_RATIO = 200;

const ZIP_LOCAL_FILE_SIGNATURE = 0x04034b50;
const ZIP_CENTRAL_DIRECTORY_SIGNATURE = 0x02014b50;
const ZIP_END_SIGNATURE = 0x06054b50;
const ZIP64_SENTINEL_16 = 0xffff;
const ZIP64_SENTINEL_32 = 0xffffffff;
const MAX_ZIP_COMMENT_BYTES = 0xffff;

function archiveError(fileName: string, reason: string): Error {
  return new Error(`안전하지 않은 엑셀 압축 구조입니다: ${fileName} (${reason})`);
}

function zipFile(data: ArrayBuffer): boolean {
  if (data.byteLength < 4) return false;
  return new DataView(data).getUint32(0, true) === ZIP_LOCAL_FILE_SIGNATURE;
}

function findEndOfCentralDirectory(view: DataView): number {
  const minimumOffset = Math.max(
    0,
    view.byteLength - (22 + MAX_ZIP_COMMENT_BYTES),
  );
  for (let offset = view.byteLength - 22; offset >= minimumOffset; offset -= 1) {
    if (view.getUint32(offset, true) === ZIP_END_SIGNATURE) return offset;
  }
  return -1;
}

function safeArchivePath(name: string): boolean {
  if (!name || name.includes("\0") || name.includes("\\")) return false;
  if (name.startsWith("/") || /^[A-Za-z]:/.test(name)) return false;
  const segments = name.split("/");
  return !segments.some((segment) => segment === "..");
}

function executableWorkbookPart(name: string): boolean {
  const normalized = name.toLowerCase();
  return (
    normalized.endsWith("/vbaproject.bin") ||
    normalized.includes("/activex/") ||
    normalized.includes("/embeddings/")
  );
}

export function inspectSpreadsheetArchive(
  data: ArrayBuffer,
  fileName: string,
): SpreadsheetArchiveSafety | null {
  if (!zipFile(data)) return null;
  const view = new DataView(data);
  const endOffset = findEndOfCentralDirectory(view);
  if (endOffset < 0) {
    throw archiveError(fileName, "ZIP 중앙 디렉터리를 찾을 수 없음");
  }

  const diskNumber = view.getUint16(endOffset + 4, true);
  const centralDirectoryDisk = view.getUint16(endOffset + 6, true);
  const diskEntries = view.getUint16(endOffset + 8, true);
  const totalEntries = view.getUint16(endOffset + 10, true);
  const centralDirectorySize = view.getUint32(endOffset + 12, true);
  const centralDirectoryOffset = view.getUint32(endOffset + 16, true);
  if (diskNumber !== 0 || centralDirectoryDisk !== 0 || diskEntries !== totalEntries) {
    throw archiveError(fileName, "분할 ZIP은 허용하지 않음");
  }
  if (
    totalEntries === ZIP64_SENTINEL_16 ||
    centralDirectorySize === ZIP64_SENTINEL_32 ||
    centralDirectoryOffset === ZIP64_SENTINEL_32
  ) {
    throw archiveError(fileName, "ZIP64 통합문서는 허용하지 않음");
  }
  if (totalEntries > MAX_OOXML_ENTRY_COUNT) {
    throw archiveError(
      fileName,
      `내부 파일 ${totalEntries}개가 허용 한도 ${MAX_OOXML_ENTRY_COUNT}개를 초과`,
    );
  }
  if (centralDirectorySize > MAX_OOXML_CENTRAL_DIRECTORY_BYTES) {
    throw archiveError(fileName, "중앙 디렉터리가 비정상적으로 큼");
  }
  if (
    centralDirectoryOffset + centralDirectorySize > data.byteLength ||
    centralDirectoryOffset < 0
  ) {
    throw archiveError(fileName, "중앙 디렉터리 범위가 파일 크기를 벗어남");
  }

  const decoder = new TextDecoder("utf-8", { fatal: false });
  let offset = centralDirectoryOffset;
  let entryCount = 0;
  let totalCompressedBytes = 0;
  let totalUncompressedBytes = 0;
  while (entryCount < totalEntries) {
    if (
      offset + 46 > data.byteLength ||
      view.getUint32(offset, true) !== ZIP_CENTRAL_DIRECTORY_SIGNATURE
    ) {
      throw archiveError(fileName, "손상된 중앙 디렉터리 항목");
    }
    const flags = view.getUint16(offset + 8, true);
    const compressedBytes = view.getUint32(offset + 20, true);
    const uncompressedBytes = view.getUint32(offset + 24, true);
    const fileNameLength = view.getUint16(offset + 28, true);
    const extraLength = view.getUint16(offset + 30, true);
    const commentLength = view.getUint16(offset + 32, true);
    const entryLength = 46 + fileNameLength + extraLength + commentLength;
    if (offset + entryLength > data.byteLength) {
      throw archiveError(fileName, "내부 파일 이름 범위가 파일 크기를 벗어남");
    }
    if (
      compressedBytes === ZIP64_SENTINEL_32 ||
      uncompressedBytes === ZIP64_SENTINEL_32
    ) {
      throw archiveError(fileName, "ZIP64 내부 항목은 허용하지 않음");
    }
    if ((flags & 0x0001) !== 0) {
      throw archiveError(fileName, "암호화된 내부 항목은 허용하지 않음");
    }

    const entryName = decoder.decode(
      new Uint8Array(data, offset + 46, fileNameLength),
    );
    if (!safeArchivePath(entryName)) {
      throw archiveError(fileName, `안전하지 않은 내부 경로: ${entryName}`);
    }
    if (executableWorkbookPart(entryName)) {
      throw archiveError(
        fileName,
        `매크로·ActiveX·삽입 개체는 허용하지 않음: ${entryName}`,
      );
    }
    if (uncompressedBytes > MAX_OOXML_SINGLE_ENTRY_BYTES) {
      throw archiveError(fileName, `내부 파일이 64MB를 초과: ${entryName}`);
    }
    if (
      uncompressedBytes >= 1024 * 1024 &&
      uncompressedBytes / Math.max(1, compressedBytes) >
        MAX_OOXML_COMPRESSION_RATIO
    ) {
      throw archiveError(fileName, `비정상 압축률 감지: ${entryName}`);
    }

    totalCompressedBytes += compressedBytes;
    totalUncompressedBytes += uncompressedBytes;
    if (totalUncompressedBytes > MAX_OOXML_TOTAL_UNCOMPRESSED_BYTES) {
      throw archiveError(fileName, "압축 해제 예상 크기가 128MB를 초과");
    }
    entryCount += 1;
    offset += entryLength;
  }
  if (offset > centralDirectoryOffset + centralDirectorySize) {
    throw archiveError(fileName, "중앙 디렉터리 크기 정보가 일치하지 않음");
  }
  return { entryCount, totalCompressedBytes, totalUncompressedBytes };
}

export function assertSpreadsheetArchiveSafe(
  data: ArrayBuffer,
  fileName: string,
): void {
  inspectSpreadsheetArchive(data, fileName);
}
