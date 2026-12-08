// Matroska/WebM reading: tracks, duration, chapters, and on-demand access to subtitle blocks.
// Chrome plays the audio and video itself; this module exists for what Chrome won't expose:
// codec details (to explain an unplayable file up front) and embedded subtitle tracks.

import { bin, childrenOf, float, readElement, readVint, str, uint, children } from './ebml.ts';
import { inflate, type BlobReader } from './reader.ts';

const ID = {
  EBML: 0x1a45dfa3,
  Segment: 0x18538067,
  SeekHead: 0x114d9b74,
  Seek: 0x4dbb,
  SeekID: 0x53ab,
  SeekPosition: 0x53ac,
  Info: 0x1549a966,
  TimecodeScale: 0x2ad7b1,
  Duration: 0x4489,
  Title: 0x7ba9,
  Tracks: 0x1654ae6b,
  TrackEntry: 0xae,
  TrackNumber: 0xd7,
  TrackType: 0x83,
  FlagDefault: 0x88,
  FlagForced: 0x55aa,
  CodecID: 0x86,
  CodecPrivate: 0x63a2,
  Language: 0x22b59c,
  LanguageBCP47: 0x22b59d,
  Name: 0x536e,
  Video: 0xe0,
  PixelWidth: 0xb0,
  PixelHeight: 0xba,
  Audio: 0xe1,
  SamplingFrequency: 0xb5,
  Channels: 0x9f,
  ContentEncodings: 0x6d80,
  ContentEncoding: 0x6240,
  ContentCompression: 0x5034,
  ContentCompAlgo: 0x4254,
  ContentCompSettings: 0x4255,
  Cues: 0x1c53bb6b,
  CuePoint: 0xbb,
  CueTime: 0xb3,
  CueTrackPositions: 0xb7,
  CueTrack: 0xf7,
  CueClusterPosition: 0xf1,
  CueRelativePosition: 0xf0,
  CueDuration: 0xb2,
  Chapters: 0x1043a770,
  EditionEntry: 0x45b9,
  ChapterAtom: 0xb6,
  ChapterTimeStart: 0x91,
  ChapterFlagHidden: 0x98,
  ChapterDisplay: 0x80,
  ChapString: 0x85,
  Cluster: 0x1f43b675,
  Timecode: 0xe7,
  SimpleBlock: 0xa3,
  BlockGroup: 0xa0,
  Block: 0xa1,
  BlockDuration: 0x9b,
} as const;

export type TrackKind = 'video' | 'audio' | 'subtitle' | 'other';

export interface MkvTrack {
  number: number;
  kind: TrackKind;
  codecId: string;
  codecPrivate?: Uint8Array;
  language: string;
  name: string;
  isDefault: boolean;
  isForced: boolean;
  width?: number;
  height?: number;
  channels?: number;
  /** 0 = zlib, 3 = header stripping (Matroska ContentCompAlgo). */
  compression?: { algo: number; settings?: Uint8Array };
}

export interface MkvInfo {
  segmentStart: number;
  /** Nanoseconds per timestamp unit. */
  timecodeScale: number;
  duration: number;
  title?: string;
  tracks: MkvTrack[];
  chapters: { time: number; title: string }[];
  cuesPos?: number;
}

export interface CueRef {
  time: number;
  clusterPos: number;
  relPos?: number;
}

export interface MkvBlock {
  track: number;
  time: number;
  duration?: number;
  data: Uint8Array;
}

/** Elements we read whole into memory are capped so a corrupt size can't allocate gigabytes. */
const MAX_META = 32 * 1024 * 1024;

export async function isMatroska(r: BlobReader): Promise<boolean> {
  const head = await r.bytes(0, 4);
  return head.length === 4 && new DataView(head.buffer, head.byteOffset, 4).getUint32(0) === ID.EBML;
}

export async function probeMkv(r: BlobReader): Promise<MkvInfo | null> {
  if (!(await isMatroska(r))) return null;
  const ebml = await readElement(r, 0);
  if (!ebml) return null;
  const segment = await readElement(r, ebml.end);
  if (!segment || segment.id !== ID.Segment) return null;

  const info: MkvInfo = { segmentStart: segment.dataStart, timecodeScale: 1_000_000, duration: 0, tracks: [], chapters: [] };
  const positions = new Map<number, number>();

  // Top-level elements before the first cluster, plus whatever the SeekHead points at (Cues often sit at the end).
  for await (const el of children(r, segment.dataStart, segment.end)) {
    if (el.id === ID.Cluster) break;
    if (!positions.has(el.id)) positions.set(el.id, el.start);
    if (el.id === ID.SeekHead) {
      const buf = await r.bytes(el.dataStart, Math.min(el.size, MAX_META));
      for (const seek of childrenOf(buf)) {
        if (seek.id !== ID.Seek) continue;
        let target = 0;
        let pos = -1;
        for (const f of childrenOf(buf, seek.dataStart, seek.end)) {
          if (f.id === ID.SeekID) target = uint(buf, f);
          if (f.id === ID.SeekPosition) pos = uint(buf, f);
        }
        if (target && pos >= 0 && !positions.has(target)) positions.set(target, segment.dataStart + pos);
      }
    }
  }

  const load = async (id: number) => {
    const at = positions.get(id);
    if (at === undefined) return null;
    const el = await readElement(r, at);
    if (!el || el.id !== id || el.size < 0 || el.size > MAX_META) return null;
    return (await r.bytes(el.dataStart, el.size)).slice();
  };

  const infoBuf = await load(ID.Info);
  if (infoBuf) {
    let rawDuration = 0;
    for (const f of childrenOf(infoBuf)) {
      if (f.id === ID.TimecodeScale) info.timecodeScale = uint(infoBuf, f);
      if (f.id === ID.Duration) rawDuration = float(infoBuf, f);
      if (f.id === ID.Title) info.title = str(infoBuf, f);
    }
    info.duration = (rawDuration * info.timecodeScale) / 1e9;
  }

  const tracksBuf = await load(ID.Tracks);
  if (tracksBuf) {
    for (const entry of childrenOf(tracksBuf)) {
      if (entry.id === ID.TrackEntry) info.tracks.push(parseTrack(tracksBuf, entry.dataStart, entry.end));
    }
  }

  const chaptersBuf = await load(ID.Chapters);
  if (chaptersBuf) info.chapters = parseChapters(chaptersBuf);

  info.cuesPos = positions.get(ID.Cues);
  return info;
}

function parseTrack(buf: Uint8Array, start: number, end: number): MkvTrack {
  const t: MkvTrack = { number: 0, kind: 'other', codecId: '', language: 'eng', name: '', isDefault: true, isForced: false };
  let bcp47 = '';
  for (const f of childrenOf(buf, start, end)) {
    switch (f.id) {
      case ID.TrackNumber: t.number = uint(buf, f); break;
      case ID.TrackType: {
        const v = uint(buf, f);
        t.kind = v === 1 ? 'video' : v === 2 ? 'audio' : v === 17 ? 'subtitle' : 'other';
        break;
      }
      case ID.FlagDefault: t.isDefault = uint(buf, f) === 1; break;
      case ID.FlagForced: t.isForced = uint(buf, f) === 1; break;
      case ID.CodecID: t.codecId = str(buf, f); break;
      case ID.CodecPrivate: t.codecPrivate = bin(buf, f).slice(); break;
      case ID.Language: t.language = str(buf, f); break;
      case ID.LanguageBCP47: bcp47 = str(buf, f); break;
      case ID.Name: t.name = str(buf, f); break;
      case ID.Video:
        for (const v of childrenOf(buf, f.dataStart, f.end)) {
          if (v.id === ID.PixelWidth) t.width = uint(buf, v);
          if (v.id === ID.PixelHeight) t.height = uint(buf, v);
        }
        break;
      case ID.Audio:
        for (const a of childrenOf(buf, f.dataStart, f.end)) {
          if (a.id === ID.Channels) t.channels = uint(buf, a);
        }
        break;
      case ID.ContentEncodings:
        for (const enc of childrenOf(buf, f.dataStart, f.end)) {
          if (enc.id !== ID.ContentEncoding) continue;
          for (const c of childrenOf(buf, enc.dataStart, enc.end)) {
            if (c.id !== ID.ContentCompression) continue;
            t.compression = { algo: 0 };
            for (const s of childrenOf(buf, c.dataStart, c.end)) {
              if (s.id === ID.ContentCompAlgo) t.compression.algo = uint(buf, s);
              if (s.id === ID.ContentCompSettings) t.compression.settings = bin(buf, s).slice();
            }
          }
        }
        break;
    }
  }
  if (bcp47) t.language = bcp47;
  return t;
}

function parseChapters(buf: Uint8Array): { time: number; title: string }[] {
  const out: { time: number; title: string }[] = [];
  for (const edition of childrenOf(buf)) {
    if (edition.id !== ID.EditionEntry) continue;
    for (const atom of childrenOf(buf, edition.dataStart, edition.end)) {
      if (atom.id !== ID.ChapterAtom) continue;
      let time = -1;
      let title = '';
      let hidden = false;
      for (const f of childrenOf(buf, atom.dataStart, atom.end)) {
        if (f.id === ID.ChapterTimeStart) time = uint(buf, f) / 1e9;
        if (f.id === ID.ChapterFlagHidden) hidden = uint(buf, f) === 1;
        if (f.id === ID.ChapterDisplay && !title) {
          for (const d of childrenOf(buf, f.dataStart, f.end)) if (d.id === ID.ChapString) title = str(buf, d);
        }
      }
      if (time >= 0 && !hidden) out.push({ time, title });
    }
    if (out.length) break; // first edition only
  }
  return out.sort((a, b) => a.time - b.time);
}

/** Cue entries for the given tracks: where each of their blocks lives, without scanning the file. */
export async function readCues(r: BlobReader, info: MkvInfo, tracks: number[]): Promise<Map<number, CueRef[]>> {
  const out = new Map<number, CueRef[]>(tracks.map((t) => [t, []]));
  if (info.cuesPos === undefined) return out;
  const el = await readElement(r, info.cuesPos);
  if (!el || el.id !== ID.Cues || el.size < 0 || el.size > 64 * 1024 * 1024) return out;
  const buf = (await r.bytes(el.dataStart, el.size)).slice();
  const toSec = info.timecodeScale / 1e9;
  for (const point of childrenOf(buf)) {
    if (point.id !== ID.CuePoint) continue;
    let time = 0;
    for (const f of childrenOf(buf, point.dataStart, point.end)) {
      if (f.id === ID.CueTime) time = uint(buf, f) * toSec;
      if (f.id !== ID.CueTrackPositions) continue;
      let track = 0;
      let clusterPos = -1;
      let relPos: number | undefined;
      for (const p of childrenOf(buf, f.dataStart, f.end)) {
        if (p.id === ID.CueTrack) track = uint(buf, p);
        if (p.id === ID.CueClusterPosition) clusterPos = uint(buf, p);
        if (p.id === ID.CueRelativePosition) relPos = uint(buf, p);
      }
      const list = out.get(track);
      if (list && clusterPos >= 0) list.push({ time, clusterPos, relPos });
    }
  }
  for (const list of out.values()) list.sort((a, b) => a.time - b.time);
  return out;
}

export interface ScanOptions {
  /** Byte range to walk; `from` must be a top-level element boundary (a cluster start from the cues). */
  from?: number;
  to?: number;
  onBlock: (block: MkvBlock) => void;
  /** Bytes walked so far in this range. */
  onProgress?: (bytes: number) => void;
  signal?: AbortSignal;
}

/**
 * Streams every block of the given tracks by walking a byte range in large sequential chunks. Subtitle
 * blocks are rarely indexed by the cues, so this is how embedded subtitles are found: ~1 GB/s from disk.
 */
export async function scanBlocks(r: BlobReader, info: MkvInfo, tracks: MkvTrack[], opts: ScanOptions): Promise<void> {
  const wanted = new Map(tracks.map((t) => [t.number, t]));
  const toSec = info.timecodeScale / 1e9;
  const CHUNK = 16 * 1024 * 1024;
  let chunkStart = -1;
  let chunk: Uint8Array = new Uint8Array(0);
  const get = async (pos: number, len: number) => {
    if (pos < chunkStart || pos + len > chunkStart + chunk.length) {
      chunkStart = pos;
      chunk = await r.bytes(pos, Math.max(CHUNK, len));
    }
    return chunk.subarray(pos - chunkStart, pos - chunkStart + len);
  };
  const header = async (pos: number) => {
    const h = await get(pos, Math.min(12, r.size - pos));
    const id = readVint(h, 0, true);
    if (!id) return null;
    const size = readVint(h, id.length, false);
    if (!size) return null;
    return { id: id.value, size: size.value, dataStart: pos + id.length + size.length };
  };
  const trackOf = async (h: { id: number; dataStart: number }) => {
    if (h.id === ID.SimpleBlock) return readVint(await get(h.dataStart, 8), 0, false)?.value ?? -1;
    const inner = readVint(await get(h.dataStart, 8), 0, true);
    if (!inner || inner.value !== ID.Block) return -1;
    const sz = readVint(await get(h.dataStart + inner.length, 8), 0, false);
    if (!sz) return -1;
    return readVint(await get(h.dataStart + inner.length + sz.length, 8), 0, false)?.value ?? -1;
  };

  const from = opts.from ?? info.segmentStart;
  const to = Math.min(opts.to ?? r.size, r.size);
  let pos = from;
  let clusterTime = 0;
  let lastReport = from;
  while (pos < to - 2) {
    if (opts.signal?.aborted) throw new DOMException('Aborted', 'AbortError');
    const h = await header(pos);
    if (!h) break;
    if (h.id === ID.Cluster) {
      pos = h.dataStart; // descend into the cluster
      continue;
    }
    const end = h.size < 0 ? r.size : h.dataStart + h.size;
    if (h.id === ID.Timecode) {
      clusterTime = 0;
      for (const x of await get(h.dataStart, h.size)) clusterTime = clusterTime * 256 + x;
    } else if (h.id === ID.SimpleBlock || h.id === ID.BlockGroup) {
      // The track number comes first, so video and audio blocks are skipped without reading their payload.
      const track = wanted.get(await trackOf(h));
      if (track && h.size > 0 && h.size < MAX_META) {
        const buf = (await get(h.dataStart, h.size)).slice();
        let block: MkvBlock | null = null;
        if (h.id === ID.SimpleBlock) block = parseBlock(buf, 0, buf.length);
        else {
          let duration: number | undefined;
          for (const f of childrenOf(buf)) {
            if (f.id === ID.Block) block = parseBlock(buf, f.dataStart, f.end);
            if (f.id === ID.BlockDuration) duration = uint(buf, f) * toSec;
          }
          if (block && duration !== undefined) block.duration = duration;
        }
        if (block) {
          block.time = (clusterTime + block.time) * toSec;
          block.data = await decodeContent(block.data, track);
          opts.onBlock(block);
        }
      }
    }
    pos = end;
    if (opts.onProgress && pos - lastReport > 32 * 1024 * 1024) {
      lastReport = pos;
      opts.onProgress(pos - from);
    }
  }
  opts.onProgress?.(Math.max(0, Math.min(pos, to) - from));
}

/** Block payload; `time` is the raw signed offset from the cluster timestamp until the caller resolves it. */
function parseBlock(buf: Uint8Array, start: number, end: number): MkvBlock | null {
  const track = readVint(buf, start, false);
  if (!track) return null;
  const p = start + track.length;
  if (p + 3 > end) return null;
  const rel = (buf[p]! << 8) | buf[p + 1]!;
  const time = rel & 0x8000 ? rel - 0x10000 : rel;
  const flags = buf[p + 2]!;
  if (flags & 0x06) return null; // laced blocks don't occur for subtitles
  return { track: track.value, time, data: buf.subarray(p + 3, end) };
}

async function decodeContent(data: Uint8Array, track: MkvTrack): Promise<Uint8Array> {
  const c = track.compression;
  if (!c) return data;
  if (c.algo === 0) return inflate(data);
  if (c.algo === 3 && c.settings) {
    const out = new Uint8Array(c.settings.length + data.length);
    out.set(c.settings, 0);
    out.set(data, c.settings.length);
    return out;
  }
  return data;
}
