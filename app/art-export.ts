/**
 * Turns a canvas's drawing history into a timelapse file in the browser, so exports cost no server time.
 * Frames come from the replay worker as SVG; the page rasterizes them and encodes a GIF with gifenc or an
 * MP4 with WebCodecs through mediabunny. Both libraries load only when someone exports.
 */
import type { ReplayRequest, ReplayResult } from "./art-replay.worker";

export type TimelapseFormat = "gif" | "mp4";

/** About eight seconds of drawing at ten frames a second, then a pause on the finished piece. */
export const timelapse = { frames: 80, frameMs: 100, holdMs: 2000, sizes: { gif: 480, mp4: 768 }, mp4Bitrate: 2_000_000 } as const;

export class TimelapseError extends Error {
  name = "TimelapseError";
}

/** The replay positions to film: evenly spaced op counts, always ending on the whole canvas. */
export function framePositions(total: number, frames: number = timelapse.frames) {
  if (total <= 0) return [];
  const step = Math.max(1, Math.ceil(total / frames));
  const positions: number[] = [];
  for (let shown = step; shown < total; shown += step) positions.push(shown);
  positions.push(total);
  return positions;
}

function replayWorker() {
  const worker = new Worker(new URL("./art-replay.worker.ts", import.meta.url));
  const ask = (request: ReplayRequest) => new Promise<ReplayResult>((resolve, reject) => {
    worker.onmessage = ({ data }: MessageEvent<ReplayResult>) =>
      data.type === "error" ? reject(new TimelapseError("Could not draw the timelapse.")) : resolve(data);
    worker.onerror = () => reject(new TimelapseError("Could not draw the timelapse."));
    worker.postMessage(request);
  });
  return { ask, close: () => worker.terminate() };
}

async function drawFrame(context: CanvasRenderingContext2D, svg: Blob, size: number) {
  const url = URL.createObjectURL(svg);
  try {
    const image = new Image();
    image.src = url;
    await image.decode();
    context.fillStyle = "#ffffff";
    context.fillRect(0, 0, size, size);
    context.drawImage(image, 0, 0, size, size);
  } finally {
    URL.revokeObjectURL(url);
  }
}

type Encoder = { add(index: number, last: boolean): Promise<void>; finish(): Promise<Blob> };

async function gifEncoder(context: CanvasRenderingContext2D, size: number): Promise<Encoder> {
  const { GIFEncoder, quantize, applyPalette } = await import("gifenc");
  const gif = GIFEncoder();
  return {
    async add(_index, last) {
      const { data } = context.getImageData(0, 0, size, size);
      const palette = quantize(data, 256);
      gif.writeFrame(applyPalette(data, palette), size, size, { palette, delay: last ? timelapse.holdMs : timelapse.frameMs });
    },
    async finish() {
      gif.finish();
      return new Blob([gif.bytes() as Uint8Array<ArrayBuffer>], { type: "image/gif" });
    },
  };
}

async function mp4Encoder(canvas: HTMLCanvasElement, size: number): Promise<Encoder> {
  if (typeof VideoEncoder === "undefined") {
    throw new TimelapseError("This browser can't make MP4 videos. Try GIF, or a current Chrome, Edge, Safari or Firefox.");
  }
  const { BufferTarget, CanvasSource, Mp4OutputFormat, Output, canEncodeVideo } = await import("mediabunny");
  if (!await canEncodeVideo("avc", { width: size, height: size })) {
    throw new TimelapseError("This browser can't make MP4 videos. Try GIF instead.");
  }
  const output = new Output({ format: new Mp4OutputFormat({ fastStart: "in-memory" }), target: new BufferTarget() });
  const source = new CanvasSource(canvas, { codec: "avc", bitrate: timelapse.mp4Bitrate, keyFrameInterval: 2 });
  output.addVideoTrack(source, { frameRate: 1000 / timelapse.frameMs });
  await output.start();
  let time = 0;
  return {
    async add(_index, last) {
      const duration = (last ? timelapse.holdMs : timelapse.frameMs) / 1000;
      await source.add(time, duration);
      time += duration;
    },
    async finish() {
      await output.finalize();
      const buffer = output.target.buffer;
      if (!buffer) throw new TimelapseError("Could not finish the video.");
      return new Blob([buffer], { type: "video/mp4" });
    },
  };
}

/** Film the replay of one canvas. `canvasUrl` is the owner's JSON canvas URL that the replay worker already reads. */
export async function exportTimelapse(canvasUrl: string, format: TimelapseFormat,
  onProgress: (done: number, total: number) => void, signal: AbortSignal) {
  const worker = replayWorker();
  try {
    const loaded = await worker.ask({ type: "load", url: canvasUrl });
    if (loaded.type !== "loaded" || loaded.total === 0) throw new TimelapseError("This canvas has nothing to replay yet.");
    const positions = framePositions(loaded.total);
    const size = timelapse.sizes[format];
    const canvas = document.createElement("canvas");
    canvas.width = size;
    canvas.height = size;
    const context = canvas.getContext("2d", { willReadFrequently: format === "gif" })!;
    const encoder = format === "gif" ? await gifEncoder(context, size) : await mp4Encoder(canvas, size);
    onProgress(0, positions.length);
    for (const [index, shown] of positions.entries()) {
      if (signal.aborted) throw new DOMException("Export cancelled.", "AbortError");
      const frame = await worker.ask({ type: "frame", shown, size });
      if (frame.type !== "frame") throw new TimelapseError("Could not draw the timelapse.");
      await drawFrame(context, frame.image, size);
      await encoder.add(index, index === positions.length - 1);
      onProgress(index + 1, positions.length);
    }
    return await encoder.finish();
  } finally {
    worker.close();
  }
}
