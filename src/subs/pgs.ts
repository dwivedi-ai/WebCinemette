// Blu-ray picture subtitles (PGS / HDMV). Each display set is a list of bitmaps with a palette; this module
// parses display sets (from .sup files or Matroska blocks) and decodes their run-length bitmaps to RGBA.

const SEG = { PDS: 0x14, ODS: 0x15, PCS: 0x16, WDS: 0x17, END: 0x80 } as const;

export interface PgsItem {
  x: number;
  y: number;
  width: number;
  height: number;
  rle: Uint8Array;
  /** 256 × RGBA, already converted from the palette's YCbCr. */
  palette: Uint8ClampedArray;
  crop?: { x: number; y: number; width: number; height: number };
}

/** One screen state: shown from `time` until the next set. No items means the screen is cleared. */
export interface PgsSet {
  time: number;
  /** The frame the coordinates refer to (usually 1920×1080, even when the video was cropped). */
  frameWidth: number;
  frameHeight: number;
  items: PgsItem[];
}

interface ObjectData {
  width: number;
  height: number;
  chunks: Uint8Array[];
}

/**
 * Turns display sets, fed in time order, into screen states. Palettes and objects carry over between
 * sets inside an epoch, so sets must come in order for a given run of the stream.
 */
export class PgsDecoder {
  private palettes = new Map<number, Uint8ClampedArray>();
  private objects = new Map<number, ObjectData>();

  reset(): void {
    this.palettes.clear();
    this.objects.clear();
  }

  /** Segments of one display set (type, payload). */
  decode(time: number, segments: Iterable<{ type: number; data: Uint8Array }>): PgsSet | null {
    let pcs: Uint8Array | null = null;
    for (const { type, data } of segments) {
      if (type === SEG.PCS) {
        pcs = data;
        if (data.length >= 8 && data[7]! & 0x80) this.reset(); // epoch start
      } else if (type === SEG.PDS) {
        this.readPalette(data, pcs && pcs.length >= 4 ? pcs[2]! * 256 + pcs[3]! : 1080);
      } else if (type === SEG.ODS) {
        this.readObject(data);
      }
    }
    if (!pcs || pcs.length < 11) return null;
    const dv = new DataView(pcs.buffer, pcs.byteOffset, pcs.length);
    const frameWidth = dv.getUint16(0);
    const frameHeight = dv.getUint16(2);
    const paletteId = pcs[9]!;
    const count = pcs[10]!;
    const palette = this.palettes.get(paletteId);
    const items: PgsItem[] = [];
    let p = 11;
    for (let i = 0; i < count && p + 8 <= pcs.length; i++) {
      const objectId = dv.getUint16(p);
      const cropped = pcs[p + 3]! & 0x80;
      const x = dv.getUint16(p + 4);
      const y = dv.getUint16(p + 6);
      p += 8;
      let crop: PgsItem['crop'];
      if (cropped && p + 8 <= pcs.length) {
        crop = { x: dv.getUint16(p), y: dv.getUint16(p + 2), width: dv.getUint16(p + 4), height: dv.getUint16(p + 6) };
        p += 8;
      }
      const obj = this.objects.get(objectId);
      if (!obj || !palette || !obj.width || !obj.height) continue;
      items.push({ x, y, width: obj.width, height: obj.height, rle: concat(obj.chunks), palette, crop });
    }
    return { time, frameWidth, frameHeight, items };
  }

  private readPalette(data: Uint8Array, frameHeight: number) {
    const id = data[0]!;
    // Entries not listed stay fully transparent.
    const rgba = new Uint8ClampedArray(this.palettes.get(id) ?? new Uint8ClampedArray(256 * 4));
    const bt709 = frameHeight >= 720;
    for (let p = 2; p + 5 <= data.length; p += 5) {
      const index = data[p]!;
      const y = data[p + 1]! - 16;
      const cr = data[p + 2]! - 128;
      const cb = data[p + 3]! - 128;
      const a = data[p + 4]!;
      const r = bt709 ? 1.164 * y + 1.793 * cr : 1.164 * y + 1.596 * cr;
      const g = bt709 ? 1.164 * y - 0.213 * cb - 0.533 * cr : 1.164 * y - 0.392 * cb - 0.813 * cr;
      const b = bt709 ? 1.164 * y + 2.112 * cb : 1.164 * y + 2.017 * cb;
      rgba.set([r, g, b, a], index * 4);
    }
    this.palettes.set(id, rgba);
  }

  private readObject(data: Uint8Array) {
    if (data.length < 4) return;
    const id = data[0]! * 256 + data[1]!;
    const sequence = data[3]!;
    if (sequence & 0x80) {
      // First fragment: 3-byte data length, then width and height, then run-length data.
      if (data.length < 11) return;
      const width = data[7]! * 256 + data[8]!;
      const height = data[9]! * 256 + data[10]!;
      this.objects.set(id, { width, height, chunks: [data.subarray(11)] });
    } else {
      this.objects.get(id)?.chunks.push(data.subarray(4));
    }
  }
}

function concat(chunks: Uint8Array[]): Uint8Array {
  if (chunks.length === 1) return chunks[0]!;
  const out = new Uint8Array(chunks.reduce((n, c) => n + c.length, 0));
  let p = 0;
  for (const c of chunks) {
    out.set(c, p);
    p += c.length;
  }
  return out;
}

/** Segments inside a Matroska PGS block: type (1), length (2), payload. */
export function* blockSegments(block: Uint8Array): Generator<{ type: number; data: Uint8Array }> {
  for (let p = 0; p + 3 <= block.length; ) {
    const type = block[p]!;
    const len = (block[p + 1]! << 8) | block[p + 2]!;
    yield { type, data: block.subarray(p + 3, p + 3 + len) };
    p += 3 + len;
  }
}

/** A .sup file: each segment has a 13-byte "PG" header with a 90 kHz timestamp. */
export function parseSup(bytes: Uint8Array): PgsSet[] {
  const decoder = new PgsDecoder();
  const sets: PgsSet[] = [];
  let pending: { type: number; data: Uint8Array }[] = [];
  let pendingTime = 0;
  const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.length);
  for (let p = 0; p + 13 <= bytes.length; ) {
    if (bytes[p] !== 0x50 || bytes[p + 1] !== 0x47) break; // "PG"
    const pts = dv.getUint32(p + 2) / 90000;
    const type = bytes[p + 10]!;
    const len = dv.getUint16(p + 11);
    const data = bytes.subarray(p + 13, p + 13 + len);
    p += 13 + len;
    if (type === SEG.PCS) {
      pending = [];
      pendingTime = pts;
    }
    pending.push({ type, data });
    if (type === SEG.END) {
      const set = decoder.decode(pendingTime, pending);
      if (set) sets.push(set);
      pending = [];
    }
  }
  return sets;
}

/** Decodes one item's run-length bitmap to RGBA pixels. */
export function decodeItem(item: PgsItem): ImageData {
  const { width, height, rle, palette } = item;
  const px = new Uint8ClampedArray(width * height * 4);
  let x = 0;
  let y = 0;
  const put = (color: number, run: number) => {
    const n = Math.min(run, width - x);
    if (y >= height || n <= 0) return;
    const c = color * 4;
    if (palette[c + 3] !== 0) {
      let o = (y * width + x) * 4;
      for (let i = 0; i < n; i++, o += 4) {
        px[o] = palette[c]!;
        px[o + 1] = palette[c + 1]!;
        px[o + 2] = palette[c + 2]!;
        px[o + 3] = palette[c + 3]!;
      }
    }
    x += n;
  };
  for (let p = 0; p < rle.length && y < height; ) {
    const b = rle[p++]!;
    if (b !== 0) {
      put(b, 1);
      continue;
    }
    const f = rle[p++] ?? 0;
    if (f === 0) {
      x = 0; // end of line
      y++;
      continue;
    }
    const long = f & 0x40;
    const colored = f & 0x80;
    const run = long ? ((f & 0x3f) << 8) | (rle[p++] ?? 0) : f & 0x3f;
    put(colored ? (rle[p++] ?? 0) : 0, run);
  }
  return new ImageData(px, width, height);
}
