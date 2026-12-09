import sharp from "sharp";
import { previewSizes, renderSvg, type CanvasDetail, type PreviewSize } from "./art";

const previews = new Map<string, Promise<Buffer>>();
const maxPreviews = 24;

/** Cache completed and in-progress renders for this server instance. The route authenticates before calling this. */
export function renderPreview(canvas: CanvasDetail, kind: PreviewSize) {
  const key = `${canvas.agentId}:${canvas.revision}:${kind}`;
  const existing = previews.get(key);
  if (existing) return existing;

  const size = previewSizes[kind];
  const svg = renderSvg(canvas.batches.flatMap((batch) => batch.ops), { size, preview: true });
  const pending = sharp(Buffer.from(svg)).webp({ quality: 90, effort: 2 }).toBuffer();
  previews.set(key, pending);
  if (previews.size > maxPreviews) {
    const oldest = previews.keys().next().value;
    if (oldest !== undefined) previews.delete(oldest);
  }
  void pending.catch(() => {
    if (previews.get(key) === pending) previews.delete(key);
  });
  return pending;
}
