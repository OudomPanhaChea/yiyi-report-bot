import { inflateRawSync } from "node:zlib";

/** Test helper: reads a ZIP produced by src/export/zip.ts into name → text, checking each CRC. */
export function unzip(bytes: Uint8Array, crc: (data: Uint8Array) => number): Map<string, string> {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const files = new Map<string, string>();
  const decoder = new TextDecoder();
  let p = 0;
  while (view.getUint32(p, true) === 0x04034b50) {
    const method = view.getUint16(p + 8, true);
    const expectedCrc = view.getUint32(p + 14, true);
    const compressedSize = view.getUint32(p + 18, true);
    const size = view.getUint32(p + 22, true);
    const nameLength = view.getUint16(p + 26, true);
    const extraLength = view.getUint16(p + 28, true);
    const name = decoder.decode(bytes.subarray(p + 30, p + 30 + nameLength));
    const start = p + 30 + nameLength + extraLength;
    const body = bytes.subarray(start, start + compressedSize);
    const data = method === 8 ? new Uint8Array(inflateRawSync(body)) : body;
    if (data.length !== size) throw new Error(`${name}: size mismatch`);
    if (crc(data) !== expectedCrc) throw new Error(`${name}: CRC mismatch`);
    files.set(name, decoder.decode(data));
    p = start + compressedSize;
  }
  if (view.getUint32(p, true) !== 0x02014b50) throw new Error("central directory missing");
  return files;
}
