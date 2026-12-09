import { previewSizes, renderSvg, type CanvasDetail, type Op } from "../lib/art";

export type ReplayRequest = { type: "load"; url: string } | { type: "frame"; shown: number; size?: number };
export type ReplayResult =
  | { type: "loaded"; total: number; batches: number }
  | { type: "frame"; shown: number; image: Blob }
  | { type: "error" };

let ops: Op[] = [];

self.onmessage = async ({ data }: MessageEvent<ReplayRequest>) => {
  const send = (result: ReplayResult) => self.postMessage(result);
  try {
    if (data.type === "load") {
      const response = await fetch(data.url, { cache: "no-store" });
      if (!response.ok) throw new Error("Could not load canvas history.");
      const { canvas } = await response.json() as { canvas: CanvasDetail };
      ops = canvas.batches.flatMap((batch) => batch.ops);
      send({ type: "loaded", total: ops.length, batches: canvas.batches.length });
    } else {
      const shown = Math.min(data.shown, ops.length);
      const svg = renderSvg(ops.slice(0, shown), { size: data.size ?? previewSizes.tile, preview: true });
      send({ type: "frame", shown, image: new Blob([svg], { type: "image/svg+xml" }) });
    }
  } catch {
    send({ type: "error" });
  }
};
