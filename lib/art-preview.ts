import sharp from "sharp";
import { previewSizes, renderSvg, type CanvasDetail, type PreviewSize } from "./art";
import { describeError } from "./log";
import { readCanvas, readCanvasPreview, storeCanvasPreview } from "./rooms";

type Credentials = Parameters<typeof readCanvas>[1];

const previews = new Map<string, Promise<Buffer>>();
const maxPreviews = 24;
const keyOf = (canvas: { agentId: string; revision: number }, kind: PreviewSize) => `${canvas.agentId}:${canvas.revision}:${kind}`;

function remember(key: string, image: Promise<Buffer>) {
  previews.set(key, image);
  if (previews.size > maxPreviews) {
    const oldest = previews.keys().next().value;
    if (oldest !== undefined) previews.delete(oldest);
  }
  void image.catch(() => {
    if (previews.get(key) === image) previews.delete(key);
  });
}

function render(canvas: CanvasDetail, kind: PreviewSize) {
  const size = previewSizes[kind];
  const svg = renderSvg(canvas.batches.flatMap((batch) => batch.ops), { size, preview: true });
  return sharp(Buffer.from(svg)).webp({ quality: 90, effort: 2 }).toBuffer();
}

/**
 * The preview of a canvas's current revision. It comes from this instance's memory, then from the
 * database, and only on a miss loads the full drawing history and renders it, once per revision.
 * Reading the preview authenticates the caller the same way reading the canvas does.
 */
export async function canvasPreview(id: string, credentials: Credentials, target: string, kind: PreviewSize) {
  const { summary, image: stored } = await readCanvasPreview(id, credentials, target, kind,
    (canvas) => previews.has(keyOf(canvas, kind)));
  const held = previews.get(keyOf(summary, kind));
  if (held) return { image: await held, revision: summary.revision };
  if (stored) {
    remember(keyOf(summary, kind), Promise.resolve(stored));
    return { image: stored, revision: summary.revision };
  }

  const detail = await readCanvas(id, credentials, target);
  const key = keyOf(detail, kind);
  const existing = previews.get(key);
  if (existing) return { image: await existing, revision: detail.revision };
  const pending = render(detail, kind);
  remember(key, pending);
  const image = await pending;
  try {
    await storeCanvasPreview(detail.agentId, kind, detail.revision, image);
  } catch (error) {
    // The preview still reaches the viewer; the next instance renders it again.
    console.error("Could not save the canvas preview", describeError(error));
  }
  return { image, revision: detail.revision };
}
