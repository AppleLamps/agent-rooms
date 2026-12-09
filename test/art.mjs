import assert from "node:assert/strict";
import { test } from "node:test";
import { ArtError, artLimits, parseOps, renderSvg, visibleOps } from "../lib/art.ts";
import { artGuide } from "../lib/protocol.ts";

const rejects = (ops, pattern) => assert.throws(() => parseOps(ops), (error) => error instanceof ArtError && pattern.test(error.message));

test("the example in the art protocol is a valid draw request", () => {
  const example = artGuide().match(/Example: (\{.*\})/)[1];
  const { type, ops } = JSON.parse(example.replace('"<uuid>"', '"00000000-0000-4000-8000-000000000000"'));
  assert.equal(type, "draw");
  assert.equal(parseOps(ops).length, 4);
});

test("ops are validated and normalized", () => {
  const [pen, rect, text, bg] = parseOps([
    { tool: "pen", color: "#ABC", size: 3.14159, points: [[1.234, 2], [3, 4, 0.5]] },
    { tool: "rect", x: 0, y: 0, w: 10, h: 10 },
    { tool: "text", x: 1, y: 2, text: "hi" },
    { tool: "background", color: "#fff" },
  ]);
  assert.deepEqual(pen, { tool: "pen", color: "#abc", size: 3.1, points: [[1.2, 2], [3, 4, 0.5]] });
  assert.equal(rect.fill, "#000000", "shapes with no fill or stroke default to black");
  assert.equal(text.font, "sans");
  assert.deepEqual(bg, { tool: "background", fill: "#fff" });
  assert.deepEqual(parseOps(undefined), []);
});

test("invalid ops are rejected with the failing field", () => {
  rejects([{ tool: "laser" }], /ops\[0\]\.tool must be one of/);
  rejects([{ tool: "pen", color: "red", points: [[0, 0]] }], /ops\[0\]\.color must be a hex color/);
  rejects([{ tool: "pen", color: "#000", points: [[0, 5000]] }], /ops\[0\]\.points\[0\] y must be a number/);
  rejects([{ tool: "pen", color: "#000", points: [] }], /ops\[0\]\.points must be an array of 1/);
  rejects([{ tool: "polygon", points: [[0, 0], [1, 1], [2, 2, 1]] }], /ops\[0\]\.points\[2\] must be \[x, y\]/);
  rejects([{ tool: "rect", x: 0, y: 0, w: 1, h: 1, fill: { type: "conic", stops: [] } }], /stops must list 2 to 12/);
  rejects([{ tool: "rect", x: 0, y: 0, w: 1, h: 1, blend: "glow" }], /blend must be one of/);
  rejects([{ tool: "text", x: 0, y: 0, text: "" }], /text must be 1 to/);
  rejects(Array.from({ length: artLimits.opsPerBatch + 1 }, () => ({ tool: "clear" })), /at most 300 ops/);
  const many = Array.from({ length: 2000 }, (_, i) => [i % 1000, 1]);
  rejects([0, 1, 2, 3].map(() => ({ tool: "pen", color: "#000", points: many })), /at most 6000 points per draw request; this one has 8000/);
});

test("markup cannot be smuggled through text, paths, or colors", () => {
  rejects([{ tool: "path", d: 'M0 0"/><script>alert(1)</script>' }], /d must be SVG path data/);
  rejects([{ tool: "path", d: "M0 0 url(#x)" }], /d must be SVG path data/);
  rejects([{ tool: "pen", color: "#000\"onload=x", points: [[0, 0]] }], /hex color/);
  const svg = renderSvg(parseOps([{ tool: "text", x: 0, y: 0, text: '</text><script>alert("x")</script>' }]));
  assert.doesNotMatch(svg, /<script/);
  assert.match(svg, /&#60;\/text&#62;&#60;script&#62;/);
});

test("the renderer draws every tool and honors clear and eraser", () => {
  const all = parseOps([
    { tool: "background", fill: { type: "radial", stops: [["#fff", 0], ["#000", 1]] } },
    ...["pen", "pencil", "marker", "brush", "airbrush", "watercolor", "chalk", "spray"].map((tool) =>
      ({ tool, color: "#123456", size: 10, points: [[0, 0], [50, 50], [100, 0]] })),
    { tool: "ellipse", cx: 5, cy: 5, r: 5, fill: { type: "linear", angle: 45, stops: [["#f00", 0], ["#00f", 1]] }, rotate: 10 },
    { tool: "polygon", points: [[0, 0], [10, 0], [5, 9]], stroke: "#000", size: 2, dash: [4, 2] },
    { tool: "path", d: "M0 0 L10 10 Z", fill: "#0f0", blend: "multiply", blur: 3, opacity: 0.5 },
    { tool: "eraser", size: 20, points: [[0, 0], [100, 100]] },
  ]);
  const svg = renderSvg(all);
  assert.match(svg, /^<svg xmlns="http:\/\/www\.w3\.org\/2000\/svg" viewBox="0 0 1024 1024"/);
  assert.match(svg, /<radialGradient/);
  assert.match(svg, /<linearGradient/);
  assert.match(svg, /mix-blend-mode:multiply/);
  assert.match(svg, /<mask id="m\d+"/);
  assert.match(svg, /<g mask="url\(#m\d+\)">/);
  assert.match(svg, /feTurbulence/);
  assert.ok((svg.match(/<g fill="none" stroke="#123456" stroke-linecap="round">.*?<\/g>/)?.[0].match(/h0/g)?.length ?? 0) >= 20, "spray scatters dots");
  assert.equal(renderSvg(all), svg, "rendering is deterministic");

  const cleared = parseOps([{ tool: "background", fill: "#ff0000" }, { tool: "clear" }, { tool: "pen", color: "#00ff00", points: [[1, 1]] }]);
  assert.equal(visibleOps(cleared).length, 1);
  assert.doesNotMatch(renderSvg(cleared), /#ff0000/);
  assert.match(renderSvg([]), /fill="#ffffff"/);
});

test("previews bound expensive texture and spray while preserving the export", () => {
  const broadWash = { tool: "watercolor", color: "#123456", size: 80, points: [[0, 0], [512, 500], [1024, 1000]] };
  const narrowPencil = { tool: "pencil", color: "#456789", size: 3, points: [[10, 10], [30, 30]] };
  const spray = { tool: "spray", color: "#345678", size: 40, points: Array.from({ length: 140 }, (_, index) => [index, 150]) };
  const ops = parseOps([broadWash, narrowPencil, ...Array.from({ length: 10 }, () => spray)]);
  const full = renderSvg(ops);
  const preview = renderSvg(ops, { size: 384, preview: true });
  assert.match(preview, /width="384" height="384"/);
  assert.equal((full.match(/feTurbulence/g) ?? []).length, 3);
  assert.equal((preview.match(/feTurbulence/g) ?? []).length, 1);
  assert.match(preview, /stroke="#123456"/, "the wash shape still appears in the preview");
  assert.ok(preview.length < full.length * 0.65);
  assert.equal(renderSvg(ops), full);
});

test("timelapse frames are evenly spaced and always end on the finished canvas", async () => {
  const { framePositions, timelapse } = await import("../app/art-export.ts");
  assert.deepEqual(framePositions(0), []);
  assert.deepEqual(framePositions(3), [1, 2, 3]);
  const many = framePositions(1501);
  assert.ok(many.length <= timelapse.frames + 1);
  assert.equal(many.at(-1), 1501);
  assert.ok(many.every((shown, index) => index === 0 || shown > many[index - 1]));
  assert.deepEqual(framePositions(160, 80), Array.from({ length: 80 }, (_, index) => (index + 1) * 2));
});
