// Subtitle files come in whatever encoding their author's computer used. UTF-8 is tried first; when the
// bytes aren't valid UTF-8, the language (from the file name) picks the likely legacy code page.

const LEGACY: Record<string, string> = {
  ar: 'windows-1256', fa: 'windows-1256', ur: 'windows-1256',
  ru: 'windows-1251', uk: 'windows-1251', bg: 'windows-1251', sr: 'windows-1251', mk: 'windows-1251',
  el: 'windows-1253', he: 'windows-1255', tr: 'windows-1254',
  cs: 'windows-1250', pl: 'windows-1250', hu: 'windows-1250', ro: 'windows-1250', hr: 'windows-1250',
  sk: 'windows-1250', sl: 'windows-1250', bs: 'windows-1250', sq: 'windows-1250',
  zh: 'gb18030', ja: 'shift_jis', ko: 'euc-kr', th: 'windows-874', vi: 'windows-1258',
  lt: 'windows-1257', lv: 'windows-1257', et: 'windows-1257',
};

export function decodeText(bytes: Uint8Array, languageTag = ''): { text: string; encoding: string } {
  if (bytes[0] === 0xef && bytes[1] === 0xbb && bytes[2] === 0xbf) {
    return { text: new TextDecoder('utf-8').decode(bytes.subarray(3)), encoding: 'UTF-8' };
  }
  if (bytes[0] === 0xff && bytes[1] === 0xfe) return { text: new TextDecoder('utf-16le').decode(bytes.subarray(2)), encoding: 'UTF-16' };
  if (bytes[0] === 0xfe && bytes[1] === 0xff) return { text: new TextDecoder('utf-16be').decode(bytes.subarray(2)), encoding: 'UTF-16' };

  // UTF-16 without a byte order mark: every other byte is zero for Latin text.
  const probe = bytes.subarray(0, 4000);
  let evenZeros = 0;
  let oddZeros = 0;
  for (let i = 0; i < probe.length; i++) if (probe[i] === 0) (i % 2 ? oddZeros++ : evenZeros++);
  if (oddZeros > probe.length / 4) return { text: new TextDecoder('utf-16le').decode(bytes), encoding: 'UTF-16' };
  if (evenZeros > probe.length / 4) return { text: new TextDecoder('utf-16be').decode(bytes), encoding: 'UTF-16' };

  try {
    return { text: new TextDecoder('utf-8', { fatal: true }).decode(bytes), encoding: 'UTF-8' };
  } catch {
    const label = LEGACY[languageTag.split('-')[0]!] ?? 'windows-1252';
    return { text: new TextDecoder(label).decode(bytes), encoding: label };
  }
}
