// Dev tool: parse subtitle files the way the player does. Usage: node scripts/subs-check.ts <movie base> <file>...
import { readFileSync } from 'node:fs';
import { decodeText } from '../src/subs/decode.ts';
import { parseSubtitleText, stripTags } from '../src/subs/text.ts';
import { parseSidecarName, guessLanguage, languageName } from '../src/subs/lang.ts';

const [movieBase, ...files] = process.argv.slice(2);
for (const f of files) {
  const name = f.split('/').pop()!;
  const meta = parseSidecarName(name, movieBase!);
  const { text, encoding } = decodeText(readFileSync(f), meta.language);
  const parsed = parseSubtitleText(text);
  const lang = meta.language || guessLanguage(parsed.cues.map((c) => stripTags(c.lines.join(' '))).join(' '));
  console.log(`${name}\n  → ${languageName(lang) || '?'}${meta.qualifiers.length ? ` (${meta.qualifiers.join(', ')})` : ''} · ${encoding} · ${parsed.format} · ${parsed.cues.length} cues · ${parsed.hiddenAds} ads hidden`);
  console.log('   first:', parsed.cues.slice(0, 2).map((c) => `[${c.start.toFixed(2)}–${c.end.toFixed(2)}] ${c.lines.join(' / ')}`).join('  '));
}
