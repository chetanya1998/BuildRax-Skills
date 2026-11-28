import ElkBundled from "elkjs/lib/elk.bundled.js";
import type { ELK as ElkApi, ElkExtendedEdge, ElkNode } from "elkjs/lib/elk-api.js";
import type { Sequence } from "@buildrax/design";
import type { Box } from "./blueprint-layout.js";
import type { Pt } from "./geometry.js";
import type { DBox, DScene } from "./design-scene.js";

const elk = new (ElkBundled as unknown as new () => ElkApi)();

export interface DiagramLayout {
  width: number;
  height: number;
  boxes: Map<string, Box>;
  boundary?: Box;
  routes: Map<string, Pt[]>;
  /** Edge label centre points. */
  labels: Map<string, { x: number; y: number; w: number }>;
}

export const LINE_H = 15;
const BOUNDARY = "boundary:";

/** Box size from its label, second line and listed lines. */
export function boxSize(b: Pick<DBox, "label" | "sub" | "lines" | "kind">): {
  w: number;
  h: number;
} {
  const longest = Math.max(
    b.label.length * 8,
    b.sub.length * 6.2,
    ...b.lines.map((l) => l.length * 6.4),
  );
  const w = Math.round(Math.min(300, Math.max(b.kind === "person" ? 130 : 160, longest + 34)));
  const h =
    54 +
    (b.lines.length ? b.lines.length * LINE_H + 8 : 0) +
    (b.kind === "datastore" || b.kind === "queue" ? 10 : b.kind === "person" ? 18 : 0);
  return { w, h };
}

/** Width of an edge label (truncated to 40 characters when drawn). */
export const labelText = (s: string): string => (s.length > 40 ? `${s.slice(0, 39)}…` : s);
const labelWidth = (s: string): number => Math.round(labelText(s).length * 6.1 + 10);

/**
 * Layered top-down layout of a design scene: people and callers above, the boundary with its
 * boxes in the middle, data stores and services below. Arrows are orthogonal with their labels
 * placed by ELK.
 */
export async function layoutScene(scene: DScene): Promise<DiagramLayout> {
  const boundary: ElkNode | undefined = scene.boundary
    ? {
        id: BOUNDARY + scene.boundary.id,
        children: [],
        layoutOptions: {
          "elk.padding": "[top=44,left=24,bottom=24,right=24]",
          "elk.nodeSize.constraints": "[MINIMUM_SIZE]",
          "elk.nodeSize.minimum": `(${Math.max(220, scene.boundary.label.length * 9 + 120)}, 120)`,
        },
      }
    : undefined;
  const root: ElkNode = {
    id: "root",
    layoutOptions: {
      "elk.algorithm": "layered",
      "elk.direction": "DOWN",
      "elk.edgeRouting": "ORTHOGONAL",
      "elk.hierarchyHandling": "INCLUDE_CHILDREN",
      "elk.layered.spacing.nodeNodeBetweenLayers": "70",
      "elk.spacing.nodeNode": "34",
      "elk.spacing.edgeLabel": "4",
      "elk.edgeLabels.placement": "CENTER",
      "elk.layered.edgeLabels.sideSelection": "ALWAYS_UP",
      "elk.layered.nodePlacement.strategy": "NETWORK_SIMPLEX",
    },
    children: boundary ? [boundary] : [],
    edges: scene.edges.map((e): ElkExtendedEdge => ({
      id: e.id,
      sources: [e.from],
      targets: [e.to],
      labels: e.label
        ? [
            {
              id: `${e.id}:label`,
              text: labelText(e.label),
              width: labelWidth(e.label),
              height: 14,
            },
          ]
        : [],
    })),
  };
  for (const b of scene.boxes) {
    const { w, h } = boxSize(b);
    const leaf: ElkNode = { id: b.id, width: w, height: h };
    if (b.inside && boundary) boundary.children!.push(leaf);
    else root.children!.push(leaf);
  }
  const out = await elk.layout(root);
  const abs = new Map<string, Box>([
    ["root", { x: 0, y: 0, w: out.width ?? 0, h: out.height ?? 0 }],
  ]);
  const res: DiagramLayout = {
    width: out.width ?? 0,
    height: out.height ?? 0,
    boxes: new Map(),
    routes: new Map(),
    labels: new Map(),
  };
  const edges: ElkExtendedEdge[] = [...(out.edges ?? [])];
  const walk = (node: ElkNode, ox: number, oy: number): void => {
    for (const c of node.children ?? []) {
      const box = { x: ox + (c.x ?? 0), y: oy + (c.y ?? 0), w: c.width ?? 0, h: c.height ?? 0 };
      abs.set(c.id, box);
      if (c.id.startsWith(BOUNDARY)) res.boundary = box;
      else res.boxes.set(c.id, box);
      edges.push(...(c.edges ?? []));
      walk(c, box.x, box.y);
    }
  };
  walk(out, 0, 0);
  for (const e of edges) {
    const s = e.sections?.[0];
    if (!s) continue;
    const container = (e as ElkExtendedEdge & { container?: string }).container ?? "root";
    const off = abs.get(container) ?? { x: 0, y: 0 };
    const shift = (p: Pt): Pt => ({ x: p.x + off.x, y: p.y + off.y });
    res.routes.set(e.id, [
      shift(s.startPoint),
      ...(s.bendPoints ?? []).map(shift),
      shift(s.endPoint),
    ]);
    const l = e.labels?.[0];
    if (l && l.x !== undefined && l.y !== undefined)
      res.labels.set(e.id, {
        x: off.x + l.x + (l.width ?? 0) / 2,
        y: off.y + l.y + (l.height ?? 0) / 2,
        w: l.width ?? 0,
      });
  }
  return res;
}

export interface SeqLayout {
  width: number;
  height: number;
  /** Lifeline centre x per participant. */
  x: Map<string, number>;
  /** y of each message (by step number). */
  y: Map<number, number>;
  head: number;
  colW: number;
}

/** Columns for participants, one row per message. Pure arithmetic, no ELK. */
export function layoutSequence(seq: Sequence): SeqLayout {
  const colW = Math.max(
    150,
    ...seq.participants.map((p) => Math.min(240, p.label.length * 7.4 + 30)),
  );
  const head = 64;
  const rowH = 40;
  const x = new Map(
    seq.participants.map((p, i) => [p.id, Math.round(colW / 2 + i * colW + 10)] as const),
  );
  const y = new Map(seq.messages.map((m, i) => [m.n, head + 34 + i * rowH] as const));
  return {
    width: Math.round(seq.participants.length * colW + 20),
    height: head + 54 + seq.messages.length * rowH,
    x,
    y,
    head,
    colW,
  };
}
