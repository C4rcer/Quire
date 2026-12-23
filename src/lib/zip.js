// A small ZIP reader over a Blob, enough for EPUB files: the central directory
// (ZIP64 too), stored and deflated entries. Deflate goes through the browser's
// own DecompressionStream("deflate-raw"), so no library is bundled. Only the
// entries that are asked for are read, never the whole file at once.

export class ZipError extends Error {
  constructor(code, detail = "") {
    super(code + (detail ? ": " + detail : ""));
    this.code = code; // notzip | damaged | encrypted | method | toolarge | missing
  }
}

const EOCD = 0x06054b50;
const EOCD64 = 0x06064b50;
const EOCD64_LOC = 0x07064b50;
const CEN = 0x02014b50;
const LOC = 0x04034b50;
// No single file of an EPUB needs more than this once unpacked; a "zip bomb" stops here.
export const MAX_ENTRY = 256 * 1024 * 1024;

const utf8 = new TextDecoder("utf-8", { fatal: true });
const latin = new TextDecoder("windows-1252");

function decodeName(bytes, isUtf8) {
  if (isUtf8) return new TextDecoder("utf-8").decode(bytes);
  try {
    return utf8.decode(bytes); // most tools write UTF-8 without setting the flag
  } catch {
    return latin.decode(bytes);
  }
}

async function view(blob, start, end) {
  return new DataView(await blob.slice(start, end).arrayBuffer());
}

export async function openZip(blob) {
  const size = blob.size;
  if (size < 22) throw new ZipError("notzip");
  const tailLen = Math.min(size, 22 + 65535 + 20);
  const tail = await view(blob, size - tailLen, size);
  let at = -1;
  for (let i = tailLen - 22; i >= 0; i--) {
    if (tail.getUint32(i, true) === EOCD) {
      at = i;
      break;
    }
  }
  if (at < 0) throw new ZipError("notzip");
  let count = tail.getUint16(at + 10, true);
  let cdSize = tail.getUint32(at + 12, true);
  let cdOffset = tail.getUint32(at + 16, true);
  if (count === 0xffff || cdSize === 0xffffffff || cdOffset === 0xffffffff) {
    const loc = at - 20;
    if (loc >= 0 && tail.getUint32(loc, true) === EOCD64_LOC) {
      const off = Number(tail.getBigUint64(loc + 8, true));
      const z = await view(blob, off, off + 56);
      if (z.byteLength >= 56 && z.getUint32(0, true) === EOCD64) {
        count = Number(z.getBigUint64(32, true));
        cdSize = Number(z.getBigUint64(40, true));
        cdOffset = Number(z.getBigUint64(48, true));
      }
    }
  }
  if (cdOffset + cdSize > size) throw new ZipError("damaged", "central directory");
  const cd = await view(blob, cdOffset, cdOffset + cdSize);
  const entries = new Map();
  let p = 0;
  for (let i = 0; i < count && p + 46 <= cd.byteLength; i++) {
    if (cd.getUint32(p, true) !== CEN) throw new ZipError("damaged", "entry " + i);
    const flags = cd.getUint16(p + 8, true);
    const method = cd.getUint16(p + 10, true);
    let csize = cd.getUint32(p + 20, true);
    let usize = cd.getUint32(p + 24, true);
    const nlen = cd.getUint16(p + 28, true);
    const xlen = cd.getUint16(p + 30, true);
    const clen = cd.getUint16(p + 32, true);
    let offset = cd.getUint32(p + 42, true);
    // Some old Windows tools write backslashes, which the format does not allow.
    const name = decodeName(new Uint8Array(cd.buffer, p + 46, nlen), (flags & 0x800) !== 0).replaceAll("\\", "/");
    if (csize === 0xffffffff || usize === 0xffffffff || offset === 0xffffffff) {
      let q = p + 46 + nlen;
      const end = q + xlen;
      while (q + 4 <= end) {
        const id = cd.getUint16(q, true);
        const len = cd.getUint16(q + 2, true);
        if (id === 1) {
          let r = q + 4;
          if (usize === 0xffffffff) { usize = Number(cd.getBigUint64(r, true)); r += 8; }
          if (csize === 0xffffffff) { csize = Number(cd.getBigUint64(r, true)); r += 8; }
          if (offset === 0xffffffff) { offset = Number(cd.getBigUint64(r, true)); }
        }
        q += 4 + len;
      }
    }
    if (!name.endsWith("/")) entries.set(name, { name, flags, method, csize, usize, offset });
    p += 46 + nlen + xlen + clen;
  }
  return new Zip(blob, entries);
}

export class Zip {
  constructor(blob, entries) {
    this.blob = blob;
    this.entries = entries;
    this.lower = new Map();
    for (const name of entries.keys()) {
      const key = name.toLowerCase();
      if (!this.lower.has(key)) this.lower.set(key, name);
    }
  }

  names() {
    return [...this.entries.keys()];
  }

  /** The entry for a path. Falls back to a case-insensitive match: some books spell a file name differently in their links. */
  find(path) {
    if (path == null) return null;
    const e = this.entries.get(path);
    if (e) return e;
    const n = this.lower.get(String(path).toLowerCase());
    return n ? this.entries.get(n) : null;
  }

  has(path) {
    return !!this.find(path);
  }

  size(path) {
    const e = this.find(path);
    return e ? e.usize : 0;
  }

  async bytes(path) {
    const e = this.find(path);
    if (!e) throw new ZipError("missing", path);
    return readEntry(this.blob, e);
  }
}

async function readEntry(blob, e) {
  if (e.flags & 1) throw new ZipError("encrypted", e.name);
  if (e.usize > MAX_ENTRY) throw new ZipError("toolarge", e.name);
  const h = await view(blob, e.offset, e.offset + 30);
  if (h.byteLength < 30 || h.getUint32(0, true) !== LOC) throw new ZipError("damaged", e.name);
  const start = e.offset + 30 + h.getUint16(26, true) + h.getUint16(28, true);
  const raw = blob.slice(start, start + e.csize);
  if (e.method === 0) return new Uint8Array(await raw.arrayBuffer());
  if (e.method !== 8) throw new ZipError("method", e.name + " uses method " + e.method);
  const reader = raw.stream().pipeThrough(new DecompressionStream("deflate-raw")).getReader();
  const limit = Math.min(MAX_ENTRY, Math.max(e.usize, 0) + 1024);
  const parts = [];
  let total = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      total += value.byteLength;
      if (total > limit) {
        reader.cancel().catch(() => {});
        throw new ZipError("toolarge", e.name);
      }
      parts.push(value);
    }
  } catch (err) {
    if (err instanceof ZipError) throw err;
    throw new ZipError("damaged", e.name);
  }
  if (parts.length === 1) return parts[0];
  const out = new Uint8Array(total);
  let o = 0;
  for (const part of parts) {
    out.set(part, o);
    o += part.byteLength;
  }
  return out;
}
