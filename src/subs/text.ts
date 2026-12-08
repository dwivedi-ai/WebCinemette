// SRT, WebVTT and ASS/SSA → one cue model. Styling beyond italic/bold/underline and top placement is
// dropped on purpose: the player draws every subtitle in one readable style the person controls.

export interface TextCue {
  start: number;
  end: number;
  /** Sanitised HTML: text plus <i>, <b>, <u> only. One entry per line. */
  lines: string[];
  top: boolean;
}

export interface ParsedText {
  cues: TextCue[];
  /** Cues dropped as release-group or website adverts. */
  hiddenAds: number;
  format: 'srt' | 'vtt' | 'ass';
}

export function parseSubtitleText(text: string, hint: 'srt' | 'vtt' | 'ass' | '' = ''): ParsedText {
  const src = text.replace(/^﻿/, '').replace(/\r\n?/g, '\n');
  const format = hint || (/^\s*WEBVTT/.test(src) ? 'vtt' : /^\s*\[Script Info\]/im.test(src) || /^Dialogue:/m.test(src) ? 'ass' : 'srt');
  const raw = format === 'ass' ? parseAss(src) : parseTimed(src, format === 'vtt');
  const cues: TextCue[] = [];
  let hiddenAds = 0;
  for (const c of raw) {
    if (!c.lines.length || c.end <= c.start) continue;
    if (isAdvert(c.lines.join(' '))) hiddenAds++;
    else cues.push(c);
  }
  cues.sort((a, b) => a.start - b.start || a.end - b.end);
  return { cues, hiddenAds, format };
}

// ---------- SRT and WebVTT ----------

const TIMING = /(?:(\d+):)?(\d{1,2}):(\d{1,2})[.,:](\d{1,3})\s*-->\s*(?:(\d+):)?(\d{1,2}):(\d{1,2})[.,:](\d{1,3})(.*)$/;

function seconds(h: string | undefined, m: string, s: string, frac: string): number {
  return (Number(h ?? 0) * 3600) + Number(m) * 60 + Number(s) + Number(`0.${frac}`);
}

function parseTimed(src: string, vtt: boolean): TextCue[] {
  const lines = src.split('\n');
  const out: TextCue[] = [];
  for (let i = 0; i < lines.length; i++) {
    const m = TIMING.exec(lines[i]!);
    if (!m) continue;
    const start = seconds(m[1], m[2]!, m[3]!, m[4]!);
    const end = seconds(m[5], m[6]!, m[7]!, m[8]!);
    const settings = m[9] ?? '';
    const text: string[] = [];
    let j = i + 1;
    for (; j < lines.length; j++) {
      const l = lines[j]!;
      if (!l.trim() || TIMING.test(l)) break;
      text.push(l);
    }
    // A malformed file with no blank line between cues leaves the next cue's number behind.
    if (j < lines.length && TIMING.test(lines[j]!) && /^\s*\d+\s*$/.test(text.at(-1) ?? '')) text.pop();
    i = j - 1;
    let top = false;
    let body = text.join('\n');
    if (/\{\\an[789]\}/.test(body)) top = true;
    if (vtt) {
      const line = /(?:^|\s)line:(-?\d+(?:\.\d+)?)(%?)/.exec(settings);
      if (line) top = line[2] ? Number(line[1]) < 40 : Number(line[1]) >= 0 && Number(line[1]) < 4;
      body = body.replace(/<\d{2}:[\d:.]+>/g, ''); // karaoke timestamps
    }
    body = body.replace(/\{\\[^}]*\}/g, ''); // ASS overrides that SRT files often carry
    out.push({ start, end, lines: sanitiseLines(body), top });
  }
  return out;
}

// ---------- ASS / SSA ----------

function assTime(t: string): number {
  const m = /(\d+):(\d{1,2}):(\d{1,2})[.:](\d{1,3})/.exec(t);
  return m ? seconds(m[1], m[2]!, m[3]!, m[4]!) : NaN;
}

type AssStyle = { top: boolean; italic: boolean; bold: boolean };

/** The [V4+ Styles] / [V4 Styles] section: alignment and emphasis per style name. */
export function parseAssStyles(src: string): Map<string, AssStyle> {
  const styles = new Map<string, AssStyle>();
  const v4plus = /\[V4\+ Styles\]/i.test(src);
  let inStyles = false;
  let format: string[] = [];
  for (const rawLine of src.split('\n')) {
    const line = rawLine.trim();
    if (/^\[.+\]$/.test(line)) {
      inStyles = /styles/i.test(line);
      continue;
    }
    if (!inStyles) continue;
    const colon = line.indexOf(':');
    if (colon < 0) continue;
    const key = line.slice(0, colon).trim().toLowerCase();
    const f = line.slice(colon + 1).split(',').map((x) => x.trim());
    if (key === 'format') format = f.map((x) => x.toLowerCase());
    else if (key === 'style') {
      const get = (name: string) => f[format.indexOf(name)] ?? '';
      const align = Number(get('alignment'));
      // ASS numpad alignment: 7–9 top. SSA legacy: 5–7 top.
      const top = v4plus ? align >= 7 : align >= 5 && align <= 7;
      const flag = (v: string) => v === '-1' || v === '1';
      styles.set(get('name'), { top, italic: flag(get('italic')), bold: flag(get('bold')) });
    }
  }
  return styles;
}

function parseAss(src: string): TextCue[] {
  const out: TextCue[] = [];
  const styles = parseAssStyles(src);
  let inEvents = false;
  let format: string[] = [];
  for (const rawLine of src.split('\n')) {
    const line = rawLine.trim();
    if (/^\[.+\]$/.test(line)) {
      inEvents = /^\[events\]$/i.test(line);
      continue;
    }
    if (!inEvents) continue;
    const colon = line.indexOf(':');
    if (colon < 0) continue;
    const key = line.slice(0, colon).trim().toLowerCase();
    const value = line.slice(colon + 1).trim();
    if (key === 'format') format = value.split(',').map((x) => x.trim().toLowerCase());
    else if (key === 'dialogue') {
      const textIndex = format.indexOf('text');
      if (textIndex < 0) continue;
      const parts = value.split(',');
      const fields = [...parts.slice(0, textIndex), parts.slice(textIndex).join(',')];
      const get = (name: string) => fields[format.indexOf(name)]?.trim() ?? '';
      const cue = assCue(fields[textIndex] ?? '', styles.get(get('style').replace(/^\*/, '')));
      const start = assTime(get('start'));
      const end = assTime(get('end'));
      if (cue && !Number.isNaN(start) && !Number.isNaN(end)) out.push({ start, end, ...cue });
    }
  }
  return out;
}

/** A Matroska S_TEXT/ASS block: "ReadOrder,Layer,Style,Name,MarginL,MarginR,MarginV,Effect,Text". */
export function mkvAssCue(start: number, end: number, block: string, styles: Map<string, AssStyle>): TextCue | null {
  const parts = block.split(',');
  if (parts.length < 9) return null;
  const cue = assCue(parts.slice(8).join(','), styles.get(parts[2]!.trim().replace(/^\*/, '')));
  return cue ? { start, end, ...cue } : null;
}

/** A plain text cue (Matroska S_TEXT/UTF8 or WebVTT block). */
export function plainCue(start: number, end: number, text: string): TextCue | null {
  const body = text.replace(/\r\n?/g, '\n');
  const top = /\{\\an[789]\}/.test(body);
  const lines = sanitiseLines(body.replace(/\{\\[^}]*\}/g, ''));
  return lines.length ? { start, end, lines, top } : null;
}

/** Override tags become <i>/<b>/<u>; drawings (\p1) and everything else are dropped. */
function assCue(text: string, style?: AssStyle): { lines: string[]; top: boolean } | null {
  let top = style?.top ?? false;
  let drawing = false;
  let out = '';
  let open = { i: false, b: false, u: false };
  const close = () => `${open.u ? '</u>' : ''}${open.b ? '</b>' : ''}${open.i ? '</i>' : ''}`;
  const reopen = () => `${open.i ? '<i>' : ''}${open.b ? '<b>' : ''}${open.u ? '<u>' : ''}`;
  if (style?.italic) open.i = true;
  if (style?.bold) open.b = true;
  out += reopen();
  for (const part of text.split(/(\{[^}]*\})/)) {
    if (part.startsWith('{') && part.endsWith('}')) {
      const tags = part.slice(1, -1);
      if (/\\an[789]/.test(tags) || /\\a(?:5|6|7)(?![0-9])/.test(tags)) top = true;
      const p = /\\p(\d)/.exec(tags);
      if (p) drawing = p[1] !== '0';
      const next = { ...open };
      for (const [, tag, v] of tags.matchAll(/\\([ibu])(\d+)/g)) next[tag as 'i' | 'b' | 'u'] = v !== '0';
      if (/\\r(?![a-z])/.test(tags)) Object.assign(next, { i: false, b: false, u: false });
      if (next.i !== open.i || next.b !== open.b || next.u !== open.u) {
        out += close();
        open = next;
        out += reopen();
      }
      continue;
    }
    if (drawing) continue;
    out += escapeHtml(part.replace(/\\[Nn]/g, '\n').replace(/\\h/g, ' '));
  }
  out += close();
  const lines = out.split('\n').map((l) => balance(l)).filter((l) => stripTags(l).trim());
  return lines.length ? { lines, top } : null;
}

// ---------- Shared ----------

function escapeHtml(s: string): string {
  return s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

function decodeEntities(s: string): string {
  return s
    .replace(/&nbsp;/g, ' ')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#(\d+);/g, (_, n) => String.fromCodePoint(Number(n)))
    .replace(/&amp;/g, '&');
}

/** Escapes everything, then lets <i>, <b>, <u> (and their closers) back in. Each line is balanced on its own. */
function sanitiseLines(body: string): string[] {
  const kept = escapeHtml(decodeEntities(body)).replace(/&lt;(\/?)([ibu])(?:\s[^&]*)?&gt;/gi, (_, slash, tag) => `<${slash}${tag.toLowerCase()}>`);
  const withoutOtherTags = kept.replace(/&lt;\/?[a-z][^&]*?&gt;/gi, ''); // <font>, <c.x>, <v Name>, <ruby>…
  const lines: string[] = [];
  let carry: string[] = [];
  for (const raw of withoutOtherTags.split('\n')) {
    const line = carry.map((t) => `<${t}>`).join('') + raw;
    carry = openTags(line);
    const balanced = balance(line);
    if (stripTags(balanced).trim()) lines.push(balanced.trim());
  }
  return lines;
}

function openTags(line: string): string[] {
  const stack: string[] = [];
  for (const [, slash, tag] of line.matchAll(/<(\/?)([ibu])>/g)) {
    if (slash) {
      const k = stack.lastIndexOf(tag!);
      if (k >= 0) stack.splice(k, 1);
    } else stack.push(tag!);
  }
  return stack;
}

function balance(line: string): string {
  const stack: string[] = [];
  let out = '';
  for (const part of line.split(/(<\/?[ibu]>)/)) {
    const m = /^<(\/?)([ibu])>$/.exec(part);
    if (!m) {
      out += part;
    } else if (!m[1]) {
      stack.push(m[2]!);
      out += part;
    } else if (stack.includes(m[2]!)) {
      while (stack.length) {
        const t = stack.pop()!;
        out += `</${t}>`;
        if (t === m[2]) break;
      }
    }
  }
  while (stack.length) out += `</${stack.pop()}>`;
  return out.replace(/<([ibu])><\/\1>/g, '');
}

export function stripTags(html: string): string {
  return decodeEntities(html.replace(/<[^>]+>/g, ''));
}

// Release-group and website adverts. Specific enough that dialogue never matches.
const AD_PATTERNS = [
  /\b(yts|yify)\b/i,
  /\bwww\.[a-z0-9-]+\.[a-z]{2,}/i,
  /https?:\/\//i,
  /\b[a-z0-9-]+\.(com|net|org|bz|mx|am|lt|ag|gg|to|cc)\b.*\b(official|download|subtitles?|movies?|site)\b/i,
  /\b(official|download(ed)?)\b.*\b(yify|yts|movies?\s+site)\b/i,
  /\b(opensubtitles|subscene|addic7ed|podnapisi)\b/i,
  /^\s*(subtitles?|subs|synced?|sync|corrected|ripped|encoded|downloaded)\s+(and\s+corrected\s+)?(by|from)\b/i,
  /\badvertise your product\b/i,
  /\bbecome vip member\b/i,
];

export function isAdvert(text: string): boolean {
  const t = stripTags(text);
  return AD_PATTERNS.some((re) => re.test(t));
}
