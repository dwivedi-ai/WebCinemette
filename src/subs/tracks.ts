// Subtitle tracks a movie can show: files beside it, or tracks inside it. Loading turns either into
// timed text cues or picture sets; embedded tracks fill in progressively while the file is read.

import type { CueRef, MkvInfo, MkvTrack } from '../media/mkv.ts';
import { decodeText } from './decode.ts';
import { guessLanguage, languageName, languageTag, parseSidecarName } from './lang.ts';
import { blockSegments, parseSup, PgsDecoder, type PgsSet } from './pgs.ts';
import type { ScanMessage, ScanRequest } from './scan.worker.ts';
import { isAdvert, mkvAssCue, parseAssStyles, parseSubtitleText, plainCue, stripTags, type TextCue } from './text.ts';

export const SUBTITLE_EXTENSIONS = ['srt', 'vtt', 'ass', 'ssa', 'sup'];

export interface SubtitleSource {
  /** Stable for a movie across sessions: "file:<name>" or "mkv:<track number>". */
  id: string;
  label: string;
  detail: string;
  /** BCP 47 tag, or "" when unknown. */
  language: string;
  kind: 'text' | 'picture';
  origin: 'file' | 'embedded';
  getFile?: () => Promise<File>;
  mkvTrack?: MkvTrack;
}

const ext = (name: string) => name.split('.').pop()!.toLowerCase();

/** Reads a subtitle file once to name it (language from its name, or from its words) and fingerprint it. */
export async function describeSidecar(
  file: File,
  movieBase: string,
  getFile: () => Promise<File>,
): Promise<SubtitleSource & { hash: string }> {
  const e = ext(file.name);
  const meta = parseSidecarName(file.name, movieBase);
  const bytes = new Uint8Array(await file.arrayBuffer());
  const hash = await fingerprint(bytes);
  let language = meta.language;
  if (!language && e !== 'sup') {
    const parsed = parseSubtitleText(decodeText(bytes).text, e === 'vtt' ? 'vtt' : e === 'srt' ? 'srt' : 'ass');
    language = guessLanguage(parsed.cues.slice(0, 400).map((c) => stripTags(c.lines.join(' '))).join(' '));
  }
  const name = languageName(language) || 'Subtitles';
  const label = meta.qualifiers.length ? `${name} (${meta.qualifiers.join(', ')})` : name;
  const detail = { srt: 'SRT file', vtt: 'WebVTT file', ass: 'ASS file · plain text', ssa: 'SSA file · plain text', sup: 'Blu-ray picture file' }[e] ?? 'File';
  return { id: `file:${file.name}`, label, detail, language, kind: e === 'sup' ? 'picture' : 'text', origin: 'file', getFile, hash };
}

async function fingerprint(bytes: Uint8Array): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-1', bytes as Uint8Array<ArrayBuffer>);
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, '0')).join('');
}

const TEXT_CODECS = ['S_TEXT/UTF8', 'S_TEXT/ASS', 'S_TEXT/SSA', 'S_ASS', 'S_SSA', 'S_TEXT/WEBVTT'];

export function embeddedSources(tracks: MkvTrack[]): SubtitleSource[] {
  return tracks
    .filter((t) => TEXT_CODECS.includes(t.codecId) || t.codecId === 'S_HDMV/PGS')
    .map((t) => {
      const name = languageName(t.language) || 'Subtitles';
      const extra = [t.name, t.isForced ? 'Forced' : ''].filter((x) => x && x.toLowerCase() !== name.toLowerCase());
      const picture = t.codecId === 'S_HDMV/PGS';
      return {
        id: `mkv:${t.number}`,
        label: extra.length ? `${name} (${extra.join(', ')})` : name,
        detail: picture ? 'Built in · picture' : 'Built in',
        language: languageTag(t.language),
        kind: picture ? 'picture' : 'text',
        origin: 'embedded',
        mkvTrack: t,
      } satisfies SubtitleSource;
    });
}

/** Two tracks with the same label get a number, so the menu never shows identical rows. */
export function disambiguate(sources: SubtitleSource[]): SubtitleSource[] {
  const seen = new Map<string, number>();
  return sources.map((s) => {
    const n = (seen.get(s.label) ?? 0) + 1;
    seen.set(s.label, n);
    return n > 1 ? { ...s, label: `${s.label} ${n}` } : s;
  });
}

// ---------- Loaded tracks ----------

export class LoadedSubtitles {
  readonly kind: 'text' | 'picture';
  cues: TextCue[] = [];
  sets: PgsSet[] = [];
  hiddenAds = 0;
  /** 0..1 while an embedded track is being read; 1 when complete. */
  progress = 1;
  encoding = '';
  error = '';
  /** Bumped on every change so renderers can tell their cache is stale. */
  version = 0;
  onchange: (() => void) | null = null;
  private worker: Worker | null = null;

  constructor(kind: 'text' | 'picture') {
    this.kind = kind;
  }

  changed(): void {
    this.version++;
    this.onchange?.();
  }

  dispose(): void {
    this.worker?.terminate();
    this.worker = null;
    this.onchange = null;
  }

  attachWorker(w: Worker): void {
    this.worker = w;
  }

  /** Text cues on screen at time t, in start order. */
  activeText(t: number): TextCue[] {
    const cues = this.cues;
    let lo = 0;
    let hi = cues.length - 1;
    let last = -1;
    while (lo <= hi) {
      const mid = (lo + hi) >> 1;
      if (cues[mid]!.start <= t) {
        last = mid;
        lo = mid + 1;
      } else hi = mid - 1;
    }
    const out: TextCue[] = [];
    for (let i = last; i >= 0 && i > last - 40; i--) if (cues[i]!.end > t) out.unshift(cues[i]!);
    return out;
  }

  /** The picture set on screen at time t, or null when the screen is clear. */
  activeSet(t: number): PgsSet | null {
    const sets = this.sets;
    let lo = 0;
    let hi = sets.length - 1;
    let last = -1;
    while (lo <= hi) {
      const mid = (lo + hi) >> 1;
      if (sets[mid]!.time <= t) {
        last = mid;
        lo = mid + 1;
      } else hi = mid - 1;
    }
    const s = sets[last];
    return s && s.items.length ? s : null;
  }
}

export interface LoadContext {
  file: File;
  mkv?: MkvInfo;
  /** The video track's cue points: where to start reading so the current line comes first. */
  videoCues?: CueRef[];
  time: number;
}

export async function loadSubtitles(src: SubtitleSource, ctx: LoadContext): Promise<LoadedSubtitles> {
  if (src.origin === 'file') return loadFile(src);
  return loadEmbedded(src, ctx);
}

async function loadFile(src: SubtitleSource): Promise<LoadedSubtitles> {
  const file = await src.getFile!();
  const bytes = new Uint8Array(await file.arrayBuffer());
  const out = new LoadedSubtitles(src.kind);
  if (src.kind === 'picture') {
    out.sets = parseSup(bytes);
    if (!out.sets.length) out.error = "This file has no Blu-ray subtitles in it.";
    return out;
  }
  const { text, encoding } = decodeText(bytes, src.language);
  const e = ext(file.name);
  const parsed = parseSubtitleText(text, e === 'vtt' ? 'vtt' : e === 'ass' || e === 'ssa' ? 'ass' : '');
  out.cues = parsed.cues;
  out.hiddenAds = parsed.hiddenAds;
  out.encoding = encoding;
  if (!out.cues.length) out.error = "No subtitles could be read from this file.";
  return out;
}

function loadEmbedded(src: SubtitleSource, ctx: LoadContext): LoadedSubtitles {
  const track = src.mkvTrack!;
  const info = ctx.mkv!;
  const out = new LoadedSubtitles(src.kind);
  out.progress = 0;

  let from = info.segmentStart;
  const cues = ctx.videoCues ?? [];
  for (const c of cues) {
    if (c.time > ctx.time - 3) break;
    from = info.segmentStart + c.clusterPos;
  }

  const worker = new Worker(new URL('./scan.worker.ts', import.meta.url), { type: 'module' });
  out.attachWorker(worker);

  // Pass 0 runs from the playhead to the end, pass 1 covers the start; each is in time order.
  const decoders = [new PgsDecoder(), new PgsDecoder()];
  const setsByPass: PgsSet[][] = [[], []];
  const header = track.codecPrivate ? new TextDecoder().decode(track.codecPrivate) : '';
  const styles = parseAssStyles(header);
  const isAss = track.codecId.includes('ASS') || track.codecId.includes('SSA');

  worker.onmessage = (e: MessageEvent<ScanMessage>) => {
    const msg = e.data;
    if (msg.type === 'blocks') {
      if (src.kind === 'picture') {
        for (const b of msg.blocks) {
          const set = decoders[msg.pass]!.decode(b.time, blockSegments(b.data));
          if (set) setsByPass[msg.pass]!.push(set);
        }
        out.sets = [...setsByPass[1]!, ...setsByPass[0]!];
      } else {
        for (const b of msg.blocks) {
          const text = new TextDecoder().decode(b.data);
          const end = b.time + (b.duration ?? 5);
          const cue = isAss ? mkvAssCue(b.time, end, text, styles) : plainCue(b.time, end, text);
          if (!cue) continue;
          if (isAdvert(cue.lines.join(' '))) out.hiddenAds++;
          else out.cues.push(cue);
        }
        out.cues.sort((a, b) => a.start - b.start);
      }
      out.changed();
    } else if (msg.type === 'progress') {
      out.progress = msg.value;
      out.changed();
    } else if (msg.type === 'done') {
      out.progress = 1;
      if (!out.cues.length && !out.sets.length) out.error = 'This track turned out to be empty.';
      out.changed();
      worker.terminate();
    } else if (msg.type === 'error') {
      out.error = `Couldn't read this track: ${msg.message}`;
      out.progress = 1;
      out.changed();
      worker.terminate();
    }
  };
  worker.postMessage({ file: ctx.file, info, track, from } satisfies ScanRequest);
  return out;
}
