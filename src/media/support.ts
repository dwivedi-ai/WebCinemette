// Asks this Chrome, on this machine, whether it can decode what's inside a file — before playing it,
// so a problem is explained up front instead of showing as a black picture or silence.

import { audioName, videoName, type MediaInfo } from './probe.ts';

export interface Playability {
  video: boolean;
  audio: boolean;
  /** Plain-language problem, or null when the file should play fully. */
  problem: { title: string; body: string; canPlaySilently: boolean } | null;
}

const VIDEO_TYPES: Record<string, string> = {
  h264: 'video/mp4; codecs="avc1.640028"',
  hevc: 'video/mp4; codecs="hvc1.1.6.L120.90"',
  hevc10: 'video/mp4; codecs="hvc1.2.4.L153.B0"',
  av1: 'video/mp4; codecs="av01.0.08M.08"',
  vp9: 'video/webm; codecs="vp9"',
  vp8: 'video/webm; codecs="vp8"',
};

const AUDIO_TYPES: Record<string, string> = {
  aac: 'audio/mp4; codecs="mp4a.40.2"',
  mp3: 'audio/mpeg',
  opus: 'audio/webm; codecs="opus"',
  vorbis: 'audio/webm; codecs="vorbis"',
  flac: 'audio/flac',
  pcm: 'audio/wav',
  ac3: 'audio/mp4; codecs="ac-3"',
  eac3: 'audio/mp4; codecs="ec-3"',
  dts: 'audio/mp4; codecs="dtsc"',
};

const probeEl = typeof document !== 'undefined' ? document.createElement('video') : null;
const can = (type?: string) => !!type && !!probeEl && probeEl.canPlayType(type) !== '';

export function checkPlayable(info: MediaInfo): Playability {
  if (info.container === 'unknown') {
    return { video: true, audio: true, problem: null }; // Let Chrome try; its own error is handled later.
  }
  const v = info.video;
  // A codec this file reader doesn't recognise isn't a verdict: let Chrome try, and explain its error if it fails.
  const video = !v || v.codec === 'other' || can(VIDEO_TYPES[v.codec === 'hevc' && v.tenBit ? 'hevc10' : v.codec]);
  // Chrome plays the first (default) audio track; others can't be switched to without a browser flag.
  const a = info.audio[0];
  const audio = !a || a.codec === 'other' || can(AUDIO_TYPES[a.codec]);

  if (!video && v) {
    return {
      video,
      audio,
      problem: {
        title: "Chrome can't play this file's picture",
        body: `The video is ${videoName(v)}, which Chrome on this computer can't decode.`,
        canPlaySilently: false,
      },
    };
  }
  if (!audio && a) {
    const other = info.audio.slice(1).find((x) => can(AUDIO_TYPES[x.codec]));
    return {
      video,
      audio,
      problem: {
        title: "Chrome can't play this file's sound",
        body:
          `The audio is ${audioName(a)}, which Chrome doesn't support. The picture plays fine, without sound.` +
          (other ? ` The file also has ${audioName(other)} audio, but Chrome can only play the first track.` : ''),
        canPlaySilently: true,
      },
    };
  }
  return { video, audio, problem: null };
}
