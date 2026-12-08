// The library screen. Order is stable (alphabetical), so a film is where you last saw it; only the
// "Continue watching" row is ordered by time, and its name says so.

import { Film, FolderOpen, FolderPlus, Play, Plus, ShieldAlert, X } from 'lucide';
import type { FolderRecord, MovieRecord } from '../lib/store.ts';
import { duration, h, icon, tooltip } from './dom.ts';

export interface HomeActions {
  openMovie(): void;
  addFolder(): void;
  removeFolder(id: string): void;
  play(m: MovieRecord): void;
  allowFolders(): void;
}

export interface HomeState {
  movies: MovieRecord[];
  folders: FolderRecord[];
  /** Folders Chrome needs the person's OK to read again this session. */
  locked: string[];
  scanning: boolean;
}

const collator = new Intl.Collator(undefined, { numeric: true, sensitivity: 'base' });

export function continueWatching(movies: MovieRecord[]): MovieRecord[] {
  return movies
    .filter((m) => !m.gone && !m.finished && (m.position ?? 0) > 60 && m.watchedAt)
    .sort((a, b) => (b.watchedAt ?? 0) - (a.watchedAt ?? 0))
    .slice(0, 8);
}

export function renderHome(root: HTMLElement, state: HomeState, actions: HomeActions): void {
  const scroll = root.querySelector('.home')?.scrollTop ?? 0;
  const visible = state.movies.filter((m) => !m.gone);
  if (!visible.length && !state.folders.length) {
    root.replaceChildren(renderEmpty(actions, state.scanning));
    return;
  }

  const openBtn = h('button', { class: 'btn', 'data-variant': 'secondary', type: 'button', onclick: () => actions.openMovie() }, icon(FolderOpen), 'Open a movie');
  const addBtn = h('button', { class: 'btn', 'data-variant': 'secondary', type: 'button', onclick: () => actions.addFolder() }, icon(FolderPlus), 'Add a folder');
  tooltip(addBtn, 'Every film in it shows up here, with its subtitles');

  const sections: Node[] = [
    h('header', { class: 'home-head' }, h('h1', {}, 'Movies'), h('div', { class: 'home-actions' }, openBtn, addBtn)),
  ];

  if (state.locked.length) {
    const allow = h('button', { class: 'btn', 'data-variant': 'primary', type: 'button', onclick: () => actions.allowFolders() }, 'Allow');
    sections.push(
      h(
        'div',
        { class: 'banner', role: 'status' },
        icon(ShieldAlert),
        h(
          'div',
          { class: 'banner-text' },
          h('strong', {}, 'Chrome needs your OK to open your folders again. '),
          h('span', { class: 'u-muted' }, 'It asks once per visit unless you choose “Allow on every visit”.'),
        ),
        allow,
      ),
    );
  }

  const resume = continueWatching(visible);
  if (resume.length) {
    sections.push(
      h(
        'section',
        { class: 'shelf', 'aria-labelledby': 'shelf-continue' },
        h('div', { class: 'shelf-head' }, h('h2', { id: 'shelf-continue' }, 'Continue watching')),
        h('div', { class: 'grid', 'data-row': '' }, ...resume.map((m) => card(m, actions, 'resume'))),
      ),
    );
  }

  const all = [...visible].sort((a, b) => collator.compare(a.title, b.title) || collator.compare(a.year ?? '', b.year ?? ''));
  sections.push(
    h(
      'section',
      { class: 'shelf', 'aria-labelledby': 'shelf-all' },
      h(
        'div',
        { class: 'shelf-head' },
        h('h2', { id: 'shelf-all' }, 'All movies'),
        h('span', { class: 'count' }, state.scanning ? 'looking in your folders…' : String(all.length)),
      ),
      all.length
        ? h('div', { class: 'grid' }, ...all.map((m) => card(m, actions, 'all')))
        : h('p', { class: 'u-muted' }, state.scanning ? 'Looking for films…' : 'No films found in these folders yet.'),
    ),
  );

  if (state.folders.length) {
    sections.push(
      h(
        'footer',
        { class: 'folders', 'aria-label': 'Folders' },
        h('span', {}, state.folders.length === 1 ? 'From 1 folder:' : `From ${state.folders.length} folders:`),
        ...state.folders.map((f) => {
          const remove = h('button', { type: 'button', 'aria-label': `Stop showing ${f.name}` }, icon(X));
          tooltip(remove, 'Stop showing this folder · files stay on your disk');
          remove.addEventListener('click', () => actions.removeFolder(f.id));
          return h('span', { class: 'folder-chip' }, icon(FolderOpen), h('span', { class: 'u-truncate', title: f.name }, f.name), remove);
        }),
        h('button', { class: 'link', type: 'button', onclick: () => actions.addFolder() }, 'Add a folder'),
      ),
    );
  }

  const home = h('main', { class: 'home' }, h('div', { class: 'home-inner' }, ...sections));
  root.replaceChildren(home);
  home.scrollTop = scroll;
}

function card(m: MovieRecord, actions: HomeActions, kind: 'resume' | 'all'): HTMLElement {
  const art = h('div', { class: 'card-art' });
  setArt(art, kind === 'resume' ? (m.stillAt ?? m.poster) : m.poster, m.title);
  art.append(h('div', { class: 'card-play', 'aria-hidden': 'true' }, h('span', {}, icon(Play))));
  const pos = m.position ?? 0;
  const d = m.duration ?? 0;
  if (!m.finished && pos > 60 && d) {
    art.append(h('div', { class: 'card-progress', 'aria-hidden': 'true' }, h('span', { style: `width:${Math.min(100, (pos / d) * 100)}%` })));
  }
  if (m.finished && kind === 'all') art.append(h('span', { class: 'card-badge' }, 'Watched'));

  const meta: string[] = [];
  if (kind === 'resume') {
    if (d) meta.push(`${duration(d - pos)} left`);
  } else {
    if (m.year) meta.push(m.year);
    if (d) meta.push(duration(d));
    if (m.details?.resolution) meta.push(m.details.resolution);
    const subs = m.details?.subtitles;
    if (subs) meta.push(subs === 1 ? '1 subtitle' : `${subs} subtitles`);
  }
  const label = `${m.title}${m.year ? ` (${m.year})` : ''}${kind === 'resume' && d ? `, ${duration(d - pos)} left` : ''}`;
  const el = h(
    'button',
    { class: 'card', type: 'button', 'data-key': m.key, 'data-kind': kind, 'aria-label': `Play ${label}` },
    art,
    h('div', { class: 'card-text' }, h('div', { class: 'card-title u-truncate' }, m.title), h('div', { class: 'card-meta u-truncate' }, meta.join(' · ') || ' ')),
  );
  el.title = m.name;
  el.addEventListener('click', () => actions.play(m));
  return el;
}

function setArt(art: HTMLElement, blob: Blob | undefined, title: string) {
  art.querySelector('img, .card-placeholder')?.remove();
  if (blob) {
    const url = URL.createObjectURL(blob);
    const img = h('img', { alt: '', src: url, decoding: 'async' });
    img.addEventListener('load', () => URL.revokeObjectURL(url), { once: true });
    art.prepend(img);
  } else {
    art.prepend(h('div', { class: 'card-placeholder', 'aria-hidden': 'true' }, title));
  }
}

/**
 * Redraws one film's cards in place (new poster, duration, details) without re-rendering the library:
 * nothing else on the page moves, and no other poster is decoded again.
 */
export function updateCard(root: HTMLElement, m: MovieRecord, actions: HomeActions): void {
  for (const el of root.querySelectorAll<HTMLElement>(`.card[data-key="${CSS.escape(m.key)}"]`)) {
    const next = card(m, actions, el.dataset.kind === 'resume' ? 'resume' : 'all');
    const focused = el === document.activeElement;
    el.replaceWith(next);
    if (focused) next.focus({ preventScroll: true });
  }
}

function renderEmpty(actions: HomeActions, scanning: boolean): HTMLElement {
  return h(
    'main',
    { class: 'home' },
    h(
      'div',
      { class: 'empty' },
      h(
        'div',
        { class: 'empty-inner' },
        h('div', { class: 'empty-icon' }, icon(Film)),
        h('h1', {}, scanning ? 'Looking for films…' : 'Drop a movie here'),
        h('p', {}, 'Or open one from your computer. It plays straight from your disk; nothing is uploaded.'),
        h(
          'div',
          { class: 'empty-actions' },
          h('button', { class: 'btn', 'data-variant': 'primary', 'data-size': 'lg', type: 'button', onclick: () => actions.openMovie() }, icon(Plus), 'Open a movie'),
          h('button', { class: 'btn', 'data-variant': 'secondary', 'data-size': 'lg', type: 'button', onclick: () => actions.addFolder() }, icon(FolderPlus), 'Add a folder'),
        ),
        h(
          'div',
          { class: 'empty-hints' },
          h('p', {}, 'Add a folder to see every film in it, with subtitles found for you. Chrome won’t open the whole Downloads folder, so pick a folder inside it.'),
          h('p', {}, 'Plays MP4, MKV and WebM. Subtitles: SRT, VTT, ASS and Blu‑ray SUP.'),
        ),
      ),
    ),
  );
}
