// "Free.Solo.2018.1080p.BluRay.x264-[YTS.AM].mp4" → "Free Solo", 2018. People know films by title and
// year; release tags stay available in the file name for anyone who wants them.

const RELEASE_TOKEN =
  /(?:^|[\s\-[(])(2160p|1080p|720p|576p|480p|4k|uhd|hdr10?|dv|bluray|blu-ray|brrip|bdrip|bdremux|remux|web-?dl|webrip|web|hdrip|dvdrip|dvdscr|hdtv|hdcam|x264|x265|h\.?264|h\.?265|hevc|avc|10bit|8bit|aac\d?(\.\d)?|ac3|eac3|ddp?\d?(\.\d)?|dts(-hd)?|truehd|atmos|proper|repack|extended|unrated|imax|internal|yts|yify|rarbg)(?=$|[\s\-\])])/i;

export interface ParsedTitle {
  title: string;
  year?: string;
}

export function parseTitle(name: string): ParsedTitle {
  let s = name.replace(/\.(mp4|m4v|mkv|webm|mov|avi|wmv|flv|mpe?g|m2ts)$/i, '');
  // Dots are word separators when they outnumber spaces ("Free.Solo.2018…"), not in "Mr. Robot".
  const dots = (s.match(/\./g) ?? []).length;
  const spaces = (s.match(/\s/g) ?? []).length;
  s = dots > spaces ? s.replace(/[._]+/g, ' ') : s.replace(/_+/g, ' ');
  s = s.replace(/\s+/g, ' ').trim();

  // The last year that isn't the very start of the name ("2001 A Space Odyssey 1968" → 1968).
  let year: string | undefined;
  let yearAt = -1;
  for (const m of s.matchAll(/(?:^|[\s([])((?:19|20)\d{2})(?=$|[\s)\]])/g)) {
    const at = m.index! + m[0].indexOf(m[1]!);
    if (at === 0) continue;
    year = m[1];
    yearAt = m.index!;
  }
  const token = RELEASE_TOKEN.exec(s);
  const bracket = s.search(/\[/);
  const cuts = [yearAt, token ? token.index : -1, bracket].filter((x) => x > 0);
  let title = cuts.length ? s.slice(0, Math.min(...cuts)) : s;
  title = title.replace(/[\s\-–—:(,.]+$/, '').trim();
  if (!title) title = s;
  return { title, year };
}

/** A folder named like a release ("Amadeus (1984) [2160p] [YTS.MX]") is a better title source than the file. */
export function looksLikeRelease(folderName: string): boolean {
  return /(?:^|[\s.([])(19|20)\d{2}(?:$|[\s.)\]])/.test(folderName) && RELEASE_TOKEN.test(folderName.replace(/[._]/g, ' '));
}
