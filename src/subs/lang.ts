// Naming subtitle tracks the way a person would: "Spanish (Latin American)", not "Latin American.spa.srt".

const ISO2: Record<string, string> = {
  eng: 'en', spa: 'es', fre: 'fr', fra: 'fr', ger: 'de', deu: 'de', ita: 'it', por: 'pt', rus: 'ru',
  chi: 'zh', zho: 'zh', jpn: 'ja', kor: 'ko', ara: 'ar', hin: 'hi', tur: 'tr', pol: 'pl', dut: 'nl',
  nld: 'nl', swe: 'sv', nor: 'no', nob: 'nb', dan: 'da', fin: 'fi', gre: 'el', ell: 'el', heb: 'he',
  hun: 'hu', cze: 'cs', ces: 'cs', rum: 'ro', ron: 'ro', bul: 'bg', hrv: 'hr', srp: 'sr', slv: 'sl',
  slo: 'sk', slk: 'sk', ukr: 'uk', vie: 'vi', tha: 'th', ind: 'id', may: 'ms', msa: 'ms', per: 'fa',
  fas: 'fa', ben: 'bn', tam: 'ta', tel: 'te', urd: 'ur', mar: 'mr', guj: 'gu', kan: 'kn', mal: 'ml',
  pan: 'pa', est: 'et', lav: 'lv', lit: 'lt', ice: 'is', isl: 'is', cat: 'ca', baq: 'eu', eus: 'eu',
  glg: 'gl', fil: 'fil', tgl: 'tl', bos: 'bs', mac: 'mk', mkd: 'mk', alb: 'sq', sqi: 'sq',
};

const TWO_LETTER = new Set(Object.values(ISO2));

const displayNames = new Intl.DisplayNames(['en'], { type: 'language' });

/** "eng" / "en" / "pt-BR" → "English" / "Portuguese (Brazil)"; unknown codes give "". */
export function languageName(code: string | undefined): string {
  if (!code || code === 'und') return '';
  const c = code.toLowerCase();
  const tag = ISO2[c] ?? (TWO_LETTER.has(c) || c.includes('-') ? code : '');
  if (!tag) return '';
  try {
    return displayNames.of(tag) ?? '';
  } catch {
    return '';
  }
}

/** Two-letter (BCP 47) tag for a code, used for lang= attributes and encoding hints. */
export function languageTag(code: string | undefined): string {
  if (!code) return '';
  const c = code.toLowerCase();
  return ISO2[c] ?? (TWO_LETTER.has(c) ? c : c.includes('-') ? code : '');
}

const LANGUAGE_WORDS = new Map<string, string>();
for (const tag of new Set(Object.values(ISO2))) {
  const name = languageName(tag);
  if (name) LANGUAGE_WORDS.set(name.toLowerCase(), tag);
}

const NOISE = new Set(['srt', 'vtt', 'ass', 'ssa', 'sup', 'sub', 'subs', 'subtitle', 'subtitles', 'track', 'default']);

export interface SidecarName {
  language: string;
  /** Qualifiers worth showing: SDH, Forced, a region or variant. */
  qualifiers: string[];
}

/**
 * Reads language and qualifiers from a subtitle file name, ignoring the part shared with the movie's
 * file name. "SDH.eng.HI.srt" → English, [SDH]; "Latin American.spa.srt" → Spanish, [Latin American].
 */
export function parseSidecarName(fileName: string, movieBase: string): SidecarName {
  let base = fileName.replace(/\.[^.]+$/, '');
  const movie = movieBase.toLowerCase();
  if (movie && base.toLowerCase().startsWith(movie)) base = base.slice(movie.length);
  const tokens = base.split(/[._\-\s()[\]]+/).filter(Boolean);
  let language = '';
  const qualifiers: string[] = [];
  const rest: string[] = [];
  let sdh = false;
  let forced = false;
  for (let i = 0; i < tokens.length; i++) {
    const t = tokens[i]!;
    const low = t.toLowerCase();
    if (low === 'sdh' || low === 'hi' || low === 'cc') {
      sdh = true;
    } else if (low === 'forced') {
      forced = true;
    } else if (!language && (ISO2[low] || (low.length === 2 && TWO_LETTER.has(low)))) {
      language = ISO2[low] ?? low;
      // A region right after it ("pt-BR", "es-419") belongs to the language: "Portuguese (Brazil)".
      const region = tokens[i + 1];
      if (region && /^([A-Z]{2}|\d{3})$/.test(region) && languageName(`${language}-${region}`)) {
        language = `${language}-${region}`;
        i++;
      }
    } else if (!language && LANGUAGE_WORDS.has(low)) {
      language = LANGUAGE_WORDS.get(low)!;
    } else if (!NOISE.has(low) && !/^\d+$/.test(low)) {
      rest.push(t);
    }
  }
  if (rest.length && rest.length <= 3) qualifiers.push(rest.join(' '));
  if (sdh) qualifiers.push('SDH');
  if (forced) qualifiers.push('Forced');
  return { language, qualifiers };
}

// ---------- Guessing the language of text whose file name doesn't say ----------

const STOPWORDS: Record<string, string[]> = {
  en: ['the', 'you', 'and', 'is', 'to', 'it', 'what', 'that', 'this', 'are', 'i', 'me', 'we', 'have', 'not'],
  es: ['que', 'de', 'no', 'el', 'la', 'es', 'y', 'en', 'lo', 'un', 'por', 'qué', 'me', 'se', 'los'],
  fr: ['je', 'de', 'est', 'pas', 'le', 'vous', 'la', 'tu', 'que', 'un', 'il', 'et', 'ce', 'ne', 'les'],
  de: ['ich', 'die', 'und', 'nicht', 'der', 'du', 'ist', 'das', 'es', 'sie', 'ein', 'zu', 'wir', 'mit', 'was'],
  it: ['non', 'di', 'che', 'è', 'e', 'la', 'il', 'un', 'per', 'mi', 'si', 'ho', 'ti', 'lo', 'sono'],
  pt: ['que', 'não', 'de', 'o', 'a', 'é', 'e', 'você', 'um', 'eu', 'para', 'se', 'em', 'me', 'do'],
  nl: ['ik', 'je', 'het', 'de', 'is', 'dat', 'een', 'niet', 'en', 'wat', 'van', 'we', 'hij', 'op', 'zijn'],
};

/** Script first (Arabic, Cyrillic, CJK…), then stopword counts for Latin-script text. */
export function guessLanguage(text: string): string {
  const sample = text.slice(0, 20000);
  const letters = (sample.match(/\p{L}/gu) ?? []).length || 1;
  const share = (re: RegExp) => (sample.match(re) ?? []).length / letters;
  // Japanese mixes kana with kanji, so any real share of kana decides it before Chinese is considered.
  if (share(/[぀-ヿ]/g) > 0.05) return 'ja';
  const scripts: [string, RegExp][] = [
    ['ar', /[؀-ۿ]/g], ['he', /[֐-׿]/g], ['ru', /[Ѐ-ӿ]/g],
    ['el', /[Ͱ-Ͽ]/g], ['ko', /[가-힯]/g], ['zh', /[一-鿿]/g],
    ['hi', /[ऀ-ॿ]/g], ['th', /[฀-๿]/g],
  ];
  for (const [lang, re] of scripts) if (share(re) > 0.3) return lang;
  const words = sample.toLowerCase().match(/\p{L}+/gu) ?? [];
  if (words.length < 30) return '';
  let best = '';
  let bestScore = 0;
  for (const [lang, list] of Object.entries(STOPWORDS)) {
    const set = new Set(list);
    const score = words.filter((w) => set.has(w)).length / words.length;
    if (score > bestScore) {
      best = lang;
      bestScore = score;
    }
  }
  return bestScore > 0.08 ? best : '';
}
