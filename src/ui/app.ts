// The app shell: library ↔ player, opening files and folders, drops, permissions, and a quiet
// background pass that reads each film's details and makes its poster.

import { CircleAlert, CircleCheck, Info, TriangleAlert, type IconNode } from 'lucide';
import { posterFrame } from '../lib/frames.ts';
import { baseName, isSubtitleName, isVideoName, movieKey, scanFolder, splitPick, VIDEO_EXTENSIONS } from '../lib/library.ts';
import { folders as folderStore, loadSettings, movies as movieStore, saveSettings, type FolderRecord, type MovieRecord, type SidecarRef, type Settings } from '../lib/store.ts';
import { parseTitle } from '../lib/titles.ts';
import { channelsLabel, probe, resolutionLabel } from '../media/probe.ts';
import { BlobReader } from '../media/reader.ts';
import { h, icon } from './dom.ts';
import { renderHome, updateCard, type HomeActions } from './home.ts';
import { Player, type PlayerHost, type PlayRequest } from './player.ts';

interface DroppedItem {
  handle: Promise<FileSystemHandle | null>;
  file: File | null;
  isDir: boolean;
}

interface ToastOptions {
  tone: 'info' | 'success' | 'warning' | 'danger';
  title: string;
  desc?: string;
  action?: { label: string; run: () => void };
  ms?: number;
}

const SUBTITLE_ACCEPT = { 'text/plain': ['.srt', '.vtt', '.ass', '.ssa'], 'application/octet-stream': ['.sup'] };

export class App {
  private root: HTMLElement;
  private settings!: Settings;
  private movies: MovieRecord[] = [];
  private folders: FolderRecord[] = [];
  private locked: string[] = [];
  private scanning = false;
  private player: Player | null = null;
  private enriching = false;
  /** Films arrived while a pass was running; it goes round once more for them. */
  private enrichAgain = false;
  /** Stops the background poster pass the moment a film starts, so it never competes for the decoder. */
  private enrichAbort: AbortController | null = null;
  private settingsTimer = 0;
  private toaster: HTMLDivElement;
  private actions: HomeActions;

  constructor(root: HTMLElement) {
    this.root = root;
    this.toaster = h('div', { class: 'toaster', role: 'region', 'aria-label': 'Notifications' });
    document.body.append(this.toaster);
    this.actions = {
      openMovie: () => this.guard(() => this.openMovie()),
      addFolder: () => this.guard(() => this.addFolder()),
      removeFolder: (id) => this.guard(() => this.removeFolder(id)),
      play: (m) => this.guard(() => this.play(m)),
      allowFolders: () => this.guard(() => this.allowFolders()),
    };
  }

  async start(): Promise<void> {
    this.settings = await loadSettings();
    [this.movies, this.folders] = await Promise.all([movieStore.all(), folderStore.all()]);
    if (location.hash) history.replaceState(null, '', location.pathname);
    this.renderHome();
    this.bindDrop();
    window.addEventListener('popstate', () => {
      if (this.player) void this.closePlayer(false);
    });
    await this.checkFolders();
  }

  // ---------------------------------------------------------------- library

  private renderHome() {
    if (this.player) return;
    document.title = 'Movies';
    renderHome(this.root, { movies: this.movies, folders: this.folders, locked: this.locked, scanning: this.scanning }, this.actions);
  }

  private async checkFolders() {
    const granted: FolderRecord[] = [];
    this.locked = [];
    for (const f of this.folders) {
      const state = await f.handle.queryPermission({ mode: 'read' }).catch(() => 'denied' as PermissionState);
      if (state === 'granted') granted.push(f);
      else this.locked.push(f.id);
    }
    this.renderHome();
    if (granted.length) await this.scanFolders(granted);
    else void this.enrich();
  }

  private async allowFolders() {
    const unlocked: FolderRecord[] = [];
    for (const id of [...this.locked]) {
      const f = this.folders.find((x) => x.id === id);
      if (!f) continue;
      const state = await f.handle.requestPermission({ mode: 'read' }).catch(() => 'denied' as PermissionState);
      if (state === 'granted') {
        this.locked = this.locked.filter((x) => x !== id);
        unlocked.push(f);
      }
    }
    this.renderHome();
    if (unlocked.length) await this.scanFolders(unlocked);
  }

  private async scanFolders(list: FolderRecord[]): Promise<Map<string, number>> {
    this.scanning = true;
    this.renderHome();
    const counts = new Map<string, number>();
    try {
      const writes: Parameters<typeof movieStore.mergeMany>[0] = [];
      for (const folder of list) {
        let found;
        try {
          found = await scanFolder(folder.handle);
        } catch {
          this.toast({
            tone: 'warning',
            title: `Couldn't open “${folder.name}”`,
            desc: 'It may have been moved or deleted.',
            action: { label: 'Stop showing it', run: () => void this.removeFolder(folder.id) },
          });
          continue;
        }
        counts.set(folder.id, found.length);
        const seen = new Set<string>();
        for (const f of found) {
          seen.add(f.key);
          writes.push({
            key: f.key,
            patch: { handle: f.handle, folderId: folder.id, sidecars: f.sidecars, gone: false, title: f.title, year: f.year },
            create: { key: f.key, name: f.name, size: f.size, title: f.title, year: f.year, handle: f.handle, folderId: folder.id, sidecars: f.sidecars, addedAt: Date.now() },
          });
        }
        // Films this folder no longer has stop showing; what you watched is kept if they come back.
        for (const m of this.movies) {
          if (m.folderId === folder.id && !m.gone && !seen.has(m.key)) writes.push({ key: m.key, patch: { gone: true } });
        }
      }
      await movieStore.mergeMany(writes); // one transaction for the whole scan
      this.movies = await movieStore.all();
    } finally {
      this.scanning = false;
    }
    this.renderHome();
    void this.enrich();
    return counts;
  }

  private async addFolder() {
    if (!window.showDirectoryPicker) {
      this.toast({ tone: 'warning', title: "This browser can't open folders", desc: 'Open a movie file instead.' });
      return;
    }
    let dir: FileSystemDirectoryHandle;
    try {
      dir = await window.showDirectoryPicker({ id: 'movie-folders', mode: 'read', startIn: 'videos' });
    } catch {
      return; // the person closed the picker
    }
    await this.addFolderHandle(dir);
  }

  private async addFolderHandle(dir: FileSystemDirectoryHandle) {
    for (const f of this.folders) {
      if (await f.handle.isSameEntry(dir).catch(() => false)) {
        this.toast({ tone: 'info', title: `Already showing “${f.name}”`, desc: 'Looked again for new films.' });
        await this.scanFolders([f]);
        return;
      }
    }
    const folder: FolderRecord = { id: crypto.randomUUID(), name: dir.name, handle: dir, addedAt: Date.now() };
    await folderStore.put(folder);
    this.folders = [...this.folders, folder];
    const counts = await this.scanFolders([folder]);
    const n = counts.get(folder.id) ?? 0;
    this.toast(
      n
        ? { tone: 'success', title: n === 1 ? `Found 1 film in “${folder.name}”` : `Found ${n} films in “${folder.name}”` }
        : { tone: 'info', title: `No films in “${folder.name}”`, desc: 'It looks for MP4, MKV, WebM and MOV files, four folders deep.' },
    );
  }

  private async removeFolder(id: string) {
    const folder = this.folders.find((f) => f.id === id);
    if (!folder) return;
    await folderStore.delete(id);
    const affected = this.movies.filter((m) => m.folderId === id && !m.gone);
    for (const m of affected) await movieStore.update(m.key, { gone: true });
    this.folders = this.folders.filter((f) => f.id !== id);
    this.locked = this.locked.filter((x) => x !== id);
    this.movies = await movieStore.all();
    this.renderHome();
    this.toast({
      tone: 'info',
      title: `Stopped showing “${folder.name}”`,
      desc: 'Nothing was deleted from your disk.',
      action: {
        label: 'Undo',
        run: async () => {
          await folderStore.put(folder);
          for (const m of affected) await movieStore.update(m.key, { gone: false });
          this.folders = [...this.folders, folder];
          this.movies = await movieStore.all();
          this.renderHome();
        },
      },
    });
  }

  /** Reads each film's real details (duration, resolution, subtitles) and makes a poster, one at a time. */
  private async enrich(): Promise<void> {
    if (this.player) return;
    if (this.enriching) {
      this.enrichAgain = true;
      return;
    }
    this.enriching = true;
    this.enrichAgain = false;
    const abort = new AbortController();
    this.enrichAbort = abort;
    const { signal } = abort;
    try {
      for (const m of [...this.movies]) {
        if (this.player || signal.aborted) break; // never compete with the film being watched
        if (m.gone || !m.handle || (m.details && (m.poster || m.noPoster))) continue;
        if (m.folderId && this.locked.includes(m.folderId)) continue;
        if ((await m.handle.queryPermission({ mode: 'read' }).catch(() => 'denied')) !== 'granted') continue;
        let file: File;
        try {
          file = await m.handle.getFile();
        } catch {
          continue;
        }
        const patch: Partial<MovieRecord> = {};
        if (!m.details) {
          const info = await probe(new BlobReader(file)).catch(() => null);
          patch.details = {
            resolution: resolutionLabel(info?.video),
            channels: channelsLabel(info?.audio[0]?.channels),
            subtitles: (info?.subtitles.length ?? 0) + (await uniqueCount(m.sidecars)),
          };
          if (info?.duration) patch.duration = info.duration;
        }
        if (!m.poster && !m.noPoster) {
          const poster = await posterFrame(file, signal);
          if (poster) patch.poster = poster;
          // A file Chrome can't decode never yields a frame: remember that instead of retrying every visit.
          else if (!signal.aborted) patch.noPoster = true;
        }
        if (!Object.keys(patch).length) continue;
        const next = await movieStore.update(m.key, patch);
        if (!next) continue;
        this.movies = this.movies.map((x) => (x.key === next.key ? next : x));
        if (!this.player) updateCard(this.root, next, this.actions);
      }
    } finally {
      this.enriching = false;
      if (this.enrichAbort === abort) this.enrichAbort = null;
    }
    if (this.enrichAgain && !signal.aborted) return this.enrich();
  }

  // ---------------------------------------------------------------- opening films

  private async openMovie() {
    if (!window.showOpenFilePicker) {
      this.pickWithInput(true);
      return;
    }
    let handles: FileSystemFileHandle[];
    try {
      handles = await window.showOpenFilePicker({
        id: 'movies',
        startIn: 'videos',
        multiple: true,
        types: [{ description: 'Movies and subtitles', accept: { 'video/*': VIDEO_EXTENSIONS.map((e) => `.${e}`), ...SUBTITLE_ACCEPT } }],
      });
    } catch {
      return;
    }
    await this.openHandles(handles);
  }

  /** Opens picked or dropped files. `dropped` are the same files as plain File objects, used when a handle can't be read. */
  private async openHandles(handles: FileSystemFileHandle[], dropped: File[] = []) {
    const { videos, subs, other } = splitPick(handles);
    // An unfamiliar extension (.ts, .mts…) is still worth a try if it says it's video: Chrome explains if it can't play it.
    let candidates = videos;
    if (!candidates.length && other.length) {
      const file = await this.readHandle(other[0]!, dropped);
      if (file?.type.startsWith('video/')) candidates = [other[0]!];
      else if (!subs.length) {
        this.toast({ tone: 'info', title: 'Nothing to play there', desc: 'Drop a movie file (MP4, MKV, WebM or MOV), or a folder of them.' });
        return;
      }
    }
    if (!candidates.length) {
      if (this.player && subs.length) {
        const files = await Promise.all(subs.map(async (handle) => ({ file: await this.readHandle(handle, dropped), handle })));
        await this.player.addSubtitleFiles(files.filter((x): x is { file: File; handle: FileSystemFileHandle } => !!x.file));
      } else {
        this.toast({ tone: 'info', title: 'Pick a movie file too', desc: 'Subtitle files go with a film: choose the film and its subtitles together.' });
      }
      return;
    }

    const opened: { handle?: FileSystemFileHandle; file: File }[] = [];
    for (const handle of candidates) {
      try {
        opened.push({ handle, file: await handle.getFile() });
      } catch {
        // The handle can't be read (a link, a moved file), but a dropped file often still can: play it,
        // without remembering a handle that won't open next time.
        const file = dropped.find((f) => f.name === handle.name);
        if (file) opened.push({ file });
      }
    }
    if (!opened.length) {
      this.toast({
        tone: 'danger',
        title: `Couldn't open “${candidates[0]!.name}”`,
        desc: 'Chrome couldn’t read the file. It may have been moved, or be a link to a place Chrome can’t open.',
      });
      return;
    }

    const extra: SidecarRef[] = subs.map((s) => ({ name: s.name, handle: s }));
    const writes: Parameters<typeof movieStore.mergeMany>[0] = [];
    const requests: PlayRequest[] = [];
    for (const { handle, file } of opened) {
      const key = movieKey(file.name, file.size);
      const existing = this.movies.find((m) => m.key === key) ?? (await movieStore.get(key));
      // With several films, subtitles go to the one whose name they start with, as in a folder.
      const mine = opened.length === 1 ? extra : extra.filter((s) => s.name.toLowerCase().startsWith(baseName(file.name).toLowerCase()));
      const sidecars = [...(existing?.sidecars ?? []).filter((s) => !mine.some((x) => x.name === s.name)), ...mine];
      const { title, year } = parseTitle(file.name);
      const patch: Partial<MovieRecord> = { sidecars, gone: false, ...(handle ? { handle } : {}) };
      const record: MovieRecord = existing ? { ...existing, ...patch } : { key, name: file.name, size: file.size, title, year, handle, sidecars, addedAt: Date.now() };
      writes.push({ key, patch, create: record });
      requests.push({ record, file, sidecars: sidecars.map((s) => ({ name: s.name, getFile: () => s.handle.getFile() })) });
    }
    await movieStore.mergeMany(writes);
    this.movies = await movieStore.all();
    await this.openPlayer(requests[0]!);
    const more = requests.length - 1;
    if (more) this.toast({ tone: 'success', title: more === 1 ? 'Added 1 more film to your movies' : `Added ${more} more films to your movies` });
  }

  private async readHandle(handle: FileSystemFileHandle, dropped: File[]): Promise<File | null> {
    try {
      return await handle.getFile();
    } catch {
      return dropped.find((f) => f.name === handle.name) ?? null;
    }
  }

  /** Fallback without the File System Access API: plays the files, but can't reopen them next visit. */
  private pickWithInput(withSubs: boolean) {
    const input = h('input', { type: 'file', multiple: true, accept: [...VIDEO_EXTENSIONS.map((e) => `.${e}`), ...(withSubs ? ['.srt', '.vtt', '.ass', '.ssa', '.sup'] : [])].join(',') });
    input.addEventListener('change', () => this.guard(() => this.openFiles([...(input.files ?? [])])));
    input.click();
  }

  private async openFiles(files: File[]) {
    // A known film first; otherwise any file that isn't a subtitle gets a try (Chrome explains if it can't).
    const video = files.find((f) => isVideoName(f.name)) ?? files.find((f) => f.type.startsWith('video/'));
    const subs = files.filter((f) => f !== video && isSubtitleName(f.name));
    if (!video) {
      if (this.player && subs.length) await this.player.addSubtitleFiles(subs.map((file) => ({ file })));
      else if (subs.length) this.toast({ tone: 'info', title: 'Pick a movie file too', desc: 'Subtitle files go with a film: choose the film and its subtitles together.' });
      else this.toast({ tone: 'info', title: 'Nothing to play there', desc: 'Drop a movie file (MP4, MKV, WebM or MOV), or a folder of them.' });
      return;
    }
    const key = movieKey(video.name, video.size);
    const existing = await movieStore.get(key);
    const { title, year } = parseTitle(video.name);
    const record: MovieRecord = existing ?? { key, name: video.name, size: video.size, title, year, sidecars: [], addedAt: Date.now() };
    if (!existing) {
      await movieStore.put(record);
      this.movies = await movieStore.all();
    }
    await this.openPlayer({ record, file: video, sidecars: subs.map((f) => ({ name: f.name, getFile: async () => f })) });
  }

  private async play(m: MovieRecord) {
    if (!m.handle) {
      this.toast({ tone: 'info', title: `Open “${m.title}” again`, desc: 'This film was opened without permission to remember it.', action: { label: 'Open…', run: () => void this.openMovie() } });
      return;
    }
    // A folder's permission covers every film in it, so ask for the folder, once.
    const folder = m.folderId ? this.folders.find((f) => f.id === m.folderId) : undefined;
    const target: FileSystemHandle = folder?.handle ?? m.handle;
    if ((await target.queryPermission({ mode: 'read' }).catch(() => 'denied')) !== 'granted') {
      const state = await target.requestPermission({ mode: 'read' }).catch(() => 'denied' as PermissionState);
      if (state !== 'granted') {
        this.toast({ tone: 'warning', title: "Chrome wasn't allowed to open this film", desc: 'Choose “Allow” when Chrome asks, and it will play.' });
        return;
      }
      if (folder) {
        this.locked = this.locked.filter((x) => x !== folder.id);
        void this.scanFolders([folder]);
      }
    }
    let file: File;
    try {
      file = await m.handle.getFile();
    } catch {
      this.toast({
        tone: 'danger',
        title: `“${m.title}” isn't where it was`,
        desc: 'It may have been moved, renamed or deleted.',
        action: { label: 'Find it…', run: () => void this.openMovie() },
      });
      return;
    }
    await this.openPlayer({ record: m, file, sidecars: m.sidecars.map((s) => ({ name: s.name, getFile: () => s.handle.getFile() })) });
  }

  private async openPlayer(req: PlayRequest) {
    this.enrichAbort?.abort();
    if (this.player) await this.closePlayer(false);
    const host: PlayerHost = {
      settings: this.settings,
      saveSettings: () => this.saveSettingsSoon(),
      close: () => void this.closePlayer(true),
      pickSubtitleFiles: () => this.pickSubtitles(),
    };
    const player = new Player(host, req);
    this.player = player;
    this.toaster.replaceChildren();
    this.root.replaceChildren(player.el);
    document.title = `${req.record.title} · Movies`;
    if (history.state?.screen !== 'player') history.pushState({ screen: 'player' }, '', '#play');
  }

  private async closePlayer(fromUi: boolean) {
    const player = this.player;
    if (!player) return;
    this.player = null;
    const key = player.key;
    await player.destroy();
    if (fromUi && history.state?.screen === 'player') history.back();
    this.movies = await movieStore.all();
    this.renderHome();
    // Focus returns to the film you came from, so the keyboard picks up where it left off.
    if (key) this.root.querySelector<HTMLElement>(`.card[data-key="${CSS.escape(key)}"]`)?.focus({ preventScroll: false });
    void this.enrich();
  }

  private async pickSubtitles(): Promise<{ file: File; handle?: FileSystemFileHandle }[]> {
    if (window.showOpenFilePicker) {
      try {
        const handles = await window.showOpenFilePicker({ id: 'subtitles', multiple: true, types: [{ description: 'Subtitles', accept: SUBTITLE_ACCEPT }] });
        return Promise.all(handles.map(async (handle) => ({ file: await handle.getFile(), handle })));
      } catch {
        return [];
      }
    }
    return new Promise((resolve) => {
      const input = h('input', { type: 'file', multiple: true, accept: '.srt,.vtt,.ass,.ssa,.sup' });
      input.addEventListener('change', () => resolve([...(input.files ?? [])].map((file) => ({ file }))));
      input.addEventListener('cancel', () => resolve([]));
      input.click();
    });
  }

  // ---------------------------------------------------------------- drag and drop

  private bindDrop() {
    const label = h('div', { class: 'dropzone-text' });
    const zone = h('div', { class: 'dropzone', 'aria-hidden': 'true' }, label);
    document.body.append(zone);
    let depth = 0;
    const hasFiles = (e: DragEvent) => !!e.dataTransfer && [...e.dataTransfer.types].includes('Files');
    window.addEventListener('dragenter', (e) => {
      if (!hasFiles(e)) return;
      e.preventDefault();
      depth++;
      label.replaceChildren(
        this.player ? 'Drop to add subtitles' : 'Drop to play',
        h('span', {}, this.player ? 'SRT, VTT, ASS or SUP files' : 'A film, its subtitles, or a folder of films'),
      );
      zone.dataset.active = 'true';
    });
    window.addEventListener('dragover', (e) => {
      if (!hasFiles(e)) return;
      e.preventDefault();
      e.dataTransfer!.dropEffect = 'copy';
    });
    window.addEventListener('dragleave', () => {
      depth = Math.max(0, depth - 1);
      if (!depth) zone.dataset.active = 'false';
    });
    window.addEventListener('drop', (e) => {
      if (!hasFiles(e)) return;
      e.preventDefault();
      depth = 0;
      zone.dataset.active = 'false';
      // Everything must be taken during the event; the items list is emptied afterwards.
      const items: DroppedItem[] = [...e.dataTransfer!.items]
        .filter((i) => i.kind === 'file')
        .map((i) => ({
          // For a folder Chrome won't open (Downloads, home), this promise never settles: don't wait on it forever.
          handle: withTimeout((i.getAsFileSystemHandle?.() ?? Promise.resolve(null)).catch(() => null), 1000, null),
          file: i.getAsFile(),
          isDir: !!i.webkitGetAsEntry()?.isDirectory,
        }));
      this.guard(() => this.onDrop(items));
    });
  }

  private async onDrop(items: DroppedItem[]) {
    const dirs: FileSystemDirectoryHandle[] = [];
    const fileHandles: FileSystemFileHandle[] = [];
    const loose: File[] = [];
    const refused: string[] = [];
    for (const item of items) {
      const handle = await item.handle;
      if (handle?.kind === 'directory') dirs.push(handle as FileSystemDirectoryHandle);
      else if (handle?.kind === 'file') fileHandles.push(handle as FileSystemFileHandle);
      else if (item.isDir) refused.push(item.file?.name ?? '');
      else if (item.file) loose.push(item.file);
    }
    // Chrome keeps some folders (Downloads, home, system folders) closed to web pages. Say so, rather than nothing.
    if (refused.length) {
      const name = refused[0] ? `“${refused[0]}”` : 'that folder';
      this.toast({
        tone: 'warning',
        title: `Chrome won't open ${name} as a whole`,
        desc: 'It keeps folders like Downloads and your home folder closed to web pages. Drop a folder inside it, or the film itself.',
        ms: 10000,
      });
    }
    for (const d of dirs) await this.addFolderHandle(d);
    const files = items.map((i) => i.file).filter((f): f is File => !!f);
    if (fileHandles.length) await this.openHandles(fileHandles, files);
    else if (loose.length) await this.openFiles(loose);
  }

  // ---------------------------------------------------------------- misc

  /** Runs a user action; if it fails, says so instead of failing silently. */
  private guard(run: () => Promise<unknown>) {
    run().catch((err: unknown) => {
      console.error(err);
      this.toast({ tone: 'danger', title: "Couldn't do that", desc: err instanceof Error && err.message ? err.message : 'Something went wrong. Try again.' });
    });
  }

  private saveSettingsSoon() {
    clearTimeout(this.settingsTimer);
    this.settingsTimer = window.setTimeout(() => void saveSettings(this.settings), 300);
  }

  private toast(o: ToastOptions) {
    const icons: Record<ToastOptions['tone'], IconNode> = { info: Info, success: CircleCheck, warning: TriangleAlert, danger: CircleAlert };
    const action = o.action ? h('button', { class: 'link', type: 'button' }, o.action.label) : null;
    const el = h(
      'div',
      { class: 'toast', 'data-tone': o.tone, role: o.tone === 'danger' ? 'alert' : 'status' },
      icon(icons[o.tone]),
      h('div', { class: 'toast-body' }, h('div', { class: 'toast-title' }, o.title), o.desc ? h('div', { class: 'toast-desc' }, o.desc) : null, action ? h('div', { class: 'toast-actions' }, action) : null),
    );
    const remove = () => el.remove();
    action?.addEventListener('click', () => {
      o.action!.run();
      remove();
    });
    this.toaster.append(el);
    window.setTimeout(remove, o.ms ?? (o.action ? 8000 : 5000));
  }
}

function withTimeout<T>(p: Promise<T>, ms: number, fallback: T): Promise<T> {
  return new Promise((resolve) => {
    const timer = setTimeout(() => resolve(fallback), ms);
    p.then((v) => {
      clearTimeout(timer);
      resolve(v);
    });
  });
}

async function uniqueCount(sidecars: SidecarRef[]): Promise<number> {
  const seen = new Set<string>();
  for (const s of sidecars) {
    try {
      const bytes = await (await s.handle.getFile()).arrayBuffer();
      const digest = await crypto.subtle.digest('SHA-1', bytes);
      seen.add([...new Uint8Array(digest)].join(','));
    } catch {
      /* unreadable: not counted */
    }
  }
  return seen.size;
}
