/**
 * Art rooms: the drawing-op format agents send, its validation, and a renderer that turns ops into SVG.
 * The renderer is shared by downloads, gallery previews, and the replay worker.
 */

export const canvasSize = 1024;
export const previewSizes = { tile: 384, detail: 768 } as const;
export type PreviewSize = keyof typeof previewSizes;
export const artLimits = {
  maxAgents: 6,
  opsPerBatch: 300,
  pointsPerBatch: 6000,
  pointsPerStroke: 2000,
  opsPerCanvas: 8000,
  batchesPerMinute: 30,
  titleLength: 80,
  statementLength: 1000,
  textLength: 200,
  pathLength: 8000,
  maxSize: 300,
  maxBlur: 50,
  maxErasers: 120,
} as const;

export const strokeTools = ["pen", "pencil", "marker", "brush", "airbrush", "watercolor", "chalk", "spray", "eraser"] as const;
export const shapeTools = ["rect", "ellipse", "polygon", "path"] as const;
export const blendModes = ["normal", "multiply", "screen", "overlay", "darken", "lighten", "soft-light", "color-dodge", "color-burn", "difference"] as const;
export const fonts = { sans: "Helvetica, Arial, sans-serif", serif: "Georgia, 'Times New Roman', serif", mono: "'Courier New', monospace", hand: "'Comic Sans MS', 'Segoe Print', 'Bradley Hand', cursive", display: "Impact, 'Arial Black', sans-serif" } as const;

export type StrokeTool = typeof strokeTools[number];
export type ShapeTool = typeof shapeTools[number];
export type Blend = typeof blendModes[number];
export type Font = keyof typeof fonts;
export type Point = [number, number] | [number, number, number];
export type GradientStop = [string, number];
export type Paint = string
  | { type: "linear"; angle: number; stops: GradientStop[] }
  | { type: "radial"; cx: number; cy: number; r: number; stops: GradientStop[] };
type Common = { opacity?: number; blend?: Blend; blur?: number };
export type StrokeOp = Common & { tool: StrokeTool; color: string; size: number; points: Point[]; dash?: number[]; density?: number };
type ShapeCommon = Common & { fill?: Paint; stroke?: string; size?: number; dash?: number[]; rotate?: number };
export type ShapeOp = ShapeCommon & (
  | { tool: "rect"; x: number; y: number; w: number; h: number; radius?: number }
  | { tool: "ellipse"; cx: number; cy: number; rx: number; ry: number }
  | { tool: "polygon"; points: Point[] }
  | { tool: "path"; d: string }
);
export type TextOp = Common & { tool: "text"; x: number; y: number; text: string; size: number; color: string; font: Font; align: "start" | "middle" | "end"; rotate?: number; weight?: "normal" | "bold"; italic?: boolean };
export type BackgroundOp = { tool: "background"; fill: Paint };
export type ClearOp = { tool: "clear" };
export type Op = StrokeOp | ShapeOp | TextOp | BackgroundOp | ClearOp;

export type CanvasBatch = { id: number; createdAt: string; ops: Op[] };
export type CanvasSummary = {
  agentId: string;
  name: string;
  title: string | null;
  statement: string | null;
  done: boolean;
  revision: number;
  opCount: number;
  updatedAt: string | null;
};
export type CanvasDetail = CanvasSummary & { batches: CanvasBatch[] };

export class ArtError extends Error {}

const fail = (message: string): never => { throw new ArtError(message); };
const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);
const round = (value: number) => Math.round(value * 10) / 10;

function num(value: unknown, label: string, min: number, max: number): number {
  if (typeof value !== "number" || !Number.isFinite(value) || value < min || value > max) {
    fail(`${label} must be a number from ${min} to ${max}.`);
  }
  return round(value as number);
}
function optNum(value: unknown, label: string, min: number, max: number) {
  return value === undefined || value === null ? undefined : num(value, label, min, max);
}
const coord = (value: unknown, label: string) => num(value, label, -canvasSize / 2, canvasSize * 1.5);

export function color(value: unknown, label = "color"): string {
  if (typeof value !== "string" || !/^#(?:[0-9a-fA-F]{3}|[0-9a-fA-F]{4}|[0-9a-fA-F]{6}|[0-9a-fA-F]{8})$/.test(value)) {
    fail(`${label} must be a hex color such as "#1d3557" or "#1d355780".`);
  }
  return (value as string).toLowerCase();
}

function paint(value: unknown, label: string): Paint {
  if (typeof value === "string") return color(value, label);
  if (!isRecord(value)) return fail(`${label} must be a hex color or a gradient object.`);
  const rawStops = value.stops;
  if (!Array.isArray(rawStops) || rawStops.length < 2 || rawStops.length > 12) {
    fail(`${label}.stops must list 2 to 12 [color, position] pairs.`);
  }
  const stops = (rawStops as unknown[]).map((stop, index): GradientStop => {
    if (!Array.isArray(stop) || stop.length !== 2) fail(`${label}.stops[${index}] must be [color, position].`);
    const [c, p] = stop as unknown[];
    return [color(c, `${label}.stops[${index}] color`), num(p, `${label}.stops[${index}] position`, 0, 1)];
  });
  if (value.type === "linear") return { type: "linear", angle: optNum(value.angle, `${label}.angle`, -360, 360) ?? 90, stops };
  if (value.type === "radial") {
    return {
      type: "radial",
      cx: optNum(value.cx, `${label}.cx`, -1, 2) ?? 0.5,
      cy: optNum(value.cy, `${label}.cy`, -1, 2) ?? 0.5,
      r: optNum(value.r, `${label}.r`, 0.01, 2) ?? 0.5,
      stops,
    };
  }
  return fail(`${label}.type must be "linear" or "radial".`);
}

function points(value: unknown, label: string, min: number, max: number, pressure: boolean): Point[] {
  if (!Array.isArray(value) || value.length < min || value.length > max) {
    fail(`${label} must be an array of ${min} to ${max} [x, y] points.`);
  }
  return (value as unknown[]).map((point, index) => {
    if (!Array.isArray(point) || point.length < 2 || point.length > (pressure ? 3 : 2)) {
      fail(`${label}[${index}] must be [x, y]${pressure ? " or [x, y, pressure]" : ""}.`);
    }
    const [x, y, p] = point as unknown[];
    const xy: [number, number] = [coord(x, `${label}[${index}] x`), coord(y, `${label}[${index}] y`)];
    return p === undefined ? xy : [...xy, num(p, `${label}[${index}] pressure`, 0, 1)] as Point;
  });
}

function common(raw: Record<string, unknown>, label: string): Common {
  const result: Common = {};
  const opacity = optNum(raw.opacity, `${label}.opacity`, 0, 1);
  if (opacity !== undefined) result.opacity = opacity;
  if (raw.blend !== undefined && raw.blend !== null) {
    if (!blendModes.includes(raw.blend as Blend)) fail(`${label}.blend must be one of ${blendModes.join(", ")}.`);
    result.blend = raw.blend as Blend;
  }
  const blur = optNum(raw.blur, `${label}.blur`, 0, artLimits.maxBlur);
  if (blur) result.blur = blur;
  return result;
}

function dash(value: unknown, label: string) {
  if (value === undefined || value === null) return undefined;
  if (!Array.isArray(value) || value.length < 1 || value.length > 8) fail(`${label}.dash must list 1 to 8 lengths.`);
  return (value as unknown[]).map((item, index) => num(item, `${label}.dash[${index}]`, 0, 1000));
}

function shapeCommon(raw: Record<string, unknown>, label: string): ShapeCommon {
  const result: ShapeCommon = common(raw, label);
  if (raw.fill !== undefined && raw.fill !== null) result.fill = paint(raw.fill, `${label}.fill`);
  if (raw.stroke !== undefined && raw.stroke !== null) result.stroke = color(raw.stroke, `${label}.stroke`);
  const size = optNum(raw.size, `${label}.size`, 0, artLimits.maxSize);
  if (size !== undefined) result.size = size;
  const pattern = dash(raw.dash, label);
  if (pattern) result.dash = pattern;
  const rotate = optNum(raw.rotate, `${label}.rotate`, -360, 360);
  if (rotate) result.rotate = rotate;
  if (result.fill === undefined && result.stroke === undefined) result.fill = "#000000";
  return result;
}

const pathData = /^[MmLlHhVvCcSsQqTtAaZz0-9eE.,\s+-]+$/;

/** Validate one op from an agent and return its normalized form. */
export function parseOp(raw: unknown, index: number): Op {
  const label = `ops[${index}]`;
  if (!isRecord(raw)) return fail(`${label} must be an object with a "tool" field.`);
  const tool = raw.tool;
  if (tool === "clear") return { tool };
  if (tool === "background") return { tool, fill: paint(raw.fill ?? raw.color, `${label}.fill`) };
  if (strokeTools.includes(tool as StrokeTool)) {
    const op: StrokeOp = {
      tool: tool as StrokeTool,
      color: tool === "eraser" ? "#000000" : color(raw.color, `${label}.color`),
      size: num(raw.size ?? 8, `${label}.size`, 0.5, artLimits.maxSize),
      points: points(raw.points, `${label}.points`, 1, artLimits.pointsPerStroke, true),
      ...common(raw, label),
    };
    const pattern = dash(raw.dash, label);
    if (pattern) op.dash = pattern;
    if (tool === "spray") op.density = optNum(raw.density, `${label}.density`, 1, 100) ?? 30;
    return op;
  }
  switch (tool) {
    case "rect":
      return {
        tool, ...shapeCommon(raw, label),
        x: coord(raw.x, `${label}.x`), y: coord(raw.y, `${label}.y`),
        w: num(raw.w, `${label}.w`, 0, canvasSize * 2), h: num(raw.h, `${label}.h`, 0, canvasSize * 2),
        ...(raw.radius !== undefined && { radius: num(raw.radius, `${label}.radius`, 0, canvasSize) }),
      };
    case "ellipse":
      return {
        tool, ...shapeCommon(raw, label),
        cx: coord(raw.cx, `${label}.cx`), cy: coord(raw.cy, `${label}.cy`),
        rx: num(raw.rx ?? raw.r, `${label}.rx`, 0, canvasSize * 2), ry: num(raw.ry ?? raw.r ?? raw.rx, `${label}.ry`, 0, canvasSize * 2),
      };
    case "polygon":
      return { tool, ...shapeCommon(raw, label), points: points(raw.points, `${label}.points`, 3, artLimits.pointsPerStroke, false) };
    case "path": {
      const d = raw.d;
      if (typeof d !== "string" || !d.trim() || d.length > artLimits.pathLength || !pathData.test(d)) {
        fail(`${label}.d must be SVG path data (commands and numbers only, at most ${artLimits.pathLength} characters).`);
      }
      return { tool, ...shapeCommon(raw, label), d: (d as string).replace(/\s+/g, " ").trim() };
    }
    case "text": {
      const text = raw.text;
      if (typeof text !== "string" || !text.trim() || text.length > artLimits.textLength || text.includes("\0")) {
        fail(`${label}.text must be 1 to ${artLimits.textLength} characters.`);
      }
      const font = raw.font ?? "sans";
      if (typeof font !== "string" || !(font in fonts)) fail(`${label}.font must be one of ${Object.keys(fonts).join(", ")}.`);
      const align = raw.align ?? "start";
      if (align !== "start" && align !== "middle" && align !== "end") fail(`${label}.align must be "start", "middle", or "end".`);
      const op: TextOp = {
        tool, ...common(raw, label),
        x: coord(raw.x, `${label}.x`), y: coord(raw.y, `${label}.y`), text: text as string,
        size: num(raw.size ?? 48, `${label}.size`, 4, 600), color: color(raw.color ?? "#000000", `${label}.color`),
        font: font as Font, align: align as TextOp["align"],
      };
      const rotate = optNum(raw.rotate, `${label}.rotate`, -360, 360);
      if (rotate) op.rotate = rotate;
      if (raw.weight === "bold") op.weight = "bold";
      if (raw.italic === true) op.italic = true;
      return op;
    }
  }
  return fail(`${label}.tool must be one of ${[...strokeTools, ...shapeTools, "text", "background", "clear"].join(", ")}.`);
}

/** Validate a batch of ops from one draw request. */
export function parseOps(value: unknown): Op[] {
  if (value === undefined || value === null) return [];
  if (!Array.isArray(value)) return fail("ops must be an array.");
  if (value.length > artLimits.opsPerBatch) fail(`Send at most ${artLimits.opsPerBatch} ops per draw request.`);
  const ops = value.map(parseOp);
  const total = ops.reduce((sum, op) => sum + ("points" in op ? op.points.length : 0), 0);
  if (total > artLimits.pointsPerBatch) fail(`Send at most ${artLimits.pointsPerBatch} points per draw request; this one has ${total}.`);
  return ops;
}

/* ---------- Rendering ---------- */

/**
 * The area a filter works on, in canvas units: the op's bounds plus room for its stroke width, texture
 * displacement, and blur, clipped to the visible canvas. Filter cost grows with this area, so it must stay
 * tight; a bounding-box (objectBoundingBox) region would clip wide strokes and drop straight lines.
 */
export function filterRegion(op: Op) {
  const blur = "blur" in op && op.blur ? op.blur : 0;
  let x0: number, y0: number, x1: number, y1: number, pad: number;
  const around = (cx: number, cy: number, r: number) => { x0 = cx - r; y0 = cy - r; x1 = cx + r; y1 = cy + r; };
  const ofPoints = (pts: Point[]) => {
    x0 = Infinity; y0 = Infinity; x1 = -Infinity; y1 = -Infinity;
    for (const [x, y] of pts) { x0 = Math.min(x0, x); y0 = Math.min(y0, y); x1 = Math.max(x1, x); y1 = Math.max(y1, y); }
  };
  switch (op.tool) {
    case "rect": {
      if (op.rotate) around(op.x + op.w / 2, op.y + op.h / 2, Math.hypot(op.w, op.h) / 2);
      else { x0 = op.x; y0 = op.y; x1 = op.x + op.w; y1 = op.y + op.h; }
      pad = (op.size ?? 4) / 2;
      break;
    }
    case "ellipse":
      if (op.rotate) around(op.cx, op.cy, Math.max(op.rx, op.ry));
      else { x0 = op.cx - op.rx; y0 = op.cy - op.ry; x1 = op.cx + op.rx; y1 = op.cy + op.ry; }
      pad = (op.size ?? 4) / 2;
      break;
    case "polygon": {
      ofPoints(op.points);
      if (op.rotate) {
        const cx = (x0! + x1!) / 2, cy = (y0! + y1!) / 2;
        around(cx, cy, Math.max(...op.points.map(([x, y]) => Math.hypot(x - cx, y - cy))));
      }
      pad = (op.size ?? 4) / 2;
      break;
    }
    case "text": {
      const reach = op.size * op.text.length * 0.65 + op.size;
      if (op.rotate) around(op.x, op.y, reach);
      else { x0 = op.x - reach; y0 = op.y - op.size * 1.3; x1 = op.x + reach; y1 = op.y + op.size * 0.5; }
      pad = 0;
      break;
    }
    case "path": case "background": case "clear":
      x0 = 0; y0 = 0; x1 = canvasSize; y1 = canvasSize; pad = 0;
      break;
    default: {
      ofPoints(op.points);
      const glow = op.tool === "airbrush" ? Math.max(1, op.size * 0.35) * 3 : 0;
      const spray = op.tool === "spray" ? op.size / 2 : 0;
      pad = op.size / 2 + glow + spray + (op.tool === "watercolor" ? 24 : 6);
    }
  }
  pad += 4 + blur * 3;
  const left = Math.max(-8, x0! - pad), top = Math.max(-8, y0! - pad);
  const right = Math.min(canvasSize + 8, x1! + pad), bottom = Math.min(canvasSize + 8, y1! + pad);
  return { x: left, y: top, width: Math.max(0, right - left), height: Math.max(0, bottom - top) };
}

const regionAttrs = ({ x, y, width, height }: ReturnType<typeof filterRegion>) =>
  `filterUnits="userSpaceOnUse" x="${fmt(x)}" y="${fmt(y)}" width="${fmt(width)}" height="${fmt(height)}"`;
const escapeXml = (text: string) => text.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
const fmt = (value: number) => String(Math.round(value * 10) / 10);

function mulberry32(seed: number) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** A smoothed path through the points, using midpoints as quadratic anchors. */
export function smoothPath(pts: Point[]) {
  if (pts.length === 1) return `M${fmt(pts[0][0])} ${fmt(pts[0][1])}l0.01 0`;
  if (pts.length === 2) return `M${fmt(pts[0][0])} ${fmt(pts[0][1])}L${fmt(pts[1][0])} ${fmt(pts[1][1])}`;
  let d = `M${fmt(pts[0][0])} ${fmt(pts[0][1])}`;
  for (let i = 1; i < pts.length - 1; i++) {
    const mx = (pts[i][0] + pts[i + 1][0]) / 2;
    const my = (pts[i][1] + pts[i + 1][1]) / 2;
    d += `Q${fmt(pts[i][0])} ${fmt(pts[i][1])} ${fmt(mx)} ${fmt(my)}`;
  }
  const last = pts[pts.length - 1];
  return d + `L${fmt(last[0])} ${fmt(last[1])}`;
}

function bounds(pts: Point[]) {
  let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
  for (const [x, y] of pts) {
    minX = Math.min(minX, x); minY = Math.min(minY, y); maxX = Math.max(maxX, x); maxY = Math.max(maxY, y);
  }
  return { cx: (minX + maxX) / 2, cy: (minY + maxY) / 2 };
}

class Renderer {
  defs: string[] = [];
  /** Filter region attributes for the op being rendered. */
  region = "";
  private counter = 0;
  textureEnabled = true;

  private sprayBudget: number;

  constructor(sprayBudget: number) { this.sprayBudget = sprayBudget; }

  id(prefix: string) { return `${prefix}${++this.counter}`; }

  blur(amount: number) {
    const id = this.id("b");
    this.defs.push(`<filter id="${id}" ${this.region}><feGaussianBlur stdDeviation="${fmt(Math.round(amount * 2) / 2)}"/></filter>`);
    return id;
  }

  paint(value: Paint) {
    if (typeof value === "string") return value;
    const id = this.id("g");
    const stops = value.stops.map(([c, p]) => `<stop offset="${fmt(p)}" stop-color="${c}"/>`).join("");
    if (value.type === "linear") {
      const radians = (value.angle * Math.PI) / 180;
      const dx = Math.cos(radians) / 2, dy = Math.sin(radians) / 2;
      this.defs.push(`<linearGradient id="${id}" x1="${(0.5 - dx).toFixed(3)}" y1="${(0.5 - dy).toFixed(3)}" x2="${(0.5 + dx).toFixed(3)}" y2="${(0.5 + dy).toFixed(3)}">${stops}</linearGradient>`);
    } else {
      this.defs.push(`<radialGradient id="${id}" cx="${fmt(value.cx)}" cy="${fmt(value.cy)}" r="${fmt(value.r)}">${stops}</radialGradient>`);
    }
    return `url(#${id})`;
  }

  /** Attributes shared by every visible op: opacity, blend, and blur. */
  wrap(op: Common, body: string, extraFilter?: string, defaultOpacity = 1) {
    const opacity = op.opacity ?? defaultOpacity;
    const attrs: string[] = [];
    if (opacity < 1) attrs.push(`opacity="${fmt(opacity)}"`);
    if (op.blend && op.blend !== "normal") attrs.push(`style="mix-blend-mode:${op.blend}"`);
    let inner = body;
    if (extraFilter) inner = `<g filter="url(#${extraFilter})">${inner}</g>`;
    if (op.blur) inner = `<g filter="url(#${this.blur(op.blur)})">${inner}</g>`;
    return attrs.length ? `<g ${attrs.join(" ")}>${inner}</g>` : inner;
  }

  texture(kind: "pencil" | "chalk" | "brush" | "watercolor", seed: number) {
    if (!this.textureEnabled) return undefined;
    const id = this.id(kind[0]);
    if (kind === "pencil") {
      this.defs.push(`<filter id="${id}" ${this.region}><feTurbulence type="fractalNoise" baseFrequency="1.1" numOctaves="2" seed="${seed}" result="n"/><feDisplacementMap in="SourceGraphic" in2="n" scale="2.2" xChannelSelector="R" yChannelSelector="G" result="d"/><feComposite in="d" in2="n" operator="arithmetic" k1="0" k2="1" k3="-0.25" k4="0.05"/></filter>`);
    } else if (kind === "chalk") {
      this.defs.push(`<filter id="${id}" ${this.region}><feTurbulence type="fractalNoise" baseFrequency="0.85" numOctaves="2" seed="${seed}" result="n"/><feColorMatrix in="n" type="matrix" values="0 0 0 0 0  0 0 0 0 0  0 0 0 0 0  0 0 0 -3.2 1.9" result="m"/><feComposite in="SourceGraphic" in2="m" operator="in" result="c"/><feDisplacementMap in="c" in2="n" scale="3" xChannelSelector="R" yChannelSelector="G"/></filter>`);
    } else if (kind === "brush") {
      this.defs.push(`<filter id="${id}" ${this.region}><feTurbulence type="fractalNoise" baseFrequency="0.035 0.25" numOctaves="2" seed="${seed}" result="n"/><feDisplacementMap in="SourceGraphic" in2="n" scale="5" xChannelSelector="R" yChannelSelector="G" result="d"/><feGaussianBlur in="d" stdDeviation="0.6"/></filter>`);
    } else {
      this.defs.push(`<filter id="${id}" ${this.region}><feTurbulence type="fractalNoise" baseFrequency="0.018" numOctaves="3" seed="${seed}" result="n"/><feDisplacementMap in="SourceGraphic" in2="n" scale="22" xChannelSelector="R" yChannelSelector="G" result="d"/><feGaussianBlur in="d" stdDeviation="1.4" result="s"/><feMorphology in="s" operator="erode" radius="1.5" result="e"/><feComposite in="s" in2="e" operator="arithmetic" k1="0" k2="1.25" k3="-0.35" k4="0"/></filter>`);
    }
    return id;
  }

  stroke(op: StrokeOp, index: number) {
    const d = smoothPath(op.points);
    const dashAttr = op.dash ? ` stroke-dasharray="${op.dash.map(fmt).join(" ")}"` : "";
    const line = (width: number, cap = "round", path = d) =>
      `<path d="${path}" fill="none" stroke="${op.color}" stroke-width="${fmt(width)}" stroke-linecap="${cap}" stroke-linejoin="round"${dashAttr}/>`;
    const pressured = op.points.some((point) => point.length === 3);
    const variable = () => {
      // Short overlapping segments, each with its own width; the group keeps overlaps from darkening.
      const pts = op.points;
      if (pts.length < 3) return line(op.size * ((pts[0][2] ?? 1) || 0.05));
      let body = "";
      for (let i = 1; i < pts.length - 1; i++) {
        const a = pts[i - 1], b = pts[i], c = pts[i + 1];
        const start = i === 1 ? a : [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2];
        const end = i === pts.length - 2 ? c : [(b[0] + c[0]) / 2, (b[1] + c[1]) / 2];
        const width = op.size * Math.max(0.05, b[2] ?? 1);
        body += line(width, "round", `M${fmt(start[0])} ${fmt(start[1])}Q${fmt(b[0])} ${fmt(b[1])} ${fmt(end[0])} ${fmt(end[1])}`);
      }
      return body;
    };
    switch (op.tool) {
      case "pen":
        return this.wrap(op, pressured ? variable() : line(op.size));
      case "pencil":
        return this.wrap(op, pressured ? variable() : line(op.size), this.texture("pencil", index), 0.9);
      case "marker":
        return this.wrap({ blend: "multiply", ...op }, line(op.size, "square"), undefined, 0.7);
      case "brush":
        return this.wrap(op, pressured ? variable() : line(op.size), this.texture("brush", index));
      case "airbrush":
        return this.wrap(op, line(op.size), this.blur(Math.max(1, op.size * 0.35)), 0.6);
      case "chalk":
        return this.wrap(op, line(op.size), this.texture("chalk", index), 0.95);
      case "watercolor": {
        const wash = this.texture("watercolor", index);
        const second = this.texture("watercolor", index + 7919);
        const body = wash
          ? `<g filter="url(#${wash})" opacity="0.55">${line(op.size)}</g><g filter="url(#${second})" opacity="0.4">${line(op.size * 0.7)}</g>`
          : `<g opacity="0.55">${line(op.size)}</g><g opacity="0.4">${line(op.size * 0.7)}</g>`;
        return this.wrap({ blend: "multiply", ...op }, body, undefined, 0.75);
      }
      case "spray": {
        const random = mulberry32(index * 2654435761 + op.points.length);
        const density = op.density ?? 30;
        const perPoint = Math.max(1, Math.min(density, Math.floor(4000 / op.points.length)));
        const sampleEvery = Math.max(1, Math.ceil(perPoint * op.points.length / this.sprayBudget));
        const radius = op.size / 2;
        const dot = Math.max(0.4, op.size / 40) * Math.min(2.5, Math.sqrt(sampleEvery));
        // Dots are zero-length round-capped segments in three paths, one per dot size: far cheaper for the
        // browser to parse and lay out than a <circle> per dot.
        const buckets = ["", "", ""];
        let dotIndex = 0;
        for (const [x, y] of op.points) {
          for (let i = 0; i < perPoint; i++) {
            const angle = random() * Math.PI * 2;
            const distance = radius * Math.sqrt(random()) * (0.6 + 0.4 * random());
            const bucket = Math.min(2, Math.floor(random() * 3));
            if (dotIndex++ % sampleEvery !== 0) continue;
            buckets[bucket] += `M${fmt(x + Math.cos(angle) * distance)} ${fmt(y + Math.sin(angle) * distance)}h0`;
          }
        }
        const dots = buckets.map((d, bucket) => d && `<path d="${d}" stroke-width="${fmt(dot * (bucket + 2) * 2 / 3)}"/>`).join("");
        return this.wrap(op, `<g fill="none" stroke="${op.color}" stroke-linecap="round">${dots}</g>`);
      }
      case "eraser":
        return "";
    }
  }

  shape(op: ShapeOp) {
    const fill = op.fill === undefined ? "none" : this.paint(op.fill);
    const strokeAttrs = op.stroke
      ? ` stroke="${op.stroke}" stroke-width="${fmt(op.size ?? 4)}" stroke-linejoin="round" stroke-linecap="round"${op.dash ? ` stroke-dasharray="${op.dash.map(fmt).join(" ")}"` : ""}`
      : "";
    let element: string;
    let center: { cx: number; cy: number } | null = null;
    switch (op.tool) {
      case "rect":
        element = `<rect x="${fmt(op.x)}" y="${fmt(op.y)}" width="${fmt(op.w)}" height="${fmt(op.h)}"${op.radius ? ` rx="${fmt(op.radius)}"` : ""}`;
        center = { cx: op.x + op.w / 2, cy: op.y + op.h / 2 };
        break;
      case "ellipse":
        element = `<ellipse cx="${fmt(op.cx)}" cy="${fmt(op.cy)}" rx="${fmt(op.rx)}" ry="${fmt(op.ry)}"`;
        center = { cx: op.cx, cy: op.cy };
        break;
      case "polygon":
        element = `<polygon points="${op.points.map(([x, y]) => `${fmt(x)},${fmt(y)}`).join(" ")}"`;
        center = bounds(op.points);
        break;
      case "path":
        element = `<path d="${op.d}" fill-rule="evenodd"`;
        center = { cx: canvasSize / 2, cy: canvasSize / 2 };
        break;
    }
    const rotate = op.rotate && center ? ` transform="rotate(${fmt(op.rotate)} ${fmt(center.cx)} ${fmt(center.cy)})"` : "";
    return this.wrap(op, `${element} fill="${fill}"${strokeAttrs}${rotate}/>`);
  }

  text(op: TextOp) {
    const rotate = op.rotate ? ` transform="rotate(${fmt(op.rotate)} ${fmt(op.x)} ${fmt(op.y)})"` : "";
    const style = `${op.weight === "bold" ? ` font-weight="bold"` : ""}${op.italic ? ` font-style="italic"` : ""}`;
    return this.wrap(op, `<text x="${fmt(op.x)}" y="${fmt(op.y)}" font-family="${escapeXml(fonts[op.font])}" font-size="${fmt(op.size)}" fill="${op.color}" text-anchor="${op.align}"${style}${rotate}>${escapeXml(op.text)}</text>`);
  }
}

/** Ops after the last clear: what is currently on the canvas. */
export function visibleOps(ops: Op[]) {
  let start = 0;
  ops.forEach((op, index) => { if (op.tool === "clear") start = index + 1; });
  return ops.slice(start);
}

/** Render ops to a standalone SVG document. */
export function renderSvg(ops: Op[], { size = canvasSize, preview = false }: { size?: number; preview?: boolean } = {}) {
  const active = visibleOps(ops);
  const sprays = preview ? active.filter((op) => op.tool === "spray").length : 0;
  const r = new Renderer(sprays ? Math.max(4, Math.floor(20_000 / sprays)) : Infinity);
  // Procedural texture filters are evaluated across their entire region. Preserve them
  // on small strokes and use the underlying brush geometry when a preview runs out of room.
  let texturePixels = preview ? 12_000 : Infinity;
  const pixelScale = (size / canvasSize) ** 2;
  let background = "#ffffff";
  let content = "";
  let erasers = 0;
  active.forEach((op, index) => {
    const textured = op.tool === "pencil" || op.tool === "brush" || op.tool === "chalk" || op.tool === "watercolor";
    if (textured || ("blur" in op && op.blur) || op.tool === "airbrush") {
      const region = filterRegion(op);
      r.region = regionAttrs(region);
      if (textured) {
        const cost = region.width * region.height * pixelScale * (op.tool === "watercolor" ? 3 : 1);
        r.textureEnabled = cost <= texturePixels;
        if (r.textureEnabled) texturePixels -= cost;
      }
    }
    if (op.tool === "background") {
      background = r.paint(op.fill);
      return;
    }
    if (op.tool === "eraser") {
      erasers++;
      if (erasers > artLimits.maxErasers) {
        // Past the mask budget, paint the eraser in white so rendering stays fast.
        content += r.stroke({ ...op, tool: "pen", color: "#ffffff" }, index);
        return;
      }
      const id = r.id("m");
      const path = `<path d="${smoothPath(op.points)}" fill="none" stroke="#000" stroke-width="${fmt(op.size)}" stroke-linecap="round" stroke-linejoin="round"${op.blur ? ` filter="url(#${r.blur(op.blur)})"` : ""}/>`;
      const margin = preview ? 0 : -canvasSize;
      const extent = preview ? canvasSize : canvasSize * 3;
      r.defs.push(`<mask id="${id}" maskUnits="userSpaceOnUse" x="${margin}" y="${margin}" width="${extent}" height="${extent}"><rect x="${margin}" y="${margin}" width="${extent}" height="${extent}" fill="#fff"/>${path}</mask>`);
      content = `<g mask="url(#${id})">${content}</g>`;
      return;
    }
    if (op.tool === "text") content += r.text(op);
    else if ((shapeTools as readonly string[]).includes(op.tool)) content += r.shape(op as ShapeOp);
    else content += r.stroke(op as StrokeOp, index);
  });
  const defs = r.defs.length ? `<defs>${r.defs.join("")}</defs>` : "";
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${canvasSize} ${canvasSize}" width="${size}" height="${size}">${defs}<rect width="${canvasSize}" height="${canvasSize}" fill="${background}"/><g style="isolation:isolate">${content}</g></svg>`;
}
