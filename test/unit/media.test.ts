// The container readers, run on the real fixture files in test/fixtures.
import assert from 'node:assert/strict';
import { after, describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';
import { fileSource } from '../../scripts/node-source.ts';
import { probeMkv, readCues, scanBlocks, type MkvBlock } from '../../src/media/mkv.ts';
import { channelsLabel, probe, resolutionLabel, videoName } from '../../src/media/probe.ts';
import { BlobReader } from '../../src/media/reader.ts';

const fixture = (name: string) => fileURLToPath(new URL(`../fixtures/${name}`, import.meta.url));
const open: { close(): Promise<void> }[] = [];
const reader = async (name: string) => {
  const source = await fileSource(fixture(name));
  open.push(source);
  return new BlobReader(source);
};
after(() => Promise.all(open.map((s) => s.close())));

describe('probe', () => {
  it('reads an MP4: H.264 picture, AAC sound, duration', async () => {
    const info = await probe(await reader('Quiet Short (2021)/Quiet Short (2021).mp4'));
    assert.equal(info.container, 'mp4');
    assert.ok(Math.abs(info.duration - 6) < 0.2, `duration ${info.duration}`);
    assert.deepEqual(info.video, { codec: 'h264', tenBit: false, width: 320, height: 180 });
    assert.equal(info.audio[0]?.codec, 'aac');
    assert.equal(channelsLabel(info.audio[0]?.channels), 'Mono');
  });

  it('reads a Matroska file: chapters and a built-in subtitle track', async () => {
    const info = await probe(await reader('Chaptered Film (2022).mkv'));
    assert.equal(info.container, 'matroska');
    assert.ok(Math.abs(info.duration - 6) < 0.2, `duration ${info.duration}`);
    assert.deepEqual(info.chapters, [{ time: 0, title: 'Opening' }, { time: 3, title: 'Ending' }]);
    assert.equal(info.subtitles.length, 1);
    assert.equal(info.subtitles[0]!.codecId, 'S_TEXT/UTF8');
    assert.equal(info.subtitles[0]!.language, 'eng');
  });

  it('names codecs Chrome cannot play', async () => {
    const ac3 = await probe(await reader('Test Pattern AC3 (2020).mkv'));
    assert.equal(ac3.audio[0]?.codec, 'ac3');
    const xvid = await probe(await reader('Old Xvid Film (1999).mkv'));
    assert.equal(xvid.video && videoName(xvid.video), 'MPEG-4 Part 2 (Xvid/DivX)');
  });

  it('reads a film with no sound track', async () => {
    const info = await probe(await reader('Long Walk (2019).mp4'));
    assert.equal(info.audio.length, 0);
    assert.equal(resolutionLabel(info.video), '180p');
  });

  it('calls anything else unknown, without throwing', async () => {
    const info = await probe(await reader('notes.txt'));
    assert.equal(info.container, 'unknown');
  });
});

describe('Matroska blocks', () => {
  it('finds the cues and the subtitle text inside the file', async () => {
    const r = await reader('Chaptered Film (2022).mkv');
    const info = (await probeMkv(r))!;
    const video = info.tracks.find((t) => t.kind === 'video')!;
    const cues = (await readCues(r, info, [video.number])).get(video.number)!;
    assert.ok(cues.length > 0, 'video track has cue points');

    const subs = info.tracks.filter((t) => t.kind === 'subtitle');
    const blocks: MkvBlock[] = [];
    await scanBlocks(r, info, subs, { onBlock: (b) => blocks.push(b) });
    assert.equal(blocks.length, 1);
    assert.equal(new TextDecoder().decode(blocks[0]!.data), 'Built into the file');
    assert.ok(Math.abs(blocks[0]!.time - 0.5) < 0.01, `starts at ${blocks[0]!.time}`);
    assert.ok(Math.abs(blocks[0]!.duration! - 5) < 0.01, `lasts ${blocks[0]!.duration}`);
  });
});
