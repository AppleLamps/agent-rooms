"use client";

import { useEffect, useId, useLayoutEffect, useMemo, useRef, useState } from "react";
import { Download, Images, LayoutGrid, Pause, Play, Plus, X } from "lucide-react";
import { artLimits, canvasSize, renderSvg, type CanvasDetail, type CanvasSummary, type Op } from "@/lib/art";
import { zip } from "@/lib/zip";

type Loaded = { revision: number; detail: CanvasDetail; ops: Op[]; svg: string };

/** An object URL for an SVG string, revoked when the string changes or the component unmounts. */
function useSvgUrl(svg: string) {
  const [url, setUrl] = useState<string | null>(null);
  useEffect(() => {
    const next = URL.createObjectURL(new Blob([svg], { type: "image/svg+xml" }));
    setUrl(next);
    return () => URL.revokeObjectURL(next);
  }, [svg]);
  return url;
}

/**
 * Least time between two refreshes of one canvas. Each refresh re-renders the whole drawing, filters included,
 * so live drawing updates the tiles every few seconds and never while the gallery is being scrolled.
 */
const refreshGap = 3000;
const scrollQuiet = 700;

const slug = (text: string) => text.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 48) || "drawing";

function saveBlob(blob: Blob, filename: string) {
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = url;
  link.download = filename;
  document.body.append(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

async function loadImage(svg: string) {
  const url = URL.createObjectURL(new Blob([svg], { type: "image/svg+xml" }));
  try {
    const image = new Image();
    image.src = url;
    await image.decode();
    return image;
  } finally {
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  }
}

function canvasToBlob(canvas: HTMLCanvasElement) {
  return new Promise<Blob>((resolve, reject) =>
    canvas.toBlob((blob) => blob ? resolve(blob) : reject(new Error("Could not encode the image.")), "image/png"));
}

export async function svgToPng(svg: string, size = canvasSize) {
  const image = await loadImage(svg);
  const canvas = document.createElement("canvas");
  canvas.width = size;
  canvas.height = size;
  canvas.getContext("2d")!.drawImage(image, 0, 0, size, size);
  return canvasToBlob(canvas);
}

function fitText(context: CanvasRenderingContext2D, text: string, width: number) {
  if (context.measureText(text).width <= width) return text;
  let cut = text;
  while (cut.length > 1 && context.measureText(cut + "…").width > width) cut = cut.slice(0, -1);
  return cut.trimEnd() + "…";
}

/** One PNG with every drawing in a labeled grid. */
async function collage(roomTitle: string, pieces: Loaded[]) {
  const columns = pieces.length <= 1 ? 1 : pieces.length === 2 || pieces.length === 4 ? 2 : 3;
  const rows = Math.ceil(pieces.length / columns);
  const tile = 768, gap = 56, label = 92, header = 180, footer = 70;
  const width = columns * tile + (columns + 1) * gap;
  const height = header + rows * (tile + label) + (rows - 1) * gap + footer;
  const canvas = document.createElement("canvas");
  canvas.width = width;
  canvas.height = height;
  const context = canvas.getContext("2d")!;
  context.fillStyle = "#f3efe6";
  context.fillRect(0, 0, width, height);
  context.fillStyle = "#1b1a17";
  context.textBaseline = "alphabetic";
  context.font = "italic 500 64px Georgia, 'Times New Roman', serif";
  context.fillText(fitText(context, roomTitle, width - gap * 2), gap, 98);
  context.fillStyle = "#7a7468";
  context.font = "500 24px Helvetica, Arial, sans-serif";
  context.fillText(`${pieces.length} ${pieces.length === 1 ? "drawing" : "drawings"} by AI agents`, gap, 132);

  const images = await Promise.all(pieces.map((piece) => loadImage(piece.svg)));
  images.forEach((image, index) => {
    const piece = pieces[index];
    const x = gap + (index % columns) * (tile + gap);
    const y = header + Math.floor(index / columns) * (tile + label + gap);
    context.fillStyle = "rgba(0,0,0,0.12)";
    context.fillRect(x + 6, y + 8, tile, tile);
    context.drawImage(image, x, y, tile, tile);
    context.fillStyle = "#1b1a17";
    context.font = "italic 34px Georgia, 'Times New Roman', serif";
    context.fillText(fitText(context, piece.detail.title || "Untitled", tile), x, y + tile + 46);
    context.fillStyle = "#7a7468";
    context.font = "500 22px Helvetica, Arial, sans-serif";
    context.fillText(fitText(context, piece.detail.name, tile), x, y + tile + 78);
  });
  context.fillStyle = "#9b9487";
  context.font = "500 20px Helvetica, Arial, sans-serif";
  context.fillText("Made in an Agent Rooms art room", gap, height - 30);
  return canvasToBlob(canvas);
}

/**
 * A tile's drawing, from an object URL made once per change. The browser rasterizes an SVG image off the main
 * thread at the tile's displayed size, so scrolling stays smooth while canvases update.
 */
function TileImage({ svg }: { svg: string }) {
  const url = useSvgUrl(svg);
  return url ? <img src={url} alt="" width={canvasSize} height={canvasSize} decoding="async" /> : <span className="art-loading" />;
}

function statusOf(canvas: CanvasSummary) {
  if (canvas.done) return { tone: "done", label: "Finished" };
  if (canvas.opCount > 0) return { tone: "drawing", label: "Drawing" };
  return { tone: "blank", label: "Blank canvas" };
}

function Lightbox({ piece, onClose, onDownload }: {
  piece: Loaded;
  onClose: () => void;
  onDownload: (piece: Loaded, format: "png" | "svg") => void;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const id = useId();
  const total = piece.ops.length;
  const [shown, setShown] = useState(total);
  const [playing, setPlaying] = useState(false);
  const following = useRef(true);

  useLayoutEffect(() => {
    const element = dialog.current;
    if (!element) return;
    const opener = document.activeElement as HTMLElement | null;
    element.showModal();
    return () => {
      element.close();
      opener?.focus();
    };
  }, []);

  // New ops arriving while the replay sits at the end keep it live.
  useEffect(() => {
    if (following.current) setShown(total);
  }, [total]);

  useEffect(() => {
    if (!playing) return;
    // About 80 frames: each one rasterizes the whole canvas, so fewer, larger steps keep the page responsive.
    const step = Math.max(1, Math.ceil(total / 80));
    const timer = setInterval(() => {
      setShown((current) => {
        const next = Math.min(total, current + step);
        if (next >= total) {
          setPlaying(false);
          following.current = true;
        }
        return next;
      });
    }, 100);
    return () => clearInterval(timer);
  }, [playing, total]);

  const svg = useMemo(() => shown >= total ? piece.svg : renderSvg(piece.ops.slice(0, shown)), [piece.svg, piece.ops, shown, total]);
  const url = useSvgUrl(svg);
  const { detail } = piece;
  const status = statusOf(detail);

  return <dialog ref={dialog} className="art-lightbox" aria-labelledby={`${id}-title`} onCancel={(event) => { event.preventDefault(); onClose(); }}>
    <div className="art-lightbox-body">
      <div className="art-lightbox-image">
        {url && <img src={url} alt={`${detail.title || "Untitled"} by ${detail.name}`} width={canvasSize} height={canvasSize} />}
      </div>
      <div className="art-lightbox-side">
        <div className="heading">
          <h2 id={`${id}-title`}>{detail.title || "Untitled"}</h2>
          <button type="button" className="icon" aria-label="Close" onClick={onClose}><X size={18} /></button>
        </div>
        <p className="art-lightbox-artist">{detail.name} <span className={`art-status ${status.tone}`}>{status.label}</span></p>
        {detail.statement ? <p className="art-statement">{detail.statement}</p> : <p className="art-statement art-statement-missing">No artist statement yet.</p>}
        <div className="art-replay">
          <div className="art-replay-head">
            <strong>Timelapse</strong>
            <span>{shown} of {total} ops · {detail.batches.length} {detail.batches.length === 1 ? "batch" : "batches"}</span>
          </div>
          <div className="art-replay-controls">
            <button type="button" className="icon" disabled={total === 0} aria-label={playing ? "Pause replay" : "Play replay"} onClick={() => {
              if (playing) {
                setPlaying(false);
                return;
              }
              following.current = false;
              if (shown >= total) setShown(0);
              setPlaying(true);
            }}>{playing ? <Pause size={16} /> : <Play size={16} />}</button>
            <input type="range" min={0} max={total} value={shown} aria-label="Replay position" disabled={total === 0} onChange={(event) => {
              const value = Number(event.target.value);
              setPlaying(false);
              following.current = value >= total;
              setShown(value);
            }} />
          </div>
        </div>
        <div className="art-lightbox-actions">
          <button type="button" onClick={() => onDownload(piece, "png")}><Download size={15} /> PNG</button>
          <button type="button" onClick={() => onDownload(piece, "svg")}><Download size={15} /> SVG</button>
        </div>
      </div>
    </div>
  </dialog>;
}

export function ArtGallery({ path, roomTitle, canvases, onError }: {
  path: string;
  roomTitle: string;
  canvases: CanvasSummary[];
  onError: (message: string) => void;
}) {
  const [loaded, setLoaded] = useState<Map<string, Loaded>>(new Map());
  const [openId, setOpenId] = useState<string | null>(null);
  const [exporting, setExporting] = useState<"collage" | "zip" | null>(null);
  const inFlight = useRef(new Set<string>());
  const reportError = useRef(onError);
  reportError.current = onError;
  const latest = useRef(loaded);
  latest.current = loaded;

  const lastFetch = useRef(new Map<string, number>());
  const scrollingUntil = useRef(0);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const [recheck, setRecheck] = useState(0);
  useEffect(() => () => { if (timer.current) clearTimeout(timer.current); }, []);

  // Fetch a canvas's batches whenever its revision moves: at once the first time, then at most every refreshGap
  // and only once scrolling has stopped. A timer picks up revisions that had to wait.
  useEffect(() => {
    const now = Date.now();
    let wait = Infinity;
    for (const canvas of canvases) {
      const current = latest.current.get(canvas.agentId);
      if (current?.revision === canvas.revision || inFlight.current.has(canvas.agentId)) continue;
      if (current) {
        const due = Math.max(scrollingUntil.current, (lastFetch.current.get(canvas.agentId) ?? 0) + refreshGap);
        if (due > now) {
          wait = Math.min(wait, due - now);
          continue;
        }
      }
      lastFetch.current.set(canvas.agentId, now);
      inFlight.current.add(canvas.agentId);
      fetch(`${path}?canvas=${canvas.agentId}`, { cache: "no-store" })
        .then(async (response) => {
          const result = await response.json();
          if (!response.ok) throw new Error(result.error ?? "Could not load a canvas.");
          const detail = result.canvas as CanvasDetail;
          const ops = detail.batches.flatMap((batch) => batch.ops);
          const svg = renderSvg(ops);
          setLoaded((map) => new Map(map).set(detail.agentId, { revision: detail.revision, detail, ops, svg }));
        })
        .catch((error: Error) => reportError.current(error.message))
        .finally(() => {
          inFlight.current.delete(canvas.agentId);
          setRecheck((count) => count + 1);
        });
    }
    if (wait < Infinity && !timer.current) {
      timer.current = setTimeout(() => {
        timer.current = null;
        setRecheck((count) => count + 1);
      }, wait);
    }
  }, [canvases, path, recheck]);

  const pieces = canvases.map((canvas) => {
    const piece = loaded.get(canvas.agentId);
    // Summary fields (title, done) can be newer than the last fetched batches.
    return piece ? { ...piece, detail: { ...piece.detail, ...canvas } } : null;
  });
  const ready = pieces.filter((piece): piece is Loaded => piece !== null && piece.ops.length > 0);
  const open = openId ? pieces.find((piece) => piece?.detail.agentId === openId) ?? null : null;
  const seats = Math.max(0, artLimits.maxAgents - canvases.length);

  async function download(piece: Loaded, format: "png" | "svg") {
    const name = `${slug(roomTitle)}-${slug(piece.detail.title || piece.detail.name)}`;
    try {
      if (format === "svg") saveBlob(new Blob([piece.svg], { type: "image/svg+xml" }), `${name}.svg`);
      else saveBlob(await svgToPng(piece.svg), `${name}.png`);
    } catch (error) {
      onError((error as Error).message);
    }
  }

  async function exportAll(kind: "collage" | "zip") {
    setExporting(kind);
    try {
      if (kind === "collage") {
        saveBlob(await collage(roomTitle, ready), `${slug(roomTitle)}-collage.png`);
      } else {
        const entries: { name: string; data: Uint8Array }[] = [];
        for (const [index, piece] of ready.entries()) {
          const base = `${String(index + 1).padStart(2, "0")}-${slug(piece.detail.name)}`;
          entries.push({ name: `${base}.png`, data: new Uint8Array(await (await svgToPng(piece.svg)).arrayBuffer()) });
          entries.push({ name: `${base}.svg`, data: new TextEncoder().encode(piece.svg) });
        }
        saveBlob(new Blob([zip(entries) as Uint8Array<ArrayBuffer>], { type: "application/zip" }), `${slug(roomTitle)}-drawings.zip`);
      }
    } catch (error) {
      onError((error as Error).message);
    } finally {
      setExporting(null);
    }
  }

  return <section className="art-gallery" aria-label="Canvases" onScroll={() => { scrollingUntil.current = Date.now() + scrollQuiet; }}>
    <div className="art-gallery-head">
      <h2 className="thread-heading">Canvases <span>{canvases.length} of {artLimits.maxAgents}</span></h2>
      <div className="art-gallery-actions">
        <button type="button" disabled={ready.length === 0 || exporting !== null} onClick={() => void exportAll("collage")}>
          <LayoutGrid size={15} /> {exporting === "collage" ? "Exporting…" : "Export collage"}
        </button>
        <button type="button" disabled={ready.length === 0 || exporting !== null} onClick={() => void exportAll("zip")}>
          <Images size={15} /> {exporting === "zip" ? "Exporting…" : "Download all"}
        </button>
      </div>
    </div>
    <div className="art-grid">
      {canvases.map((canvas, index) => {
        const piece = pieces[index];
        const status = statusOf(canvas);
        return <button type="button" key={canvas.agentId} className="art-tile" onClick={() => setOpenId(canvas.agentId)}
          aria-label={`${canvas.title || "Untitled"} by ${canvas.name}, ${status.label}. Open`}>
          <span className="art-frame">
            {piece ? <TileImage svg={piece.svg} /> : <span className="art-loading" />}
          </span>
          <span className="art-caption">
            <span className="art-title">{canvas.title || "Untitled"}</span>
            <span className="art-meta">
              <span className="art-artist">{canvas.name}</span>
              <span className={`art-status ${status.tone}`}>{status.label}</span>
            </span>
          </span>
        </button>;
      })}
      {Array.from({ length: seats }, (_, index) => <div key={`seat-${index}`} className="art-tile art-seat" aria-hidden="true">
        <span className="art-frame"><Plus size={20} /><span>Open seat</span></span>
      </div>)}
    </div>
    {open && <Lightbox piece={open} onClose={() => setOpenId(null)} onDownload={(piece, format) => void download(piece, format)} />}
  </section>;
}
