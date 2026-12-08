// Volume up to 200% and a night mode, through Web Audio. Until either is used, the video element's own
// volume does the job, so ordinary playback never depends on an audio graph.

export class Sound {
  private video: HTMLVideoElement;
  private ctx: AudioContext | null = null;
  private gain: GainNode | null = null;
  private night: { compressor: DynamicsCompressorNode; makeup: GainNode } | null = null;
  private source: MediaElementAudioSourceNode | null = null;
  private limiter: DynamicsCompressorNode | null = null;
  /** Which chain the source currently feeds (night or direct); null before the first routing. */
  private routed: boolean | null = null;
  volume = 1;
  muted = false;
  nightMode = false;

  constructor(video: HTMLVideoElement) {
    this.video = video;
  }

  /** 0..2; above 1 is a boost. */
  setVolume(v: number): void {
    this.volume = Math.max(0, Math.min(2, v));
    this.apply();
  }

  setMuted(m: boolean): void {
    this.muted = m;
    this.apply();
  }

  setNightMode(on: boolean): void {
    this.nightMode = on;
    this.apply();
  }

  /** Whether the boost and night mode are actually in effect (the audio graph is running). */
  get enhanced(): boolean {
    return !!this.ctx && this.ctx.state === 'running';
  }

  private apply() {
    const needsGraph = this.volume > 1 || this.nightMode;
    if (needsGraph && !this.ctx) this.build();
    if (!this.ctx || !this.gain) {
      this.video.volume = Math.min(1, this.volume);
      this.video.muted = this.muted;
      return;
    }
    if (this.ctx.state === 'suspended') void this.ctx.resume();
    // Once the element feeds the graph, the gain node is the only volume control.
    this.video.volume = 1;
    this.video.muted = false;
    const now = this.ctx.currentTime;
    this.gain.gain.setTargetAtTime(this.muted ? 0 : this.volume, now, 0.02);
    this.route();
  }

  private build() {
    try {
      const ctx = new AudioContext({ latencyHint: 'playback' });
      this.source = ctx.createMediaElementSource(this.video);
      this.gain = ctx.createGain();
      // A brick-wall limiter after the gain keeps a boosted explosion from clipping.
      this.limiter = ctx.createDynamicsCompressor();
      this.limiter.threshold.value = -1.5;
      this.limiter.knee.value = 0;
      this.limiter.ratio.value = 20;
      this.limiter.attack.value = 0.002;
      this.limiter.release.value = 0.12;
      // Night mode: compress the range (loud parts down), then make up the level (quiet dialogue up).
      const compressor = ctx.createDynamicsCompressor();
      compressor.threshold.value = -30;
      compressor.knee.value = 18;
      compressor.ratio.value = 5;
      compressor.attack.value = 0.006;
      compressor.release.value = 0.28;
      const makeup = ctx.createGain();
      makeup.gain.value = 2.2;
      this.night = { compressor, makeup };
      this.gain.connect(this.limiter);
      this.limiter.connect(ctx.destination);
      this.ctx = ctx;
      this.routed = null;
    } catch {
      this.ctx = null;
      this.gain = null;
    }
  }

  private route() {
    if (!this.source || !this.gain || !this.night || this.routed === this.nightMode) return;
    this.source.disconnect();
    this.night.compressor.disconnect();
    this.night.makeup.disconnect();
    if (this.nightMode) {
      this.source.connect(this.night.compressor);
      this.night.compressor.connect(this.night.makeup);
      this.night.makeup.connect(this.gain);
    } else {
      this.source.connect(this.gain);
    }
    this.routed = this.nightMode;
  }

  dispose(): void {
    void this.ctx?.close();
    this.ctx = null;
  }
}
