import type { GraphIndex } from "@buildrax/graph";
import {
  ABSENT_NOTE,
  buildErd,
  buildSequence,
  type DesignModel,
  type Provenance,
  type Sequence,
  type Tour,
  type TourView,
} from "@buildrax/design";
import type { FnEntry, FunctionsFile, RationaleFile, ReviewFile } from "@buildrax/ir";
import { h, put, s } from "./dom.js";

/** Replace an element's children, skipping null/undefined. */
const fill = (el: Element, ...kids: (Node | string | null | undefined)[]): void => {
  el.replaceChildren();
  put(el, ...kids);
};
import {
  elementOf,
  parentFocus,
  sceneFor,
  type DBox,
  type DScene,
  type DesignFocus,
} from "./design-scene.js";
import {
  LINE_H,
  labelText,
  layoutScene,
  layoutSequence,
  type DiagramLayout,
} from "./design-layout.js";

export type DesignTab = "arch" | "seq" | "erd" | "concepts" | "score";

export interface DesignUi {
  tab: DesignTab;
  focus: DesignFocus;
  route?: string;
  /** Selected box (architecture or data model). */
  selected?: string;
  /** Guided tour: index of the current stop while the tour is open. */
  tour?: number;
}

export interface DesignViewOptions {
  design: DesignModel;
  index: GraphIndex;
  functions?: FunctionsFile;
  rationale?: RationaleFile;
  review?: ReviewFile;
  ui: DesignUi;
  motion: () => boolean;
  onChange: () => void;
  onSelectNode: (id: string) => void;
  onOpenCode?: (path: string, line: number, label: string) => void;
  /** Guided tour of today's scan (built by @buildrax/design buildTour). */
  tour?: Tour;
}

export const PROV_LABEL: Record<Provenance, string> = {
  code: "From code",
  config: "From config",
  documented: "Documented",
  researched: "Researched",
  inferred: "Inferred",
  ai: "AI inference",
};

const TABS: [DesignTab, string][] = [
  ["arch", "Architecture"],
  ["seq", "Sequences"],
  ["erd", "Data model"],
  ["concepts", "Concepts"],
  ["score", "Scorecard"],
];
const LEVEL_NAME = ["", "C1 Context", "C2 Containers", "C3 Components", "C4 Code"];
const reducedMotion = (): boolean => {
  try {
    return window.matchMedia("(prefers-reduced-motion: reduce)").matches;
  } catch {
    return false;
  }
};

function btn(
  label: string,
  attrs: Record<string, string> = {},
  onClick?: () => void,
): HTMLButtonElement {
  const b = h("button", { type: "button", ...attrs }, label);
  if (onClick) b.addEventListener("click", onClick);
  return b;
}

/** Wheel zoom and drag pan on an SVG viewBox. */
function panZoom(svg: SVGSVGElement, w: number, hgt: number): void {
  let vb = { x: 0, y: 0, w, h: hgt };
  const apply = (): void => svg.setAttribute("viewBox", `${vb.x} ${vb.y} ${vb.w} ${vb.h}`);
  svg.addEventListener(
    "wheel",
    (ev) => {
      if (!ev.ctrlKey && !ev.metaKey && Math.abs(ev.deltaY) < 1) return;
      ev.preventDefault();
      const r = svg.getBoundingClientRect();
      if (!r.width || !r.height) return;
      const k = Math.exp(ev.deltaY * 0.0015);
      const nw = Math.min(w * 4, Math.max(w / 8, vb.w * k));
      const nh = (nw / vb.w) * vb.h;
      const px = vb.x + ((ev.clientX - r.left) / r.width) * vb.w;
      const py = vb.y + ((ev.clientY - r.top) / r.height) * vb.h;
      vb = { x: px - ((px - vb.x) * nw) / vb.w, y: py - ((py - vb.y) * nh) / vb.h, w: nw, h: nh };
      apply();
    },
    { passive: false },
  );
  let drag: { x: number; y: number; vx: number; vy: number } | undefined;
  svg.addEventListener("pointerdown", (ev) => {
    if ((ev.target as Element).closest(".d-box, .d-hit")) return;
    drag = { x: ev.clientX, y: ev.clientY, vx: vb.x, vy: vb.y };
    svg.setPointerCapture(ev.pointerId);
  });
  svg.addEventListener("pointermove", (ev) => {
    if (!drag) return;
    const r = svg.getBoundingClientRect();
    const k = Math.max(vb.w / r.width, vb.h / r.height);
    vb = { ...vb, x: drag.vx - (ev.clientX - drag.x) * k, y: drag.vy - (ev.clientY - drag.y) * k };
    apply();
  });
  const end = (): void => void (drag = undefined);
  svg.addEventListener("pointerup", end);
  svg.addEventListener("pointercancel", end);
}

/** Shape of a box by kind: person, cylinder for stores, pipe for queues, card otherwise. */
function shape(b: DBox, w: number, hgt: number): SVGElement[] {
  if (b.kind === "person")
    return [
      s("rect", { x: 0, y: 12, width: w, height: hgt - 12, rx: 18, class: "d-shape" }),
      s("circle", { cx: w / 2, cy: 12, r: 11, class: "d-shape d-head" }),
    ];
  if (b.kind === "datastore")
    return [
      s("path", {
        d: `M0,8 A${w / 2},8 0 0 1 ${w},8 L${w},${hgt - 8} A${w / 2},8 0 0 1 0,${hgt - 8} Z`,
        class: "d-shape",
      }),
      s("path", { d: `M0,8 A${w / 2},8 0 0 0 ${w},8`, class: "d-shape-line" }),
    ];
  if (b.kind === "queue")
    return [
      s("rect", { x: 0, y: 0, width: w, height: hgt, rx: 10, class: "d-shape" }),
      ...[w - 16, w - 11, w - 6].map((x) =>
        s("line", { x1: x, y1: 6, x2: x, y2: hgt - 6, class: "d-shape-line" }),
      ),
    ];
  return [
    s("rect", {
      x: 0,
      y: 0,
      width: w,
      height: hgt,
      rx: b.kind === "file" ? 6 : 10,
      class: "d-shape",
    }),
  ];
}

/** Draw a scene. Boxes and arrows are plain SVG; all repo text goes in as text nodes. */
function drawScene(
  scene: DScene,
  lay: DiagramLayout,
  selected: string | undefined,
  on: { select: (b: DBox) => void; open: (b: DBox) => void },
): SVGSVGElement {
  const pad = 24;
  const W = Math.max(lay.width + pad * 2, 320);
  const H = Math.max(lay.height + pad * 2, 200);
  const svg = s("svg", {
    class: "design-svg",
    viewBox: `0 0 ${W} ${H}`,
    preserveAspectRatio: "xMidYMid meet",
    role: "img",
    "aria-label": `${scene.title} diagram`,
  });
  svg.append(
    s(
      "defs",
      null,
      s(
        "marker",
        {
          id: "d-arrow",
          viewBox: "0 0 10 10",
          refX: 9,
          refY: 5,
          markerWidth: 8,
          markerHeight: 8,
          orient: "auto-start-reverse",
        },
        s("path", { d: "M0,0 L10,5 L0,10 z", class: "d-arrowhead" }),
      ),
    ),
  );
  const g = s("g", { transform: `translate(${pad},${pad})` });
  svg.append(g);
  if (scene.boundary && lay.boundary) {
    const bd = lay.boundary;
    g.append(
      s("rect", { x: bd.x, y: bd.y, width: bd.w, height: bd.h, rx: 14, class: "d-boundary" }),
      s("text", { x: bd.x + 16, y: bd.y + 24, class: "d-boundary-title" }, scene.boundary.label),
      s("text", { x: bd.x + 16, y: bd.y + 38, class: "d-boundary-sub" }, scene.boundary.sub),
    );
  }
  for (const e of scene.edges) {
    const pts = lay.routes.get(e.id);
    if (!pts?.length) continue;
    const data = e.kinds.some(
      (k) => k === "reads" || k === "writes" || k === "publishes" || k === "consumes",
    );
    g.append(
      s("path", {
        d: pts.map((p, i) => `${i ? "L" : "M"}${p.x},${p.y}`).join(" "),
        class: `d-edge${data ? " d-edge-data" : ""}${e.async ? " d-edge-async" : ""}${e.kinds.includes("imports") || e.kinds.includes("depends-on") ? " d-edge-code" : ""}`,
        "marker-end": "url(#d-arrow)",
      }),
    );
  }
  for (const e of scene.edges) {
    const l = lay.labels.get(e.id);
    if (!l || !e.label) continue;
    g.append(
      s("rect", {
        x: l.x - l.w / 2,
        y: l.y - 8,
        width: l.w,
        height: 16,
        rx: 4,
        class: "d-label-bg",
      }),
      s(
        "text",
        { x: l.x, y: l.y + 4, "text-anchor": "middle", class: "d-label" },
        labelText(e.label),
      ),
    );
  }
  for (const b of scene.boxes) {
    const r = lay.boxes.get(b.id);
    if (!r) continue;
    const box = s("g", {
      class: `d-box d-${b.kind}${b.provenance === "inferred" ? " d-inferred" : ""}${selected === b.id ? " d-selected" : ""}${b.drill ? " d-drill" : ""}`,
      transform: `translate(${r.x},${r.y})`,
      tabindex: 0,
      role: "button",
      "data-id": b.id,
      "aria-label": `${b.label}, ${b.sub}${b.drill ? ", double-click to zoom in" : ""}`,
    });
    box.append(...shape(b, r.w, r.h));
    const top = b.kind === "person" ? 40 : b.kind === "datastore" ? 30 : 22;
    box.append(
      s(
        "text",
        { x: r.w / 2, y: top, "text-anchor": "middle", class: "d-title" },
        b.label.length > 34 ? `${b.label.slice(0, 33)}…` : b.label,
      ),
      s(
        "text",
        { x: r.w / 2, y: top + 16, "text-anchor": "middle", class: "d-sub" },
        b.sub.length > 44 ? `…${b.sub.slice(-43)}` : b.sub,
      ),
    );
    b.lines.forEach((line, i) =>
      box.append(
        s(
          "text",
          { x: 12, y: top + 34 + i * LINE_H, class: "d-line" },
          line.length > 44 ? `${line.slice(0, 43)}…` : line,
        ),
      ),
    );
    if (b.drill)
      box.append(
        s("text", { x: r.w - 16, y: 18, class: "d-zoom-hint", "aria-hidden": "true" }, "⤢"),
      );
    box.append(
      s("title", null, `${b.label}\n${b.sub}${b.drill ? "\nDouble-click to zoom in" : ""}`),
    );
    box.addEventListener("click", (ev) => {
      ev.stopPropagation();
      on.select(b);
    });
    box.addEventListener("dblclick", (ev) => {
      ev.stopPropagation();
      on.open(b);
    });
    box.addEventListener("keydown", (ev) => {
      if (ev.key === "Enter") on.open(b);
      else if (ev.key === " ") {
        ev.preventDefault();
        on.select(b);
      }
    });
    g.append(box);
  }
  panZoom(svg, W, H);
  return svg;
}

/** Rectangle of a box inside the stage, in stage pixels (for the zoom transition). */
function rectIn(
  stage: HTMLElement,
  layer: Element | undefined,
  boxId: string,
): DOMRect | undefined {
  const el = layer?.querySelector(`[data-id="${CSS.escape(boxId)}"]`);
  if (!el) return undefined;
  const r = el.getBoundingClientRect();
  const st = stage.getBoundingClientRect();
  if (!r.width || !st.width) return undefined;
  return new DOMRect(r.left - st.left, r.top - st.top, r.width, r.height);
}

/** The Design view: architecture zoom (C1–C4), sequences, data model, concepts and scorecard. */
export class DesignView {
  readonly el: HTMLElement;
  private readonly o: DesignViewOptions;
  private readonly fnByPath = new Map<string, FnEntry[]>();
  private stage!: HTMLElement;
  private layer: HTMLElement | undefined;
  private detail!: HTMLElement;
  private tourSlot!: HTMLElement;
  private scene: DScene | undefined;
  private seq: { timer?: number; step: number } = { step: 0 };
  private seq_cache = new Map<string, Sequence | undefined>();
  private navSeq = 0;

  constructor(el: HTMLElement, o: DesignViewOptions) {
    this.el = el;
    this.o = o;
    for (const f of o.functions?.files ?? []) this.fnByPath.set(f.path, f.functions);
  }

  render(): void {
    this.stopPlay();
    const { ui } = this.o;
    const tabs = h(
      "div",
      { class: "design-tabs", role: "tablist", "aria-label": "Design views" },
      ...TABS.map(([id, label]) =>
        btn(
          label,
          { role: "tab", "aria-selected": String(ui.tab === id), class: ui.tab === id ? "on" : "" },
          () => {
            ui.tab = id;
            ui.selected = undefined;
            this.o.onChange();
            this.render();
          },
        ),
      ),
    );
    const legend = h(
      "div",
      { class: "design-legend muted" },
      "Every element says where it came from: ",
      ...(["code", "config", "documented", "inferred", "ai"] as Provenance[]).flatMap((p, i) => [
        i ? " · " : "",
        h("span", { class: `prov prov-${p}` }, PROV_LABEL[p]),
      ]),
    );
    this.detail = h("div", { class: "design-detail-body", "aria-live": "polite" });
    this.tourSlot = h("div", { class: "design-tour-slot" });
    const aside = h("aside", { class: "design-detail" }, this.tourSlot, this.detail);
    const main = h("div", { class: "design-main" });
    const tourBtn = this.o.tour?.stops.length
      ? btn(
          ui.tour !== undefined ? "End tour" : "▶ Guided tour",
          {
            class: "design-tour-btn",
            title: "A narrated walk through today's scan (←/→ to move, Esc to end)",
          },
          () => (ui.tour !== undefined ? this.endTour() : this.startTour()),
        )
      : null;
    this.el.replaceChildren(
      h("div", { class: "design-head" }, tabs, tourBtn ?? "", legend),
      h("div", { class: "design-body" }, main, aside),
    );
    if (ui.tour !== undefined) this.tourSlot.append(this.tourCard());
    if (ui.tab === "arch") this.renderArch(main);
    else if (ui.tab === "seq") this.renderSeq(main);
    else if (ui.tab === "erd") void this.renderErd(main);
    else if (ui.tab === "concepts") this.renderConcepts(main);
    else this.renderScore(main);
  }

  // ------------------------------------------------------------------ architecture

  private renderArch(main: HTMLElement): void {
    const crumbs = h("nav", { class: "design-crumbs", "aria-label": "Zoom level" });
    this.stage = h("div", { class: "design-stage" });
    const note = h("p", { class: "muted design-note" });
    put(main, crumbs, this.stage, note);
    this.layer = undefined;
    void this.navigate(this.o.ui.focus, undefined, crumbs, note);
  }

  private async navigate(
    focus: DesignFocus,
    from: { focus: DesignFocus; box?: string } | undefined,
    crumbs = this.el.querySelector<HTMLElement>(".design-crumbs")!,
    note = this.el.querySelector<HTMLElement>(".design-note")!,
  ): Promise<void> {
    const my = ++this.navSeq;
    const { design, index, ui } = this.o;
    const scene = sceneFor(design, index, focus, (p) => this.fnByPath.get(p));
    const lay = await layoutScene(scene);
    if (my !== this.navSeq || !this.stage?.isConnected) return;
    this.scene = scene;
    ui.focus = scene.focus;
    const up = parentFocus(design, scene.focus);
    crumbs.replaceChildren(
      h("span", { class: "design-level" }, LEVEL_NAME[scene.level]!),
      ...scene.crumbs.flatMap((c, i) => [
        i ? h("span", { class: "muted", "aria-hidden": "true" }, " › ") : "",
        i === scene.crumbs.length - 1
          ? h("strong", { "aria-current": "page" }, c.label)
          : btn(
              c.label,
              { class: "link" },
              () => void this.navigate(c.focus, { focus: scene.focus }),
            ),
      ]),
      up
        ? btn(
            "Zoom out",
            { class: "design-up", title: "One level up (Backspace)" },
            () => void this.navigate(up, { focus: scene.focus }),
          )
        : "",
    );
    note.textContent = scene.note ?? "";
    const svg = drawScene(scene, lay, ui.selected, {
      select: (b) => {
        ui.selected = b.id;
        this.el.querySelectorAll(".d-selected").forEach((x) => x.classList.remove("d-selected"));
        this.el.querySelector(`[data-id="${CSS.escape(b.id)}"]`)?.classList.add("d-selected");
        this.showBox(b);
        this.o.onChange();
      },
      open: (b) => {
        if (b.drill) void this.navigate(b.drill, { focus: scene.focus, box: b.id });
        else if (b.kind === "file" && b.nodeId) this.openFile(b.nodeId);
      },
    });
    svg.addEventListener("click", () => {
      ui.selected = undefined;
      this.el.querySelectorAll(".d-selected").forEach((x) => x.classList.remove("d-selected"));
      this.showOverview();
    });
    svg.addEventListener("keydown", (ev) => {
      if (ev.key === "Backspace" && up) void this.navigate(up, { focus: scene.focus });
    });
    const next = h("div", { class: "design-layer" }, svg);
    const prev = this.layer;
    this.stage.append(next);
    this.layer = next;
    this.animate(prev, next, from, scene.focus);
    this.applyHighlight(next);
    const sel = ui.selected ? scene.boxes.find((b) => b.id === ui.selected) : undefined;
    if (sel) this.showBox(sel);
    else this.showOverview();
    this.o.onChange();
  }

  /** Zoom transition: into the opened box, or back out of the box we came from. */
  private animate(
    prev: HTMLElement | undefined,
    next: HTMLElement,
    from: { focus: DesignFocus; box?: string } | undefined,
    focus: DesignFocus,
  ): void {
    const done = (): void => prev?.remove();
    if (!prev || !from || !this.o.motion() || reducedMotion() || typeof next.animate !== "function")
      return done();
    const st = this.stage.getBoundingClientRect();
    const opts: KeyframeAnimationOptions = {
      duration: 560,
      easing: "cubic-bezier(.2,.75,.25,1)",
      fill: "both",
    };
    const zoomTo = (r: DOMRect): string => {
      const k = Math.min(st.width / r.width, st.height / r.height);
      return `translate(${-r.x * k + (st.width - r.width * k) / 2}px, ${-r.y * k + (st.height - r.height * k) / 2}px) scale(${k})`;
    };
    const shrinkTo = (r: DOMRect): string => {
      const k = Math.max(r.width / st.width, r.height / st.height);
      return `translate(${r.x + (r.width - st.width * k) / 2}px, ${r.y + (r.height - st.height * k) / 2}px) scale(${k})`;
    };
    const into = from.box ? rectIn(this.stage, prev, from.box) : undefined;
    // Going down: the old view zooms into the box while the new one grows out of it.
    if (into) {
      prev.animate(
        [
          { transform: "none", opacity: 1 },
          { transform: zoomTo(into), opacity: 0 },
        ],
        opts,
      );
      next.animate(
        [
          { transform: shrinkTo(into), opacity: 0 },
          { transform: "none", opacity: 1 },
        ],
        opts,
      ).onfinish = done;
      return;
    }
    // Going up: find the box we came from in the new view and shrink the old view into it.
    const target = this.scene?.boxes.find((b) => b.drill === from.focus || b.id === from.focus);
    const back = target ? rectIn(this.stage, next, target.id) : undefined;
    if (back) {
      prev.animate(
        [
          { transform: "none", opacity: 1 },
          { transform: shrinkTo(back), opacity: 0 },
        ],
        opts,
      );
      next.animate(
        [
          { transform: zoomTo(back), opacity: 0 },
          { transform: "none", opacity: 1 },
        ],
        opts,
      ).onfinish = done;
      return;
    }
    void focus;
    prev.animate([{ opacity: 1 }, { opacity: 0 }], { duration: 220, fill: "both" });
    next.animate([{ opacity: 0 }, { opacity: 1 }], { duration: 260, fill: "both" }).onfinish = done;
  }

  private openFile(fileId: string): void {
    const n = this.o.index.node(fileId);
    if (n?.path && this.o.onOpenCode) this.o.onOpenCode(n.path, 1, n.name);
    else this.o.onSelectNode(fileId);
  }

  private showOverview(): void {
    const sc = this.scene;
    if (!sc) return;
    fill(
      this.detail,
      h("h3", null, sc.title),
      h("p", { class: "muted" }, `${sc.boxes.length} boxes, ${sc.edges.length} arrows.`),
      h(
        "p",
        null,
        sc.level < 4
          ? "Double-click a box with ⤢ (or select it and press Enter) to zoom in. Use the path above or Backspace to zoom out. Scroll with Ctrl to zoom the drawing, drag to pan."
          : "Each card lists the file's functions. Double-click a file to read its code.",
      ),
      h(
        "p",
        { class: "muted" },
        "Dotted boxes are inferred: a rule concluded them, the files do not state them.",
      ),
    );
  }

  /** Details for a box: what it is, where that came from, concepts, why, and the agent review. */
  private showBox(b: DBox): void {
    const { design, rationale, review, index } = this.o;
    const el = b.element ? elementOf(design, b.element) : undefined;
    const nodes = el?.nodes ?? (b.nodeId ? [b.nodeId] : []);
    const within = (id: string): boolean =>
      nodes.some((n) => n === id || (n.startsWith("module:") && index.ancestors(id).includes(n)));
    const concepts = design.concepts.filter((c) => c.where.some(within));
    const why = rationale
      ? [...new Set(nodes.flatMap((n) => rationale.byNode[n] ?? []))]
          .map((id) => rationale.sources.find((x) => x.id === id))
          .filter((x): x is NonNullable<typeof x> => !!x)
          .slice(0, 4)
      : [];
    const reviews = (review?.items ?? []).filter((it) =>
      it.nodes.some((n) => n === b.id || nodes.includes(n) || within(n)),
    );
    const rels = this.scene?.edges.filter((e) => e.from === b.id || e.to === b.id) ?? [];
    const name = (id: string): string => this.scene?.boxes.find((x) => x.id === id)?.label ?? id;
    fill(
      this.detail,
      h("h3", null, b.label),
      h("p", { class: "muted" }, b.sub),
      h("p", null, h("span", { class: `prov prov-${b.provenance}` }, PROV_LABEL[b.provenance])),
      el ? h("p", null, el.description) : null,
      b.tags.length ? h("p", { class: "muted" }, `Roles: ${b.tags.join(", ")}`) : null,
      el?.deployedAs?.length
        ? h("p", { class: "muted" }, `Deployed as ${el.deployedAs.join(", ")} (from config)`)
        : null,
      h(
        "div",
        { class: "design-actions" },
        b.drill
          ? btn(
              "Zoom in",
              { class: "primary" },
              () => void this.navigate(b.drill!, { focus: this.o.ui.focus, box: b.id }),
            )
          : null,
        b.kind === "file" && b.nodeId ? btn("Read code", {}, () => this.openFile(b.nodeId!)) : null,
        b.nodeId ? btn("Show in graph", {}, () => this.o.onSelectNode(b.nodeId!)) : null,
      ),
      rels.length
        ? h(
            "section",
            null,
            h("h4", null, `Connections (${rels.length})`),
            h(
              "ul",
              { class: "design-list" },
              ...rels.map((r) =>
                h(
                  "li",
                  null,
                  r.from === b.id ? `→ ${name(r.to)}` : `← ${name(r.from)}`,
                  h("span", { class: "muted" }, ` ${r.label}`),
                ),
              ),
            ),
          )
        : null,
      concepts.length
        ? h(
            "section",
            null,
            h("h4", null, `Concepts (${concepts.length})`),
            h(
              "ul",
              { class: "design-list" },
              ...concepts.map((c) =>
                h(
                  "li",
                  null,
                  h("strong", null, c.name),
                  h("span", { class: "muted" }, ` ${c.detail}`),
                ),
              ),
            ),
          )
        : null,
      why.length
        ? h(
            "section",
            null,
            h("h4", null, "Why"),
            h(
              "ul",
              { class: "design-list" },
              ...why.map((w) =>
                h(
                  "li",
                  null,
                  h(
                    "span",
                    { class: "prov prov-documented" },
                    w.kind === "commit"
                      ? "Git history"
                      : w.kind === "comment"
                        ? "From code"
                        : "Documented",
                  ),
                  ` ${w.title}: `,
                  h("span", { class: "muted" }, w.excerpt.slice(0, 180)),
                ),
              ),
            ),
          )
        : null,
      reviews.length
        ? h(
            "section",
            null,
            h("h4", null, `Agent review (${reviews.length})`),
            h(
              "ul",
              { class: "design-list" },
              ...reviews.map((it) =>
                h(
                  "li",
                  null,
                  h(
                    "span",
                    { class: "prov prov-ai" },
                    it.cited ? "AI inference, cited" : "AI inference, unverified",
                  ),
                  ` ${it.type}${it.severity ? ` (${it.severity})` : ""}: `,
                  h("strong", null, it.title),
                  h("p", { class: "muted" }, it.body),
                ),
              ),
            ),
          )
        : null,
    );
  }

  // ------------------------------------------------------------------ sequences

  private sequenceFor(routeId: string): Sequence | undefined {
    if (!this.o.functions) return undefined;
    if (!this.seq_cache.has(routeId))
      this.seq_cache.set(routeId, buildSequence(this.o.index.model, this.o.functions, routeId));
    return this.seq_cache.get(routeId);
  }

  private renderSeq(main: HTMLElement): void {
    const { ui, index } = this.o;
    if (!this.o.functions) {
      put(
        main,
        h(
          "p",
          { class: "muted pad" },
          "Sequences need the function index. Run `buildrax scan` again, then rebuild this view.",
        ),
      );
      return;
    }
    const routes = index.model.nodes
      .filter((n) => n.kind === "route" && this.sequenceFor(n.id))
      .sort((a, b) => (a.name < b.name ? -1 : 1));
    if (!routes.length) {
      put(main, h("p", { class: "muted pad" }, "No endpoint with a handler function was found."));
      return;
    }
    if (!ui.route || !routes.some((r) => r.id === ui.route)) ui.route = routes[0]!.id;
    const pick = h(
      "select",
      { class: "design-route", "aria-label": "Endpoint" },
      ...routes.map((r) => {
        const o = h("option", { value: r.id }, `${r.name}  (${r.path ?? ""})`);
        if (r.id === ui.route) o.selected = true;
        return o;
      }),
    );
    pick.addEventListener("change", () => {
      ui.route = pick.value;
      this.o.onChange();
      this.render();
    });
    const seq = this.sequenceFor(ui.route)!;
    const play = btn("Play", { class: "primary" });
    const stepLbl = h("span", { class: "muted" });
    const holder = h("div", { class: "design-seq-stage" });
    const list = h("ol", { class: "design-steps" });
    put(
      main,
      h(
        "div",
        { class: "design-seq-bar" },
        pick,
        play,
        btn("◀", { "aria-label": "Previous step" }, () =>
          this.step(-1, seq, holder, list, stepLbl),
        ),
        btn("▶", { "aria-label": "Next step" }, () => this.step(1, seq, holder, list, stepLbl)),
        stepLbl,
      ),
      holder,
      list,
    );
    holder.append(this.drawSeq(seq));
    for (const m of seq.messages) {
      const label = (id: string): string => seq.participants.find((p) => p.id === id)?.label ?? id;
      const li = h(
        "li",
        { "data-n": String(m.n) },
        m.kind === "return"
          ? `${label(m.to)} ⟵ ${label(m.from)}: ${m.label}`
          : `${label(m.from)} ${m.kind === "async" ? "⇢" : "→"} ${label(m.to)}: ${m.label}`,
        m.evidence?.file ? h("span", { class: "muted" }, " · ") : "",
        m.evidence?.file
          ? btn(`${m.evidence.file}:${m.evidence.startLine ?? ""}`, { class: "link" }, () =>
              this.o.onOpenCode
                ? this.o.onOpenCode(m.evidence!.file!, m.evidence!.startLine ?? 1, m.label)
                : this.o.onSelectNode(`file:${m.evidence!.file}`),
            )
          : "",
      );
      li.addEventListener("click", () => {
        this.stopPlay();
        this.seq.step = m.n;
        this.highlight(holder, list, stepLbl, seq);
      });
      list.append(li);
    }
    if (seq.truncated)
      put(main, h("p", { class: "muted" }, "Cut short: more than 40 steps or 3 calls deep."));
    put(
      main,
      h(
        "p",
        { class: "muted" },
        "Static: one path through the code as written, not a recorded run. Calls are followed through imports; data steps are the proven ones.",
      ),
    );
    play.addEventListener("click", () => {
      if (this.seq.timer) {
        this.stopPlay();
        play.textContent = "Play";
        return;
      }
      play.textContent = "Pause";
      if (this.seq.step >= seq.messages.length) this.seq.step = 0;
      const tick = (): void => {
        if (!holder.isConnected) return this.stopPlay();
        if (this.seq.step >= seq.messages.length) {
          this.stopPlay();
          play.textContent = "Play";
          return;
        }
        this.seq.step++;
        this.highlight(holder, list, stepLbl, seq);
      };
      tick();
      this.seq.timer = window.setInterval(tick, this.o.motion() && !reducedMotion() ? 1100 : 1600);
    });
    this.seq.step = this.pending?.step ?? 0;
    this.highlight(holder, list, stepLbl, seq);
    fill(
      this.detail,
      h("h3", null, seq.route.name),
      h("p", null, `${seq.participants.length} participants, ${seq.messages.length} steps.`),
      h(
        "p",
        { class: "muted" },
        "Press Play to walk through the request one step at a time, or click a step. Dashed arrows are returns; the ⇢ arrow is a queue handing a job to a worker, later and outside the request.",
      ),
      seq.notFollowed
        ? h(
            "p",
            { class: "muted" },
            `${seq.notFollowed} call(s) were not followed (built-ins, packages, parameters).`,
          )
        : null,
    );
  }

  private step(
    d: number,
    seq: Sequence,
    holder: HTMLElement,
    list: HTMLElement,
    lbl: HTMLElement,
  ): void {
    this.stopPlay();
    this.seq.step = Math.max(0, Math.min(seq.messages.length, this.seq.step + d));
    this.highlight(holder, list, lbl, seq);
  }

  private stopPlay(): void {
    if (this.seq.timer) window.clearInterval(this.seq.timer);
    this.seq.timer = undefined;
    const p = this.el.querySelector<HTMLButtonElement>(".design-seq-bar .primary");
    if (p) p.textContent = "Play";
  }

  private highlight(holder: HTMLElement, list: HTMLElement, lbl: HTMLElement, seq: Sequence): void {
    const n = this.seq.step;
    lbl.textContent = n ? `Step ${n} of ${seq.messages.length}` : `${seq.messages.length} steps`;
    holder.querySelectorAll<SVGElement>(".s-msg").forEach((g) => {
      const k = Number(g.dataset["n"]);
      g.classList.toggle("s-done", n > 0 && k < n);
      g.classList.toggle("s-now", k === n);
      g.classList.toggle("s-later", n > 0 && k > n);
    });
    list
      .querySelectorAll<HTMLElement>("li")
      .forEach((li) => li.classList.toggle("on", Number(li.dataset["n"]) === n));
    holder.querySelector(".s-now")?.scrollIntoView?.({ block: "nearest", inline: "nearest" });
  }

  private drawSeq(seq: Sequence): SVGSVGElement {
    const lay = layoutSequence(seq);
    const svg = s("svg", {
      class: "design-svg design-seq",
      viewBox: `0 0 ${lay.width} ${lay.height}`,
      width: lay.width,
      height: lay.height,
      role: "img",
      "aria-label": `Sequence of ${seq.route.name}`,
    });
    svg.append(
      s(
        "defs",
        null,
        s(
          "marker",
          {
            id: "s-arrow",
            viewBox: "0 0 10 10",
            refX: 9,
            refY: 5,
            markerWidth: 11,
            markerHeight: 11,
            markerUnits: "userSpaceOnUse",
            orient: "auto-start-reverse",
          },
          s("path", { d: "M0,0 L10,5 L0,10 z", class: "d-arrowhead" }),
        ),
      ),
    );
    for (const p of seq.participants) {
      const x = lay.x.get(p.id)!;
      const w = lay.colW - 24;
      svg.append(
        s("line", { x1: x, y1: lay.head, x2: x, y2: lay.height - 10, class: "s-life" }),
        s(
          "g",
          { class: `s-head s-${p.kind}`, transform: `translate(${x - w / 2},8)` },
          s("rect", {
            width: w,
            height: lay.head - 16,
            rx: p.kind === "client" ? 20 : 8,
            class: "d-shape",
          }),
          s(
            "text",
            { x: w / 2, y: 22, "text-anchor": "middle", class: "d-title" },
            p.label.length > 26 ? `${p.label.slice(0, 25)}…` : p.label,
          ),
          s("text", { x: w / 2, y: 38, "text-anchor": "middle", class: "d-sub" }, p.sub),
        ),
      );
    }
    for (const m of seq.messages) {
      const x1 = lay.x.get(m.from)!;
      const x2 = lay.x.get(m.to)!;
      const y = lay.y.get(m.n)!;
      const dir = x2 >= x1 ? 1 : -1;
      const g = s("g", { class: `s-msg s-${m.kind}`, "data-n": String(m.n) });
      g.append(
        s("path", {
          d: `M${x1 + dir * 4},${y} L${x2 - dir * 6},${y}`,
          class: "s-arrow",
          "marker-end": "url(#s-arrow)",
        }),
        s("circle", { cx: Math.min(x1, x2) + 14, cy: y - 12, r: 9, class: "s-num" }),
        s(
          "text",
          { x: Math.min(x1, x2) + 14, y: y - 8.5, "text-anchor": "middle", class: "s-num-text" },
          String(m.n),
        ),
        s(
          "text",
          { x: (x1 + x2) / 2, y: y - 7, "text-anchor": "middle", class: "d-label" },
          labelText(m.label),
        ),
      );
      svg.append(g);
    }
    return svg;
  }

  // ------------------------------------------------------------------ data model

  private async renderErd(main: HTMLElement): Promise<void> {
    const erd = buildErd(this.o.index.model);
    if (!erd.groups.length) {
      put(
        main,
        h(
          "p",
          { class: "muted pad" },
          "No data models found. Supported: Prisma, TypeORM, Drizzle, Mongoose, Django, SQLAlchemy.",
        ),
      );
      return;
    }
    const names = new Map(erd.groups.flatMap((g) => g.entities.map((e) => [e.id, e] as const)));
    for (const g of erd.groups) {
      const scene: DScene = {
        focus: "erd",
        level: 3,
        title: g.name,
        boundary: {
          id: g.database || "none",
          label: g.name,
          sub: g.database ? "database" : "models with no database found",
        },
        boxes: g.entities.map((e) => ({
          id: e.id,
          label: e.name,
          sub: [e.table && e.table !== e.name ? `table ${e.table}` : "", e.orm]
            .filter(Boolean)
            .join(" · "),
          kind: "entity",
          lines: [
            ...e.fields
              .slice(0, 8)
              .map((f) => `${f.pk ? "★ " : ""}${f.name}${f.type ? `: ${f.type}` : ""}`),
            ...(e.fields.length > 8 || e.moreFields
              ? [`+${e.fields.length - 8 + (e.moreFields ?? 0)} more`]
              : []),
          ],
          inside: true,
          nodeId: e.id,
          provenance: "code" as const,
          tags: [],
        })),
        edges: erd.relations
          .filter(
            (r) => g.entities.some((e) => e.id === r.from) && g.entities.some((e) => e.id === r.to),
          )
          .map((r) => ({
            id: r.id,
            from: r.from,
            to: r.to,
            label: `${r.fields.join(", ")} ${r.many ? "1→*" : "*→1"}`,
            kinds: ["relates"],
          })),
        crumbs: [],
      };
      const lay = await layoutScene(scene);
      if (!main.isConnected) return;
      const svg = drawScene(scene, lay, this.o.ui.selected, {
        select: (b) => {
          this.o.ui.selected = b.id;
          const e = names.get(b.id);
          if (!e) return;
          const nm = (id: string): string => names.get(id)?.name ?? id;
          fill(
            this.detail,
            h("h3", null, e.name),
            h("p", { class: "muted" }, `${e.orm} model${e.table ? `, table ${e.table}` : ""}`),
            h(
              "p",
              null,
              h("span", { class: "prov prov-code" }, "From code"),
              e.file ? ` ${e.file}:${e.line ?? 1}` : "",
            ),
            h(
              "ul",
              { class: "design-list" },
              ...e.fields.map((f) =>
                h(
                  "li",
                  null,
                  `${f.pk ? "★ " : ""}${f.name}`,
                  h("span", { class: "muted" }, f.type ? ` ${f.type}` : ""),
                ),
              ),
            ),
            ...erd.relations
              .filter((r) => r.from === e.id)
              .map((r) =>
                h("p", null, `→ ${nm(r.to)} via ${r.fields.join(", ")}${r.many ? " (many)" : ""}`),
              ),
            e.readBy.length
              ? h("p", { class: "muted" }, `Read by ${e.readBy.map((f) => f.slice(5)).join(", ")}`)
              : null,
            e.writtenBy.length
              ? h(
                  "p",
                  { class: "muted" },
                  `Written by ${e.writtenBy.map((f) => f.slice(5)).join(", ")}`,
                )
              : null,
            h(
              "div",
              { class: "design-actions" },
              e.file && this.o.onOpenCode
                ? btn("Read code", {}, () => this.o.onOpenCode!(e.file!, e.line ?? 1, e.name))
                : null,
              btn("Show in graph", {}, () => this.o.onSelectNode(e.id)),
            ),
          );
        },
        open: (b) => {
          const e = names.get(b.id);
          if (e?.file && this.o.onOpenCode) this.o.onOpenCode(e.file, e.line ?? 1, e.name);
        },
      });
      put(
        main,
        h("div", { class: "design-stage design-erd" }, h("div", { class: "design-layer" }, svg)),
      );
      this.applyHighlight(main.lastElementChild ?? undefined);
    }
    put(
      main,
      h(
        "p",
        { class: "muted" },
        "★ primary key. Arrows point from the model holding the relation field. Only literal model and field names are read; nothing is executed.",
      ),
    );
    fill(
      this.detail,
      h("h3", null, "Data model"),
      h(
        "p",
        null,
        `${names.size} model(s), ${erd.relations.length} relation(s). Select a model to see its fields and the code that reads or writes it.`,
      ),
    );
  }

  // ------------------------------------------------------------------ concepts and scorecard

  private renderConcepts(main: HTMLElement): void {
    const { design, rationale, review } = this.o;
    const docTitle = (id: string): string =>
      rationale?.sources.find((x) => x.id === id)?.title ?? id;
    const cats = [...new Set(design.concepts.map((c) => c.category))];
    if (!cats.length) put(main, h("p", { class: "muted pad" }, "No concepts detected."));
    for (const cat of cats) {
      put(main, h("h3", { class: "design-cat" }, cat));
      for (const c of design.concepts.filter((x) => x.category === cat)) {
        const reviews = (review?.items ?? []).filter((it) => it.concept === c.id);
        put(
          main,
          h(
            "article",
            { class: "design-card" },
            h(
              "h4",
              null,
              c.name,
              " ",
              h("span", { class: `prov prov-${c.provenance}` }, PROV_LABEL[c.provenance]),
            ),
            h("p", null, c.summary),
            h("p", { class: "design-found" }, h("strong", null, "Here: "), c.detail),
            c.where.length
              ? h(
                  "p",
                  { class: "muted" },
                  "Where: ",
                  ...c.where
                    .slice(0, 6)
                    .flatMap((id, i) => [
                      i ? ", " : "",
                      btn(this.o.index.node(id)?.name ?? id, { class: "link" }, () =>
                        this.o.onSelectNode(id),
                      ),
                    ]),
                )
              : null,
            c.documentedBy?.length
              ? h(
                  "p",
                  { class: "muted" },
                  h("span", { class: "prov prov-documented" }, "Documented"),
                  ` ${c.documentedBy.map(docTitle).join("; ")}`,
                )
              : null,
            ...reviews.map((it) =>
              h(
                "p",
                { class: "muted" },
                h(
                  "span",
                  { class: "prov prov-ai" },
                  it.cited ? "AI inference, cited" : "AI inference, unverified",
                ),
                ` ${it.title}`,
              ),
            ),
          ),
        );
      }
    }
    fill(
      this.detail,
      h("h3", null, "Concepts"),
      h(
        "p",
        null,
        `${design.concepts.length} system-design concepts found in this repository, each with the evidence it was found from.`,
      ),
      h(
        "p",
        { class: "muted" },
        "The explanations are fixed text, the same for every repository. What was found here is listed under each one.",
      ),
    );
  }

  private renderScore(main: HTMLElement): void {
    const { design } = this.o;
    const mark = { present: "✓", absent: "·", risk: "!", unknown: "?" } as const;
    const word = {
      present: "present",
      absent: "absent",
      risk: "risk",
      unknown: "unknown",
    } as const;
    for (const sm of design.scorecard.summary) {
      put(
        main,
        h(
          "h3",
          { class: "design-cat" },
          sm.category,
          h(
            "span",
            { class: "muted" },
            `  ${sm.present} present · ${sm.absent} absent · ${sm.risk} risk${sm.unknown ? ` · ${sm.unknown} unknown` : ""}`,
          ),
        ),
      );
      const ul = h("ul", { class: "design-checks" });
      for (const c of design.scorecard.checks.filter((x) => x.category === sm.category))
        ul.append(
          h(
            "li",
            { class: `check-${c.status}` },
            h("span", { class: "check-mark", "aria-label": word[c.status] }, mark[c.status]),
            h("strong", null, c.label),
            h("span", { class: "muted" }, ` ${c.detail}`),
            c.where[0]
              ? btn(" show", { class: "link" }, () => this.o.onSelectNode(c.where[0]!))
              : "",
          ),
        );
      put(main, ul);
    }
    put(main, h("p", { class: "muted" }, ABSENT_NOTE));
    fill(
      this.detail,
      h("h3", null, "Non-functional scorecard"),
      h(
        "p",
        null,
        "What a static scan found for reliability, scalability, performance, security, observability, maintainability and data. Counts, not grades.",
      ),
      h(
        "p",
        { class: "muted" },
        "✓ present with evidence · absent: not seen by the scan · ! risk found · ? needs `buildrax research --online`.",
      ),
    );
  }

  // ------------------------------------------------------------------ guided tour

  private pending: TourView | undefined;
  private tourTimer: number | undefined;

  get touring(): boolean {
    return this.o.ui.tour !== undefined;
  }

  startTour(): void {
    this.goStop(0);
  }

  endTour(): void {
    this.stopTour();
    this.o.ui.tour = undefined;
    this.pending = undefined;
    this.o.onChange();
    this.render();
  }

  tourStep(d: number): void {
    const n = this.o.tour?.stops.length ?? 0;
    if (this.o.ui.tour === undefined || !n) return;
    const next = this.o.ui.tour + d;
    if (next < 0 || next >= n) return;
    this.goStop(next);
  }

  private stopTour(): void {
    if (this.tourTimer) window.clearTimeout(this.tourTimer);
    this.tourTimer = undefined;
  }

  /** Show a stop: switch tab, zoom (animated) or step, then highlight what it talks about. */
  private goStop(i: number): void {
    const stop = this.o.tour?.stops[i];
    if (!stop) return;
    const { ui } = this.o;
    const v = stop.view;
    const sameTab = ui.tab === v.tab && this.el.querySelector(".design-body");
    ui.tour = i;
    ui.selected = undefined;
    this.pending = v;
    if (v.route) ui.route = v.route;
    // Same architecture tab: zoom in place so the transition shows where we are going.
    if (sameTab && v.tab === "arch" && v.focus && this.stage?.isConnected) {
      const from = ui.focus;
      const box = this.scene?.boxes.find((b) => b.drill === v.focus)?.id;
      this.refreshTourCard();
      if (v.focus !== from) void this.navigate(v.focus, { focus: from, ...(box ? { box } : {}) });
      else this.applyHighlight(this.layer);
      this.o.onChange();
      return;
    }
    if (
      sameTab &&
      v.tab === "seq" &&
      this.el.querySelector(".design-seq-stage") &&
      this.el.querySelector<HTMLSelectElement>(".design-route")?.value === v.route
    ) {
      this.seq.step = v.step ?? 0;
      const holder = this.el.querySelector<HTMLElement>(".design-seq-stage")!;
      const list = this.el.querySelector<HTMLElement>(".design-steps")!;
      const lbl = this.el.querySelector<HTMLElement>(".design-seq-bar .muted")!;
      const seq = this.sequenceFor(v.route!);
      if (seq) this.highlight(holder, list, lbl, seq);
      this.refreshTourCard();
      this.o.onChange();
      return;
    }
    ui.tab = v.tab;
    if (v.focus) ui.focus = v.focus;
    this.o.onChange();
    this.render();
  }

  /** Emphasise the stop's boxes and dim the rest (nothing when the stop names no boxes). */
  private applyHighlight(scope: Element | undefined): void {
    const ids = this.o.ui.tour !== undefined ? (this.pending?.highlight ?? []) : [];
    const boxes = scope?.querySelectorAll<SVGElement>(".d-box") ?? [];
    for (const b of boxes) {
      const on = ids.includes(b.dataset["id"] ?? "");
      b.classList.toggle("d-tour", on);
      b.classList.toggle("d-dim", ids.length > 0 && !on);
    }
  }

  private refreshTourCard(): void {
    const card = this.tourCard();
    const old = this.el.querySelector(".design-tour");
    if (old) old.replaceWith(card);
    else this.tourSlot.append(card);
    const b = this.el.querySelector(".design-tour-btn");
    if (b) b.textContent = "End tour";
  }

  private tourCard(): HTMLElement {
    const tour = this.o.tour!;
    const i = this.o.ui.tour ?? 0;
    const stop = tour.stops[i]!;
    const playing = !!this.tourTimer;
    const play = btn(playing ? "Pause" : "Play", { class: "primary" }, () => {
      if (this.tourTimer) {
        this.stopTour();
        this.refreshTourCard();
        return;
      }
      const tick = (): void => {
        const cur = this.o.ui.tour;
        if (cur === undefined || cur >= tour.stops.length - 1 || !this.el.isConnected) {
          this.stopTour();
          this.refreshTourCard();
          return;
        }
        this.goStop(cur + 1);
        schedule();
      };
      const schedule = (): void => {
        const words = (tour.stops[this.o.ui.tour ?? 0]?.lines ?? []).reduce(
          (n, l) => n + l.text.split(/\s+/).length,
          0,
        );
        this.tourTimer = window.setTimeout(tick, Math.min(14000, 2500 + words * 260));
        this.refreshTourCard();
      };
      schedule();
    });
    return h(
      "section",
      { class: "design-tour", role: "dialog", "aria-label": "Guided tour", "aria-live": "polite" },
      h(
        "div",
        { class: "design-tour-head" },
        h("span", { class: "design-level" }, `Tour · ${i + 1} / ${tour.stops.length}`),
        btn(
          "×",
          { class: "design-tour-close", "aria-label": "End tour", title: "End tour (Esc)" },
          () => this.endTour(),
        ),
      ),
      h("h3", null, stop.title),
      h(
        "ul",
        { class: "design-list" },
        ...stop.lines.map((l) =>
          h(
            "li",
            null,
            l.text,
            " ",
            h("span", { class: `prov prov-${l.provenance}` }, PROV_LABEL[l.provenance]),
          ),
        ),
      ),
      h(
        "div",
        { class: "design-tour-bar" },
        btn(
          "◀ Back",
          { "aria-label": "Previous stop", ...(i === 0 ? { disabled: "" } : {}) },
          () => {
            this.stopTour();
            this.tourStep(-1);
          },
        ),
        play,
        btn(
          "Next ▶",
          { "aria-label": "Next stop", ...(i >= tour.stops.length - 1 ? { disabled: "" } : {}) },
          () => {
            this.stopTour();
            this.tourStep(1);
          },
        ),
        h(
          "div",
          { class: "design-tour-dots", "aria-hidden": "true" },
          ...tour.stops.map((_, k) => h("span", { class: k === i ? "on" : k < i ? "done" : "" })),
        ),
      ),
    );
  }

  /** Zoom out one level (keyboard). */
  zoomOut(): void {
    const up = parentFocus(this.o.design, this.o.ui.focus);
    if (up && this.o.ui.tab === "arch") void this.navigate(up, { focus: this.o.ui.focus });
  }

  dispose(): void {
    this.stopPlay();
    this.stopTour();
    this.navSeq++;
  }
}
