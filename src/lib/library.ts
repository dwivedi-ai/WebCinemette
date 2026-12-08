// Finds movies in a folder the person picked, and the subtitle files that belong to each one:
// beside it, or in a "Subs" folder next to it (the layout most downloads use).

import { SUBTITLE_EXTENSIONS } from '../subs/tracks.ts';
import type { SidecarRef } from './store.ts';
import { looksLikeRelease, parseTitle } from './titles.ts';

export const VIDEO_EXTENSIONS = ['mp4', 'm4v', 'mkv', 'webm', 'mov', 'ogv', '3gp', 'avi', 'wmv', 'flv', 'mpg', 'mpeg', 'm2ts'];

export interface FoundMovie {
  key: string;
  name: string;
  size: number;
  title: string;
  year?: string;
  handle: FileSystemFileHandle;
  sidecars: SidecarRef[];
}

const ext = (name: string) => (name.includes('.') ? name.split('.').pop()!.toLowerCase() : '');
export const baseName = (name: string) => name.replace(/\.[^.]+$/, '');
const SKIP_DIRS = /^(\.|node_modules$|\$recycle\.bin$|system volume information$|sample$|samples$|extras?$|featurettes$)/i;
const SUBS_DIR = /^(subs?|subtitles?)$/i;
const MAX_DEPTH = 4;

export function movieKey(name: string, size: number): string {
  return `${name}:${size}`;
}

export async function scanFolder(root: FileSystemDirectoryHandle, signal?: AbortSignal): Promise<FoundMovie[]> {
  const out: FoundMovie[] = [];
  await walk(root, 0, out, signal);
  return out;
}

async function walk(dir: FileSystemDirectoryHandle, depth: number, out: FoundMovie[], signal?: AbortSignal) {
  if (signal?.aborted) return;
  const videoHandles: FileSystemFileHandle[] = [];
  const subs: SidecarRef[] = [];
  const children: FileSystemDirectoryHandle[] = [];
  // One unreadable entry (a dead link, a file without permission) skips that entry, not the folder.
  try {
    for await (const entry of dir.values()) {
      if (entry.kind === 'directory') {
        if (SUBS_DIR.test(entry.name)) subs.push(...(await subtitleFiles(entry, 1)));
        else if (!SKIP_DIRS.test(entry.name) && depth < MAX_DEPTH) children.push(entry);
      } else {
        const e = ext(entry.name);
        if (VIDEO_EXTENSIONS.includes(e)) videoHandles.push(entry);
        else if (SUBTITLE_EXTENSIONS.includes(e)) subs.push({ name: entry.name, handle: entry });
      }
    }
  } catch (err) {
    if (depth === 0) throw err; // the folder itself can't be read: the caller says so
  }

  // Sizes are needed for the key; ask for them all at once rather than one round trip per film.
  const files = await Promise.all(videoHandles.map((handle) => handle.getFile().then((file) => ({ handle, file }), () => null)));
  // Release "sample" clips sit beside the film; they aren't movies anyone wants listed.
  const videos = files.filter((v): v is { handle: FileSystemFileHandle; file: File } => !!v && !(/\bsample\b/i.test(v.file.name) && v.file.size < 300e6));

  const releaseFolder = videos.length === 1 && looksLikeRelease(dir.name);
  for (const v of videos) {
    // One film in the folder: every subtitle there is its. Several: match by file name.
    const mine = videos.length === 1 ? subs : subs.filter((s) => s.name.toLowerCase().startsWith(baseName(v.file.name).toLowerCase()));
    const { title, year } = parseTitle(releaseFolder ? dir.name : v.file.name);
    out.push({
      key: movieKey(v.file.name, v.file.size),
      name: v.file.name,
      size: v.file.size,
      title,
      year,
      handle: v.handle,
      sidecars: mine,
    });
  }
  for (const child of children) await walk(child, depth + 1, out, signal);
}

async function subtitleFiles(dir: FileSystemDirectoryHandle, depth: number): Promise<SidecarRef[]> {
  const out: SidecarRef[] = [];
  try {
    for await (const entry of dir.values()) {
      if (entry.kind === 'file' && SUBTITLE_EXTENSIONS.includes(ext(entry.name))) out.push({ name: entry.name, handle: entry });
      else if (entry.kind === 'directory' && depth < 2) out.push(...(await subtitleFiles(entry, depth + 1)));
    }
  } catch {
    /* an unreadable Subs folder means no subtitles from it, not a failed scan */
  }
  return out;
}

/** Splits a mixed pick or drop into movies, the subtitle files that came with them, and anything else. */
export function splitPick(entries: FileSystemFileHandle[]): { videos: FileSystemFileHandle[]; subs: FileSystemFileHandle[]; other: FileSystemFileHandle[] } {
  const videos: FileSystemFileHandle[] = [];
  const subs: FileSystemFileHandle[] = [];
  const other: FileSystemFileHandle[] = [];
  for (const h of entries) (isVideoName(h.name) ? videos : isSubtitleName(h.name) ? subs : other).push(h);
  return { videos, subs, other };
}

export function isVideoName(name: string): boolean {
  return VIDEO_EXTENSIONS.includes(ext(name));
}

export function isSubtitleName(name: string): boolean {
  return SUBTITLE_EXTENSIONS.includes(ext(name));
}
