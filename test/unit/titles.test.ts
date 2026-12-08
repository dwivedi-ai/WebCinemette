import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { looksLikeRelease, parseTitle } from '../../src/lib/titles.ts';

describe('parseTitle', () => {
  const cases: [string, string, string | undefined][] = [
    ['Free.Solo.2018.1080p.BluRay.x264-[YTS.AM].mp4', 'Free Solo', '2018'],
    ['The_Matrix_1999_720p.mkv', 'The Matrix', '1999'],
    ['Amadeus (1984) [2160p] [YTS.MX]', 'Amadeus', '1984'],
    // A year at the very start is part of the title; the last one is the release year.
    ['2001.A.Space.Odyssey.1968.mkv', '2001 A Space Odyssey', '1968'],
    // Dots that don't outnumber spaces are punctuation, not separators.
    ['Mr. Robot.mkv', 'Mr. Robot', undefined],
    ['Quiet Short (2021).mp4', 'Quiet Short', '2021'],
  ];
  for (const [name, title, year] of cases) {
    it(name, () => assert.deepEqual(parseTitle(name), { title, year }));
  }
});

describe('looksLikeRelease', () => {
  it('recognises a release folder', () => assert.equal(looksLikeRelease('Amadeus (1984) [2160p] [4K] [BluRay] [5.1] [YTS.MX]'), true));
  it('ignores an ordinary folder with a year', () => assert.equal(looksLikeRelease('Holiday photos 2019'), false));
});
