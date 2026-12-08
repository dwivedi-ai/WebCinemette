// Stills from the films themselves: a poster frame for the library, and the frame where you stopped.

const POSTER_WIDTH = 640;

/** Draws the video's current frame to a JPEG, or null if the frame is too dark to recognise. */
export async function captureFrame(video: HTMLVideoElement, width = POSTER_WIDTH, minLuma = 0): Promise<Blob | null> {
  if (!video.videoWidth || !video.videoHeight) return null;
  const height = Math.round((width / video.videoWidth) * video.videoHeight);
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext('2d', { willReadFrequently: minLuma > 0 })!;
  ctx.drawImage(video, 0, 0, width, height);
  if (minLuma > 0 && meanLuma(ctx, width, height) < minLuma) return null;
  return new Promise((resolve) => canvas.toBlob(resolve, 'image/jpeg', 0.82));
}

function meanLuma(ctx: CanvasRenderingContext2D, w: number, h: number): number {
  const { data } = ctx.getImageData(0, 0, w, h);
  let sum = 0;
  let n = 0;
  for (let i = 0; i < data.length; i += 4 * 16) {
    sum += 0.2126 * data[i]! + 0.7152 * data[i + 1]! + 0.0722 * data[i + 2]!;
    n++;
  }
  return sum / n;
}

/**
 * A recognisable still from inside the film: tries a few points past the opening titles and keeps the
 * first one bright enough to read. Uses a muted, detached video element; nothing is shown or heard.
 */
export async function posterFrame(file: File, signal?: AbortSignal): Promise<Blob | null> {
  const video = document.createElement('video');
  video.muted = true;
  // Only metadata up front; each seek then reads just the bytes around its frame, not the film ahead of it.
  video.preload = 'metadata';
  const url = URL.createObjectURL(file);
  const done = () => {
    video.removeAttribute('src');
    video.load();
    URL.revokeObjectURL(url);
  };
  try {
    video.src = url;
    await once(video, 'loadedmetadata', 10000, signal);
    const d = video.duration;
    if (!Number.isFinite(d) || d <= 0) return null;
    for (const at of [0.18, 0.32, 0.46, 0.6]) {
      if (signal?.aborted) return null;
      video.currentTime = d * at;
      await once(video, 'seeked', 10000, signal);
      const blob = await captureFrame(video, POSTER_WIDTH, 38);
      if (blob) return blob;
    }
    return signal?.aborted ? null : captureFrame(video);
  } catch {
    return null;
  } finally {
    done();
  }
}

/** Waits for a media event; rejects on a media error, a timeout, or the moment `signal` aborts. */
function once(el: HTMLMediaElement, event: string, timeout: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) return reject(new Error('aborted'));
    const timer = setTimeout(() => cleanup(new Error(`timed out waiting for ${event}`)), timeout);
    const ok = () => cleanup();
    const fail = () => cleanup(new Error(el.error?.message || 'media error'));
    const abort = () => cleanup(new Error('aborted'));
    function cleanup(err?: Error) {
      clearTimeout(timer);
      el.removeEventListener(event, ok);
      el.removeEventListener('error', fail);
      signal?.removeEventListener('abort', abort);
      if (err) reject(err);
      else resolve();
    }
    el.addEventListener(event, ok);
    el.addEventListener('error', fail);
    signal?.addEventListener('abort', abort);
  });
}
