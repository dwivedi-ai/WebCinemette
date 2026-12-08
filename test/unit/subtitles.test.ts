import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { decodeText } from '../../src/subs/decode.ts';
import { guessLanguage, languageName, parseSidecarName } from '../../src/subs/lang.ts';
import { isAdvert, parseSubtitleText } from '../../src/subs/text.ts';

describe('parseSidecarName', () => {
  const cases: [string, string, string[]][] = [
    ['Film.en.srt', 'en', []],
    ['Film.eng.SDH.srt', 'en', ['SDH']],
    ['Film.forced.en.srt', 'en', ['Forced']],
    ['2_English.srt', 'en', []],
    ['Latin American.spa.srt', 'es', ['Latin American']],
    ['Film.pt-BR.srt', 'pt-BR', []],
    ['Film.es-419.srt', 'es-419', []],
  ];
  for (const [file, language, qualifiers] of cases) {
    it(file, () => assert.deepEqual(parseSidecarName(file, 'Film'), { language, qualifiers }));
  }
});

describe('languageName', () => {
  it('names three-letter, two-letter and regional codes', () => {
    assert.equal(languageName('eng'), 'English');
    assert.equal(languageName('ja'), 'Japanese');
    assert.equal(languageName('pt-BR'), 'Brazilian Portuguese');
  });
  it('gives nothing for unknown or undetermined codes', () => {
    assert.equal(languageName('und'), '');
    assert.equal(languageName('zzz'), '');
    assert.equal(languageName(undefined), '');
  });
});

describe('guessLanguage', () => {
  const repeat = (s: string) => Array(6).fill(s).join(' ');
  it('reads Latin-script languages from common words', () => {
    assert.equal(guessLanguage(repeat('I think that you and me have to go to the house, what is this')), 'en');
    assert.equal(guessLanguage(repeat('No sé qué es lo que pasa en la casa de los vecinos por la noche')), 'es');
  });
  it('reads other scripts from their letters', () => {
    assert.equal(guessLanguage('مرحبا كيف حالك اليوم'), 'ar');
    assert.equal(guessLanguage('こんにちは、元気ですか'), 'ja');
  });
  it('declines to guess from too little text', () => assert.equal(guessLanguage('hello there'), ''));
});

describe('parseSubtitleText', () => {
  it('parses SRT, keeps italics and line breaks, hides release adverts', () => {
    const srt = '1\n00:00:01,000 --> 00:00:02,500\n<i>Hi</i> there\nline two\n\n2\n00:00:03,000 --> 00:00:04,000\nDownloaded from YTS.MX\n';
    const parsed = parseSubtitleText(srt);
    assert.equal(parsed.format, 'srt');
    assert.equal(parsed.hiddenAds, 1);
    assert.deepEqual(parsed.cues, [{ start: 1, end: 2.5, lines: ['<i>Hi</i> there', 'line two'], top: false }]);
  });
  it('parses WebVTT', () => {
    const parsed = parseSubtitleText('WEBVTT\n\n00:01.000 --> 00:02.000 align:start\nA cue\n');
    assert.equal(parsed.format, 'vtt');
    assert.deepEqual(parsed.cues.map((c) => [c.start, c.end, c.lines]), [[1, 2, ['A cue']]]);
  });
  it('parses ASS dialogue as plain text with italics', () => {
    const ass = '[Script Info]\n\n[Events]\nFormat: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text\nDialogue: 0,0:00:01.00,0:00:02.00,Default,,0,0,0,,{\\i1}ASS{\\i0} line\\Nsecond\n';
    const parsed = parseSubtitleText(ass);
    assert.equal(parsed.format, 'ass');
    assert.deepEqual(parsed.cues[0]!.lines, ['<i>ASS</i> line', 'second']);
  });
  it('tells adverts from dialogue', () => {
    assert.equal(isAdvert('Subtitles by www.OpenSubtitles.org'), true);
    assert.equal(isAdvert('I love you'), false);
  });
});

describe('decodeText', () => {
  it('honours a UTF-8 byte order mark', () => assert.deepEqual(decodeText(new Uint8Array([0xef, 0xbb, 0xbf, 0x68, 0x69])), { text: 'hi', encoding: 'UTF-8' }));
  it('detects UTF-16 without a byte order mark', () => {
    const bytes = new Uint8Array([...'hello world'].flatMap((c) => [c.charCodeAt(0), 0]));
    assert.deepEqual(decodeText(bytes), { text: 'hello world', encoding: 'UTF-16' });
  });
  it('falls back to the code page of the language when bytes are not UTF-8', () => {
    assert.equal(decodeText(new Uint8Array([0xe9, 0x74, 0xe9]), 'fr').text, 'été');
    assert.equal(decodeText(new Uint8Array([0xc7, 0xd1]), 'ar').encoding, 'windows-1256');
  });
});
