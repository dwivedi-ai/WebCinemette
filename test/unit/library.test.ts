import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';
import { movieKey, scanFolder, splitPick } from '../../src/lib/library.ts';
import { dirHandle } from '../helpers/fs-handles.ts';

const FIXTURES = fileURLToPath(new URL('../fixtures', import.meta.url));

describe('scanFolder', () => {
  it('finds every film, titles it, and gives each its own subtitles', async () => {
    const found = await scanFolder(dirHandle(FIXTURES));
    const byTitle = new Map(found.map((f) => [f.title, f]));
    assert.deepEqual([...byTitle.keys()].sort(), ['Chaptered Film', 'Long Walk', 'Old Xvid Film', 'Quiet Short', 'Test Pattern']);

    const quiet = byTitle.get('Quiet Short')!;
    assert.equal(quiet.year, '2021');
    assert.equal(quiet.key, movieKey('Quiet Short (2021).mp4', quiet.size));
    // The one film in its folder gets the subtitle beside it and everything in Subs/.
    assert.deepEqual(quiet.sidecars.map((s) => s.name).sort(), ['English.srt', 'Quiet Short (2021).en.srt', 'Quiet Short (2021).es.srt']);
    // "AC3" is a release tag, so it's not part of the title.
    assert.equal(byTitle.get('Test Pattern')!.year, '2020');
    // Several films side by side share nothing unless the names match.
    assert.deepEqual(byTitle.get('Chaptered Film')!.sidecars, []);
  });

  it('skips a file it cannot read instead of failing the whole folder', async () => {
    const found = await scanFolder(dirHandle(FIXTURES, { unreadable: new Set(['Long Walk (2019).mp4']) }));
    assert.equal(found.length, 4);
    assert.ok(!found.some((f) => f.title === 'Long Walk'));
  });
});

describe('splitPick', () => {
  const handle = (name: string) => ({ kind: 'file', name }) as FileSystemFileHandle;
  it('sorts a mixed pick into films, subtitles and the rest', () => {
    const { videos, subs, other } = splitPick(['a.MKV', 'a.en.srt', 'b.sup', 'notes.txt', 'c.webm'].map(handle));
    assert.deepEqual(videos.map((h) => h.name), ['a.MKV', 'c.webm']);
    assert.deepEqual(subs.map((h) => h.name), ['a.en.srt', 'b.sup']);
    assert.deepEqual(other.map((h) => h.name), ['notes.txt']);
  });
});
