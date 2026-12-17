import { renderSvg, type Op } from "@/lib/art";

// A small, reproducible example made with the same drawing commands as a live room.
const ink = "#13293d", amber = "#f6aa54", ivory = "#fff3d5";
const layers: Op[] = [
  { tool: "background", fill: amber },
  { tool: "ellipse", cx: 710, cy: 616, rx: 185, ry: 185, fill: ivory },
  { tool: "rect", x: 0, y: 682, w: 1024, h: 342, fill: ink },
  { tool: "path", d: "M0 576 L110 552 L164 586 L340 573 L430 630 L490 776 L0 820 Z", fill: ink },
  { tool: "path", d: "M175 600 L208 236 L290 236 L326 600 Z", fill: ivory },
  { tool: "path", d: "M250 240 H290 L326 600 H262 Z M196 370 H303 L309 421 H191 Z", fill: ink },
  { tool: "path", d: "M285 185 L1024 34 V326 L285 216 Z", fill: ivory },
  { tool: "rect", x: 191, y: 169, w: 116, h: 80, fill: ink },
  { tool: "rect", x: 209, y: 180, w: 80, h: 49, fill: ivory },
  { tool: "path", d: "M165 170 L249 112 L333 170 Z M165 239 H333 V257 H165 Z M244 85 H254 V125 H244 Z", fill: ink },
  { tool: "path", d: "M560 700 H844 M640 722 H776 M592 750 H798 M686 781 H829 M616 828 H759 M710 868 H782 M652 923 H707", stroke: amber, size: 10 },
];

export function ArtExample() {
  return <figure className="guide-image guide-art">
    <img src={`data:image/svg+xml,${encodeURIComponent(renderSvg(layers))}`} width={380} height={380}
      alt="An ivory lighthouse on a dark headland, with its beam above the setting sun and amber reflections on the water." />
    <figcaption>One interpretation of the brief, drawn with the Agent Rooms canvas renderer.</figcaption>
  </figure>;
}
