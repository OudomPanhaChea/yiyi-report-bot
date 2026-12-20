/**
 * A minimal ZIP writer (an .xlsx file is a ZIP of XML files).
 * Compression uses the built-in CompressionStream, available on both Cloudflare Workers and
 * Node.js, so no library is needed.
 */

export interface ZipEntry {
  name: string;
  data: Uint8Array;
}

/** Reference CRC-32 (used by tests to check the native one). */
const CRC_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    table[n] = c >>> 0;
  }
  return table;
})();

export function crc32(data: Uint8Array): number {
  let crc = 0xffffffff;
  for (let i = 0; i < data.length; i++) crc = CRC_TABLE[(crc ^ data[i]!) & 0xff]! ^ (crc >>> 8);
  return (crc ^ 0xffffffff) >>> 0;
}

/**
 * Compresses with the built-in gzip and splits the result: gzip = header + raw deflate data +
 * CRC-32 + size, which is exactly what a ZIP entry needs, with the checksum computed natively.
 */
export async function deflateWithCrc(data: Uint8Array): Promise<{ deflated: Uint8Array; crc: number }> {
  const stream = new Blob([data as Uint8Array<ArrayBuffer>]).stream().pipeThrough(new CompressionStream("gzip"));
  const gz = new Uint8Array(await new Response(stream).arrayBuffer());
  const view = new DataView(gz.buffer, gz.byteOffset, gz.byteLength);
  if (gz[0] !== 0x1f || gz[1] !== 0x8b || gz[2] !== 8) throw new Error("Unexpected gzip output");
  const flags = gz[3]!;
  let start = 10;
  if (flags & 0x04) start += 2 + view.getUint16(start, true); // FEXTRA
  if (flags & 0x08) while (gz[start++] !== 0); // FNAME
  if (flags & 0x10) while (gz[start++] !== 0); // FCOMMENT
  if (flags & 0x02) start += 2; // FHCRC
  const crc = view.getUint32(gz.length - 8, true);
  if (view.getUint32(gz.length - 4, true) !== (data.length >>> 0)) throw new Error("Unexpected gzip size");
  return { deflated: gz.subarray(start, gz.length - 8), crc };
}

/** MS-DOS date/time fields, from the clock parts of `local`. */
function dosDateTime(local: Date): { time: number; date: number } {
  return {
    time: (local.getUTCHours() << 11) | (local.getUTCMinutes() << 5) | (local.getUTCSeconds() >> 1),
    date: ((local.getUTCFullYear() - 1980) << 9) | ((local.getUTCMonth() + 1) << 5) | local.getUTCDate(),
  };
}

/**
 * Builds a ZIP archive. `localTime` is a Date whose UTC clock fields hold the local time to
 * stamp on the files (ZIP has no time zones).
 */
export async function zip(entries: readonly ZipEntry[], localTime: Date): Promise<Uint8Array> {
  const encoder = new TextEncoder();
  const { time, date } = dosDateTime(localTime);
  const chunks: Uint8Array[] = [];
  const central: Uint8Array[] = [];
  let offset = 0;

  for (const entry of entries) {
    const name = encoder.encode(entry.name);
    const { deflated, crc } = await deflateWithCrc(entry.data);
    const useDeflate = deflated.length < entry.data.length;
    const body = useDeflate ? deflated : entry.data;
    const method = useDeflate ? 8 : 0;

    const local = new DataView(new ArrayBuffer(30));
    local.setUint32(0, 0x04034b50, true);
    local.setUint16(4, 20, true); // version needed
    local.setUint16(6, 0x0800, true); // UTF-8 names
    local.setUint16(8, method, true);
    local.setUint16(10, time, true);
    local.setUint16(12, date, true);
    local.setUint32(14, crc, true);
    local.setUint32(18, body.length, true);
    local.setUint32(22, entry.data.length, true);
    local.setUint16(26, name.length, true);
    local.setUint16(28, 0, true);
    chunks.push(new Uint8Array(local.buffer), name, body);

    const header = new DataView(new ArrayBuffer(46));
    header.setUint32(0, 0x02014b50, true);
    header.setUint16(4, 20, true); // version made by
    header.setUint16(6, 20, true); // version needed
    header.setUint16(8, 0x0800, true);
    header.setUint16(10, method, true);
    header.setUint16(12, time, true);
    header.setUint16(14, date, true);
    header.setUint32(16, crc, true);
    header.setUint32(20, body.length, true);
    header.setUint32(24, entry.data.length, true);
    header.setUint16(28, name.length, true);
    // extra length, comment length, disk number, internal and external attributes: all 0
    header.setUint32(42, offset, true);
    central.push(new Uint8Array(header.buffer), name);

    offset += 30 + name.length + body.length;
  }

  const centralSize = central.reduce((sum, c) => sum + c.length, 0);
  const end = new DataView(new ArrayBuffer(22));
  end.setUint32(0, 0x06054b50, true);
  end.setUint16(8, entries.length, true);
  end.setUint16(10, entries.length, true);
  end.setUint32(12, centralSize, true);
  end.setUint32(16, offset, true);

  const parts = [...chunks, ...central, new Uint8Array(end.buffer)];
  const out = new Uint8Array(parts.reduce((sum, p) => sum + p.length, 0));
  let position = 0;
  for (const part of parts) {
    out.set(part, position);
    position += part.length;
  }
  return out;
}
