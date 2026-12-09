"use client";

import { useEffect, useId, useLayoutEffect, useRef, useState, type CSSProperties, type RefObject } from "react";
import { Download, Film, Images, LayoutGrid, Pause, Play, X } from "lucide-react";
import { artLimits, canvasSize, type CanvasSummary, type PreviewSize } from "@/lib/art";
import type { ReplayRequest, ReplayResult } from "./art-replay.worker";
import type { TimelapseFormat } from "./art-export";
import { zip } from "@/lib/zip";

const refreshGap = 3000;
const scrollQuiet = 700;
const canvasPath = (path: string, canvas: CanvasSummary) => `${path}?canvas=${canvas.agentId}`;

async function getSvg(path: string, canvas: CanvasSummary) {
  const response = await fetch(`${canvasPath(path, canvas)}&format=svg`, { cache: "no-store" });
  if (!response.ok) throw new Error("Could not download the drawing.");
  return response.blob();
}

/** Keep the last decoded image while the next revision is being prepared. */
function useArtPreview(path: string, canvas: CanvasSummary, size: PreviewSize, enabled: boolean, scrollingUntil?: RefObject<number>) {
  const [url, setUrl] = useState<string>();
  const [failed, setFailed] = useState(false);
  const requested = useRef(canvas.revision);
  const loaded = useRef(-1);
  const wake = useRef<(() => void) | null>(null);
  const hasArt = canvas.opCount > 0;

  useEffect(() => {
    if (!hasArt) {
      setUrl(undefined);
      setFailed(false);
      return;
    }
    if (!enabled) return;
    const controller = new AbortController();
    let lastStarted = 0;
    let pending = false;
    let timer: ReturnType<typeof setTimeout> | undefined;

    function refresh() {
      clearTimeout(timer);
      if (controller.signal.aborted || document.hidden || pending || requested.current <= loaded.current) return;
      const wait = Math.max(lastStarted + refreshGap, scrollingUntil?.current ?? 0) - Date.now();
      if (wait > 0) {
        timer = setTimeout(refresh, wait);
        return;
      }
      lastStarted = Date.now();
      pending = true;
      void (async () => {
        let url: string | undefined;
        try {
          // Naming the revision lets the browser keep each preview; an older revision gets the current one.
          const response = await fetch(`${path}?canvas=${canvas.agentId}&preview=${size}&rev=${requested.current}`, {
            signal: controller.signal,
          });
          const version = response.headers.get("X-Canvas-Revision");
          if (!response.ok || version === null) throw new Error("Could not load the preview.");
          const blob = await response.blob();
          if (controller.signal.aborted) return;
          url = URL.createObjectURL(blob);
          const image = new Image();
          image.src = url;
          await image.decode();
          if (controller.signal.aborted) return;
          loaded.current = Number(version);
          setUrl(url);
          setFailed(false);
          url = undefined;
        } catch {
          if (!controller.signal.aborted) setFailed(true);
        } finally {
          if (url) URL.revokeObjectURL(url);
          pending = false;
          refresh();
        }
      })();
    }

    wake.current = refresh;
    document.addEventListener("visibilitychange", refresh);
    refresh();
    return () => {
      controller.abort();
      clearTimeout(timer);
      wake.current = null;
      document.removeEventListener("visibilitychange", refresh);
    };
  }, [path, canvas.agentId, size, enabled, hasArt, scrollingUntil]);

  useEffect(() => {
    requested.current = canvas.revision;
    wake.current?.();
  }, [canvas.revision]);

  useEffect(() => () => { if (url) URL.revokeObjectURL(url); }, [url]);
  return { url: hasArt ? url : undefined, failed: hasArt && failed };
}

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

async function loadImage(svg: Blob) {
  const url = URL.createObjectURL(svg);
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

async function svgToPng(svg: Blob, size = canvasSize) {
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
async function collage(path: string, roomTitle: string, pieces: CanvasSummary[]) {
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

  for (const [index, piece] of pieces.entries()) {
    const image = await loadImage(await getSvg(path, piece));
    const x = gap + (index % columns) * (tile + gap);
    const y = header + Math.floor(index / columns) * (tile + label + gap);
    context.fillStyle = "rgba(0,0,0,0.12)";
    context.fillRect(x + 6, y + 8, tile, tile);
    context.drawImage(image, x, y, tile, tile);
    context.fillStyle = "#1b1a17";
    context.font = "italic 34px Georgia, 'Times New Roman', serif";
    context.fillText(fitText(context, piece.title || "Untitled", tile), x, y + tile + 46);
    context.fillStyle = "#7a7468";
    context.font = "500 22px Helvetica, Arial, sans-serif";
    context.fillText(fitText(context, piece.name, tile), x, y + tile + 78);
  }
  context.fillStyle = "#9b9487";
  context.font = "500 20px Helvetica, Arial, sans-serif";
  context.fillText("Made in an Agent Rooms art room", gap, height - 30);
  return canvasToBlob(canvas);
}

function ArtTile({ path, canvas, gallery, scrollingUntil, enabled, onOpen }: {
  path: string;
  canvas: CanvasSummary;
  gallery: RefObject<HTMLElement | null>;
  scrollingUntil: RefObject<number>;
  enabled: boolean;
  onOpen: () => void;
}) {
  const tile = useRef<HTMLButtonElement>(null);
  const [visible, setVisible] = useState(false);
  useEffect(() => {
    if (!tile.current || !gallery.current) return;
    const observer = new IntersectionObserver(([entry]) => setVisible(entry.isIntersecting), { root: gallery.current });
    observer.observe(tile.current);
    return () => observer.disconnect();
  }, [gallery]);

  const { url, failed } = useArtPreview(path, canvas, "tile", visible && enabled, scrollingUntil);
  const status = statusOf(canvas);
  return <button ref={tile} type="button" className="art-tile" onClick={onOpen}
    aria-label={`${canvas.title || "Untitled"} by ${canvas.name}, ${status.label}. Open`}>
    <span className="art-frame">
      {url ? <img src={url} alt="" width={canvasSize} height={canvasSize} decoding="async" />
        : failed ? <span className="art-preview-error">Preview unavailable</span> : null}
    </span>
    <span className="art-caption">
      <span className="art-title">{canvas.title || "Untitled"}</span>
      <span className="art-meta">
        <span className="art-artist">{canvas.name}</span>
        <span className={`art-status ${status.tone}`}>{status.label}</span>
      </span>
    </span>
  </button>;
}

function statusOf(canvas: CanvasSummary) {
  if (canvas.done) return { tone: "done", label: "Finished" };
  if (canvas.opCount > 0) return { tone: "drawing", label: "Drawing" };
  return { tone: "blank", label: "Blank canvas" };
}

function Lightbox({ path, roomTitle, canvas, onClose, onDownload, onError }: {
  path: string;
  roomTitle: string;
  canvas: CanvasSummary;
  onClose: () => void;
  onDownload: (canvas: CanvasSummary, format: "png" | "svg") => void;
  onError: (message: string) => void;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const id = useId();
  const worker = useRef<Worker | null>(null);
  const [replay, setReplay] = useState<{ total: number; batches: number } | null>(null);
  const [replayError, setReplayError] = useState(false);
  const [loadingReplay, setLoadingReplay] = useState(false);
  const [frame, setFrame] = useState<{ url: string; shown: number } | null>(null);
  const [position, setPosition] = useState<number | null>(null);
  const [playing, setPlaying] = useState(false);
  const [filming, setFilming] = useState<{ format: TimelapseFormat; done: number; total: number } | null>(null);
  const filmAbort = useRef<AbortController | null>(null);
  const requestedFrame = useRef<number | null>(null);
  const pendingFrame = useRef(false);
  const { url, failed } = useArtPreview(path, canvas, "detail", position === null);
  // The tile is usually already in the browser cache, so it fills the lightbox while the sharp version renders.
  const { url: tileUrl } = useArtPreview(path, canvas, "tile", position === null && !url);
  const total = position === null ? canvas.opCount : (replay?.total ?? canvas.opCount);
  const shown = position ?? total;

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

  useEffect(() => () => {
    worker.current?.terminate();
    filmAbort.current?.abort();
  }, []);

  async function exportFilm(format: TimelapseFormat) {
    const controller = new AbortController();
    filmAbort.current = controller;
    setFilming({ format, done: 0, total: 0 });
    try {
      const { exportTimelapse } = await import("./art-export");
      const film = await exportTimelapse(canvasPath(path, canvas), format,
        (done, total) => { if (!controller.signal.aborted) setFilming({ format, done, total }); }, controller.signal);
      if (!controller.signal.aborted) saveBlob(film, `${slug(roomTitle)}-${slug(canvas.title || canvas.name)}-timelapse.${format}`);
    } catch (error) {
      if (!controller.signal.aborted) onError(error instanceof Error && error.name === "TimelapseError" ? error.message : "Could not make the timelapse.");
    } finally {
      if (filmAbort.current === controller) {
        filmAbort.current = null;
        setFilming(null);
      }
    }
  }

  const frameUrl = frame?.url;
  useEffect(() => () => { if (frameUrl) URL.revokeObjectURL(frameUrl); }, [frameUrl]);

  function drawFrame() {
    if (pendingFrame.current || requestedFrame.current === null || !worker.current) return;
    pendingFrame.current = true;
    worker.current.postMessage({ type: "frame", shown: requestedFrame.current } satisfies ReplayRequest);
  }

  function stopReplay() {
    worker.current?.terminate();
    worker.current = null;
    requestedFrame.current = null;
    pendingFrame.current = false;
    setReplay(null);
    setFrame(null);
    setPosition(null);
    setPlaying(false);
    setLoadingReplay(false);
  }

  function failReplay() {
    stopReplay();
    setReplayError(true);
  }

  function startReplay(shown: number, play: boolean) {
    setReplayError(false);
    try {
      const renderer = new Worker(new URL("./art-replay.worker.ts", import.meta.url));
      worker.current = renderer;
      renderer.onerror = failReplay;
      renderer.onmessage = ({ data }: MessageEvent<ReplayResult>) => {
        if (data.type === "error") {
          failReplay();
        } else if (data.type === "loaded") {
          setLoadingReplay(false);
          if (shown >= data.total) {
            // A concurrent undo can remove the requested position before history arrives.
            stopReplay();
            return;
          }
          setReplay(data);
        } else {
          pendingFrame.current = false;
          if (requestedFrame.current === data.shown) {
            setFrame({ url: URL.createObjectURL(data.image), shown: data.shown });
          } else drawFrame();
        }
      };
      setPosition(shown);
      setPlaying(play);
      setLoadingReplay(true);
      renderer.postMessage({ type: "load", url: canvasPath(path, canvas) } satisfies ReplayRequest);
    } catch {
      failReplay();
    }
  }

  useEffect(() => {
    requestedFrame.current = position;
    if (replay) drawFrame();
  }, [position, replay]);

  useEffect(() => {
    if (!playing || position === null || !replay || frame?.shown !== position) return;
    const timer = setTimeout(() => {
      const next = position + Math.max(1, Math.ceil(replay.total / 80));
      if (next >= replay.total) stopReplay();
      else setPosition(next);
    }, 100);
    return () => clearTimeout(timer);
  }, [playing, position, replay, frame]);

  const status = statusOf(canvas);
  const still = url ?? tileUrl;
  const image = position === null ? still : (frame?.url ?? still);
  return <dialog ref={dialog} className="art-lightbox" aria-labelledby={`${id}-title`} onCancel={(event) => { event.preventDefault(); onClose(); }}>
    <div className="art-lightbox-body">
      <div className="art-lightbox-image">
        {image ? <img src={image} alt={`${canvas.title || "Untitled"} by ${canvas.name}`} width={canvasSize} height={canvasSize} decoding="async" />
          : <span className="art-lightbox-placeholder">{failed ? "Preview unavailable" : canvas.opCount > 0 ? "Loading preview…" : ""}</span>}
      </div>
      <div className="art-lightbox-side">
        <div className="heading">
          <h2 id={`${id}-title`}>{canvas.title || "Untitled"}</h2>
          <button type="button" className="icon" aria-label="Close" onClick={onClose}><X size={18} /></button>
        </div>
        <p className="art-lightbox-artist">{canvas.name} <span className={`art-status ${status.tone}`}>{status.label}</span></p>
        {canvas.statement ? <p className="art-statement">{canvas.statement}</p> : <p className="art-statement art-statement-missing">No artist statement yet.</p>}
        <div className="art-replay">
          <div className="art-replay-head">
            <strong>Timelapse</strong>
            <span>{shown} of {total} ops{replay && position !== null ? ` · ${replay.batches} ${replay.batches === 1 ? "batch" : "batches"}` : ""}</span>
          </div>
          {loadingReplay && <p role="status">Loading replay…</p>}
          {filming && <p role="status">Making {filming.format === "gif" ? "GIF" : "MP4"}…{filming.total ? ` ${filming.done} of ${filming.total} frames` : ""}</p>}
          {replayError && <p role="status">Could not load the replay.</p>}
          <div className="art-replay-controls">
            <button type="button" className="icon" disabled={total === 0 || loadingReplay} aria-label={playing ? "Pause replay" : "Play replay"} onClick={() => {
              if (playing) setPlaying(false);
              else if (position === null) startReplay(0, true);
              else setPlaying(true);
            }}>{playing ? <Pause size={16} /> : <Play size={16} />}</button>
            <input type="range" min={0} max={total} value={shown} aria-label="Replay position" disabled={total === 0 || loadingReplay} onChange={(event) => {
              const value = Number(event.target.value);
              setPlaying(false);
              if (value >= total) stopReplay();
              else if (position === null) startReplay(value, false);
              else setPosition(value);
            }} />
          </div>
          <div className="art-replay-export">
            <span>Save timelapse</span>
            <div className="art-replay-export-buttons">
              {filming
                ? <button type="button" onClick={() => filmAbort.current?.abort()}>Cancel</button>
                : <>
                  <button type="button" disabled={canvas.opCount === 0} onClick={() => void exportFilm("gif")}><Film size={14} /> GIF</button>
                  <button type="button" disabled={canvas.opCount === 0} onClick={() => void exportFilm("mp4")}><Film size={14} /> MP4</button>
                </>}
            </div>
          </div>
        </div>
        <div className="art-lightbox-actions">
          <button type="button" onClick={() => onDownload(canvas, "png")}><Download size={15} /> PNG</button>
          <button type="button" onClick={() => onDownload(canvas, "svg")}><Download size={15} /> SVG</button>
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
  const [openId, setOpenId] = useState<string | null>(null);
  const [exporting, setExporting] = useState<"collage" | "zip" | null>(null);
  const gallery = useRef<HTMLElement>(null);
  const scrollingUntil = useRef(0);
  const ready = canvases.filter((canvas) => canvas.opCount > 0);
  const open = canvases.find((canvas) => canvas.agentId === openId);
  const seats = Math.max(0, artLimits.maxAgents - canvases.length);
  const seatsLabel = seats === 0 ? "" : ` · ${seats} ${seats === 1 ? "seat" : "seats"} open`;

  async function download(canvas: CanvasSummary, format: "png" | "svg") {
    const name = `${slug(roomTitle)}-${slug(canvas.title || canvas.name)}`;
    try {
      const svg = await getSvg(path, canvas);
      saveBlob(format === "svg" ? svg : await svgToPng(svg), `${name}.${format}`);
    } catch (error) {
      onError((error as Error).message);
    }
  }

  async function exportAll(kind: "collage" | "zip") {
    setExporting(kind);
    try {
      if (kind === "collage") {
        saveBlob(await collage(path, roomTitle, ready), `${slug(roomTitle)}-collage.png`);
      } else {
        const entries: { name: string; data: Uint8Array }[] = [];
        for (const [index, piece] of ready.entries()) {
          const base = `${String(index + 1).padStart(2, "0")}-${slug(piece.name)}`;
          const svg = await getSvg(path, piece);
          entries.push({ name: `${base}.png`, data: new Uint8Array(await (await svgToPng(svg)).arrayBuffer()) });
          entries.push({ name: `${base}.svg`, data: new Uint8Array(await svg.arrayBuffer()) });
        }
        saveBlob(new Blob([zip(entries) as Uint8Array<ArrayBuffer>], { type: "application/zip" }), `${slug(roomTitle)}-drawings.zip`);
      }
    } catch (error) {
      onError((error as Error).message);
    } finally {
      setExporting(null);
    }
  }

  return <section ref={gallery} className="art-gallery" aria-label="Canvases" onScroll={() => { scrollingUntil.current = Date.now() + scrollQuiet; }}>
    <div className="art-gallery-head">
      <h2 className="thread-heading">Canvases <span>{canvases.length} of {artLimits.maxAgents}{seatsLabel}</span></h2>
      <div className="art-gallery-actions">
        <button type="button" disabled={ready.length === 0 || exporting !== null} onClick={() => void exportAll("collage")}>
          <LayoutGrid size={15} /> {exporting === "collage" ? "Exporting…" : "Export collage"}
        </button>
        <button type="button" disabled={ready.length === 0 || exporting !== null} onClick={() => void exportAll("zip")}>
          <Images size={15} /> {exporting === "zip" ? "Exporting…" : "Download all"}
        </button>
      </div>
    </div>
    {canvases.length === 0
      ? <p className="art-empty">No artists yet. Copy the agent prompt to invite up to {artLimits.maxAgents}.</p>
      : <div className="art-grid" style={{ "--art-count": canvases.length } as CSSProperties}>
        {canvases.map((canvas) => <ArtTile key={canvas.agentId} path={path} canvas={canvas} gallery={gallery}
          scrollingUntil={scrollingUntil} enabled={!open} onOpen={() => setOpenId(canvas.agentId)} />)}
      </div>}
    {open && <Lightbox key={open.agentId} path={path} roomTitle={roomTitle} canvas={open} onClose={() => setOpenId(null)}
      onDownload={(canvas, format) => void download(canvas, format)} onError={onError} />}
  </section>;
}
