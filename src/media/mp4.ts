// ISO BMFF (MP4/MOV) box walk: enough to name each track's codec, size, channels and the duration.
// The moov box may sit at the end of the file; top-level boxes are hopped by size, so only headers are read.

import type { BlobReader } from './reader.ts';

export interface Mp4Track {
  kind: 'video' | 'audio' | 'subtitle' | 'other';
  /** Sample entry fourcc: avc1, hvc1, hev1, av01, vp09, mp4a, ac-3, ec-3, Opus, fLaC, tx3g, wvtt… */
  codec: string;
  language: string;
  width?: number;
  height?: number;
  channels?: number;
}

export interface Mp4Info {
  duration: number;
  tracks: Mp4Track[];
}

const CONTAINERS = new Set(['moov', 'trak', 'mdia', 'minf', 'stbl', 'edts', 'udta']);

async function boxHeader(r: BlobReader, pos: number, end: number) {
  if (pos + 8 > end) return null;
  const h = await r.bytes(pos, 16);
  if (h.length < 8) return null;
  const dv = new DataView(h.buffer, h.byteOffset, h.length);
  let size = dv.getUint32(0);
  const type = String.fromCharCode(h[4]!, h[5]!, h[6]!, h[7]!);
  let headerSize = 8;
  if (size === 1) {
    if (h.length < 16) return null;
    size = dv.getUint32(8) * 2 ** 32 + dv.getUint32(12);
    headerSize = 16;
  } else if (size === 0) {
    size = end - pos;
  }
  if (size < headerSize) return null;
  return { type, start: pos, dataStart: pos + headerSize, end: Math.min(pos + size, end) };
}

export async function isMp4(r: BlobReader): Promise<boolean> {
  const h = await r.bytes(4, 4);
  const t = String.fromCharCode(...h);
  return t === 'ftyp' || t === 'moov' || t === 'mdat' || t === 'free' || t === 'wide';
}

export async function probeMp4(r: BlobReader): Promise<Mp4Info | null> {
  if (!(await isMp4(r))) return null;
  let moov: { dataStart: number; end: number } | null = null;
  for (let pos = 0; pos < r.size; ) {
    const b = await boxHeader(r, pos, r.size);
    if (!b) break;
    if (b.type === 'moov') {
      moov = b;
      break;
    }
    pos = b.end;
  }
  if (!moov || moov.end - moov.dataStart > 64 * 1024 * 1024) return null;
  const buf = (await r.bytes(moov.dataStart, moov.end - moov.dataStart)).slice();
  const info: Mp4Info = { duration: 0, tracks: [] };
  walk(buf, 0, buf.length, info, null);
  return info;
}

interface TrackDraft extends Mp4Track {
  handler?: string;
}

function walk(buf: Uint8Array, start: number, end: number, info: Mp4Info, track: TrackDraft | null) {
  const dv = new DataView(buf.buffer, buf.byteOffset, buf.length);
  for (let pos = start; pos + 8 <= end; ) {
    let size = dv.getUint32(pos);
    const type = String.fromCharCode(buf[pos + 4]!, buf[pos + 5]!, buf[pos + 6]!, buf[pos + 7]!);
    let header = 8;
    if (size === 1) {
      size = dv.getUint32(pos + 8) * 2 ** 32 + dv.getUint32(pos + 12);
      header = 16;
    } else if (size === 0) size = end - pos;
    if (size < header || pos + size > end) return;
    const data = pos + header;
    const boxEnd = pos + size;

    if (type === 'trak') {
      const t: TrackDraft = { kind: 'other', codec: '', language: 'und' };
      walk(buf, data, boxEnd, info, t);
      t.kind = t.handler === 'vide' ? 'video' : t.handler === 'soun' ? 'audio' : ['subt', 'text', 'sbtl', 'clcp'].includes(t.handler ?? '') ? 'subtitle' : 'other';
      delete t.handler;
      info.tracks.push(t);
    } else if (CONTAINERS.has(type)) {
      walk(buf, data, boxEnd, info, track);
    } else if (type === 'mvhd') {
      const v = buf[data]!;
      const timescale = v === 1 ? dv.getUint32(data + 20) : dv.getUint32(data + 12);
      const duration = v === 1 ? dv.getUint32(data + 24) * 2 ** 32 + dv.getUint32(data + 28) : dv.getUint32(data + 16);
      if (timescale) info.duration = duration / timescale;
    } else if (track && type === 'hdlr') {
      track.handler = String.fromCharCode(buf[data + 8]!, buf[data + 9]!, buf[data + 10]!, buf[data + 11]!);
    } else if (track && type === 'mdhd') {
      const v = buf[data]!;
      const langAt = data + (v === 1 ? 32 : 20);
      const packed = dv.getUint16(langAt);
      const lang = String.fromCharCode(((packed >> 10) & 31) + 96, ((packed >> 5) & 31) + 96, (packed & 31) + 96);
      if (/^[a-z]{3}$/.test(lang)) track.language = lang;
    } else if (track && type === 'stsd') {
      // Full box (4) + entry count (4), then the first sample entry.
      const entry = data + 8;
      if (entry + 8 > boxEnd) return;
      track.codec = String.fromCharCode(buf[entry + 4]!, buf[entry + 5]!, buf[entry + 6]!, buf[entry + 7]!);
      const body = entry + 8;
      if (track.handler === 'vide' && body + 28 <= boxEnd) {
        track.width = dv.getUint16(body + 24);
        track.height = dv.getUint16(body + 26);
      } else if (track.handler === 'soun' && body + 18 <= boxEnd) {
        track.channels = dv.getUint16(body + 16);
        // The sample entry often says 2 for 5.1 AAC; the AudioSpecificConfig in esds has the real layout.
        const qtVersion = dv.getUint16(body + 8);
        const children = body + 28 + (qtVersion === 1 ? 16 : qtVersion === 2 ? 36 : 0);
        const esds = findBox(buf, children, boxEnd, 'esds');
        const aac = esds ? aacConfig(buf, esds.data + 4, esds.end) : null;
        if (aac?.objectType === 0x6b || aac?.objectType === 0x69) track.codec = 'mp3';
        if (aac?.channels) track.channels = aac.channels;
      }
    }
    pos = boxEnd;
  }
}

function findBox(buf: Uint8Array, start: number, end: number, want: string) {
  const dv = new DataView(buf.buffer, buf.byteOffset, buf.length);
  for (let pos = start; pos + 8 <= end; ) {
    const size = dv.getUint32(pos);
    const type = String.fromCharCode(buf[pos + 4]!, buf[pos + 5]!, buf[pos + 6]!, buf[pos + 7]!);
    if (size < 8 || pos + size > end) return null;
    if (type === want) return { data: pos + 8, end: pos + size };
    pos += size;
  }
  return null;
}

/** Walks the ES descriptor to the DecoderConfig (object type) and AAC AudioSpecificConfig (channels). */
function aacConfig(buf: Uint8Array, start: number, end: number): { objectType: number; channels?: number } | null {
  let pos = start;
  const descriptor = () => {
    if (pos >= end) return null;
    const tag = buf[pos++]!;
    let len = 0;
    for (let i = 0; i < 4 && pos < end; i++) {
      const b = buf[pos++]!;
      len = (len << 7) | (b & 0x7f);
      if (!(b & 0x80)) break;
    }
    return { tag, len, at: pos };
  };
  const es = descriptor();
  if (!es || es.tag !== 0x03) return null;
  const flags = buf[pos + 2]!;
  pos += 3;
  if (flags & 0x80) pos += 2;
  if (flags & 0x40) pos += 1 + buf[pos]!;
  if (flags & 0x20) pos += 2;
  const dc = descriptor();
  if (!dc || dc.tag !== 0x04) return null;
  const objectType = buf[pos]!;
  pos += 13;
  const dsi = descriptor();
  if (!dsi || dsi.tag !== 0x05 || objectType !== 0x40 || pos + 2 > end) return { objectType };
  // 5 bits object type, 4 bits frequency index (+24 bits if escaped), 4 bits channel configuration.
  const bits = (buf[pos]! << 24) | (buf[pos + 1]! << 16) | ((buf[pos + 2] ?? 0) << 8) | (buf[pos + 3] ?? 0);
  const freqIndex = (bits >>> 23) & 0xf;
  const config = freqIndex === 15 ? -1 : (bits >>> 19) & 0xf;
  const channels = config === 7 ? 8 : config > 0 ? config : undefined;
  return { objectType, channels };
}
