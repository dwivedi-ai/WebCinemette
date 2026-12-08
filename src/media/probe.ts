// One description of a movie file, whatever its container: what's inside and how to name it to a person.

import { probeMkv, type MkvInfo, type MkvTrack } from './mkv.ts';
import { probeMp4 } from './mp4.ts';
import type { BlobReader } from './reader.ts';

export type VideoCodec = 'h264' | 'hevc' | 'av1' | 'vp9' | 'vp8' | 'mpeg4' | 'mpeg2' | 'vc1' | 'other';
export type AudioCodec = 'aac' | 'mp3' | 'opus' | 'vorbis' | 'flac' | 'pcm' | 'ac3' | 'eac3' | 'dts' | 'truehd' | 'other';

export interface VideoInfo {
  codec: VideoCodec;
  tenBit: boolean;
  width?: number;
  height?: number;
}

export interface AudioInfo {
  codec: AudioCodec;
  channels?: number;
  language: string;
}

export interface MediaInfo {
  container: 'matroska' | 'mp4' | 'unknown';
  duration: number;
  video?: VideoInfo;
  audio: AudioInfo[];
  chapters: { time: number; title: string }[];
  /** Embedded subtitle tracks (Matroska only). */
  subtitles: MkvTrack[];
  mkv?: MkvInfo;
}

export async function probe(r: BlobReader): Promise<MediaInfo> {
  const mkv = await probeMkv(r).catch(() => null);
  if (mkv) {
    const v = mkv.tracks.find((t) => t.kind === 'video');
    return {
      container: 'matroska',
      duration: mkv.duration,
      video: v ? { codec: mkvVideo(v.codecId), tenBit: hevcTenBit(v), width: v.width, height: v.height } : undefined,
      audio: mkv.tracks.filter((t) => t.kind === 'audio').map((t) => ({ codec: mkvAudio(t.codecId), channels: t.channels, language: t.language })),
      chapters: mkv.chapters,
      subtitles: mkv.tracks.filter((t) => t.kind === 'subtitle'),
      mkv,
    };
  }
  const mp4 = await probeMp4(r).catch(() => null);
  if (mp4) {
    const v = mp4.tracks.find((t) => t.kind === 'video');
    return {
      container: 'mp4',
      duration: mp4.duration,
      video: v ? { codec: mp4Video(v.codec), tenBit: false, width: v.width, height: v.height } : undefined,
      audio: mp4.tracks.filter((t) => t.kind === 'audio').map((t) => ({ codec: mp4Audio(t.codec), channels: t.channels, language: t.language })),
      chapters: [],
      subtitles: [],
    };
  }
  return { container: 'unknown', duration: 0, audio: [], chapters: [], subtitles: [] };
}

function mkvVideo(id: string): VideoCodec {
  if (id === 'V_MPEG4/ISO/AVC') return 'h264';
  if (id === 'V_MPEGH/ISO/HEVC') return 'hevc';
  if (id === 'V_AV1') return 'av1';
  if (id === 'V_VP9') return 'vp9';
  if (id === 'V_VP8') return 'vp8';
  if (id.startsWith('V_MPEG4/ISO/') || id === 'V_MS/VFW/FOURCC') return 'mpeg4';
  if (id.startsWith('V_MPEG2') || id === 'V_MPEG1') return 'mpeg2';
  return 'other';
}

function mkvAudio(id: string): AudioCodec {
  if (id.startsWith('A_AAC')) return 'aac';
  if (id === 'A_MPEG/L3' || id === 'A_MPEG/L2') return 'mp3';
  if (id === 'A_OPUS') return 'opus';
  if (id === 'A_VORBIS') return 'vorbis';
  if (id === 'A_FLAC') return 'flac';
  if (id.startsWith('A_PCM')) return 'pcm';
  if (id === 'A_AC3') return 'ac3';
  if (id === 'A_EAC3') return 'eac3';
  if (id.startsWith('A_DTS')) return 'dts';
  if (id === 'A_TRUEHD') return 'truehd';
  return 'other';
}

function mp4Video(fourcc: string): VideoCodec {
  if (fourcc === 'avc1' || fourcc === 'avc3') return 'h264';
  if (fourcc === 'hvc1' || fourcc === 'hev1') return 'hevc';
  if (fourcc === 'av01') return 'av1';
  if (fourcc === 'vp09') return 'vp9';
  if (fourcc === 'vp08') return 'vp8';
  if (fourcc === 'mp4v' || fourcc === 'xvid' || fourcc === 'divx') return 'mpeg4';
  return 'other';
}

function mp4Audio(fourcc: string): AudioCodec {
  if (fourcc === 'mp4a') return 'aac';
  if (fourcc === 'mp3' || fourcc === '.mp3') return 'mp3';
  if (fourcc === 'Opus') return 'opus';
  if (fourcc === 'fLaC') return 'flac';
  if (fourcc === 'ac-3') return 'ac3';
  if (fourcc === 'ec-3') return 'eac3';
  if (fourcc.startsWith('dts')) return 'dts';
  if (fourcc === 'mlpa') return 'truehd';
  if (fourcc === 'lpcm' || fourcc === 'sowt' || fourcc === 'twos') return 'pcm';
  return 'other';
}

/** HEVCDecoderConfigurationRecord: general_profile_idc 2 is Main 10. */
function hevcTenBit(t: MkvTrack): boolean {
  const p = t.codecPrivate;
  return !!p && p.length > 1 && (p[1]! & 0x1f) === 2;
}

// ---------- Names a person reads ----------

export function resolutionLabel(v?: VideoInfo): string {
  const w = v?.width ?? 0;
  const h = v?.height ?? 0;
  if (!w) return '';
  if (w >= 3200) return '4K';
  if (w >= 1800) return '1080p';
  if (w >= 1200) return '720p';
  return `${h}p`;
}

export function channelsLabel(n?: number): string {
  if (!n) return '';
  if (n === 1) return 'Mono';
  if (n === 2) return 'Stereo';
  if (n === 6) return '5.1';
  if (n === 8) return '7.1';
  return `${n} ch`;
}

const VIDEO_NAMES: Record<VideoCodec, string> = {
  h264: 'H.264', hevc: 'HEVC', av1: 'AV1', vp9: 'VP9', vp8: 'VP8',
  mpeg4: 'MPEG-4 Part 2 (Xvid/DivX)', mpeg2: 'MPEG-2', vc1: 'VC-1', other: 'an unknown video format',
};

const AUDIO_NAMES: Record<AudioCodec, string> = {
  aac: 'AAC', mp3: 'MP3', opus: 'Opus', vorbis: 'Vorbis', flac: 'FLAC', pcm: 'PCM',
  ac3: 'Dolby Digital (AC3)', eac3: 'Dolby Digital Plus (E-AC3)', dts: 'DTS', truehd: 'Dolby TrueHD',
  other: 'an unknown audio format',
};

export function videoName(v: VideoInfo): string {
  return VIDEO_NAMES[v.codec] + (v.codec === 'hevc' && v.tenBit ? ' 10-bit' : '');
}

export function audioName(a: AudioInfo): string {
  return AUDIO_NAMES[a.codec];
}
