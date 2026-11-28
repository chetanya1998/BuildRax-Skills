import type { GraphIndex } from "@buildrax/graph";
import type { C4Element, DesignModel, Provenance } from "@buildrax/design";
import type { FnEntry } from "@buildrax/ir";

/** "context" (C1), "c4:system" (C2), a container id (C3) or a component id (C4, code). */
export type DesignFocus = string;

export interface DBox {
  id: string;
  label: string;
  /** Second line: technology or kind. */
  sub: string;
  /** Element kind for styling: person, system, app, datastore, queue, component, file, … */
  kind: string;
  /** Lines listed inside the box (functions of a file). */
  lines: string[];
  /** Inside the boundary of the diagram. */
  inside: boolean;
  /** Focus to zoom into when the box is opened. */
  drill?: string;
  /** Model node to select in the graph. */
  nodeId?: string;
  /** C4 element this box stands for (details panel). */
  element?: string;
  provenance: Provenance;
  tags: string[];
}

export interface DEdge {
  id: string;
  from: string;
  to: string;
  label: string;
  kinds: string[];
  async?: boolean;
}

export interface DScene {
  focus: DesignFocus;
  level: 1 | 2 | 3 | 4;
  title: string;
  boundary?: { id: string; label: string; sub: string };
  boxes: DBox[];
  edges: DEdge[];
  /** Path from the context down to this focus. */
  crumbs: { focus: DesignFocus; label: string }[];
  /** Shown under the diagram (deployment not tied to a folder, truncation). */
  note?: string;
}

export const MAX_FILES = 30;
const MAX_LINES = 6;

const techLine = (e: C4Element): string =>
  [
    e.kind === "app" || e.kind === "worker" || e.kind === "service" || e.kind === "library"
      ? e.kind
      : "",
    ...e.technology.slice(0, 3),
  ]
    .filter(Boolean)
    .join(" · ");

function boxOf(e: C4Element, inside: boolean, drillable: boolean): DBox {
  return {
    id: e.id,
    label: e.name,
    sub:
      e.kind === "person"
        ? "person (inferred)"
        : e.kind === "external-system"
          ? "external service"
          : techLine(e) || e.kind,
    kind: e.kind,
    lines: [],
    inside,
    ...(drillable ? { drill: e.id } : {}),
    ...(e.nodes[0] && !e.nodes[0].startsWith("project:") ? { nodeId: e.nodes[0] } : {}),
    element: e.id,
    provenance: e.provenance,
    tags: e.tags,
  };
}

/** Element of the design by id. */
export const elementOf = (d: DesignModel, id: string): C4Element | undefined =>
  d.c4.elements.find((e) => e.id === id);

/** Crumbs from the context down to a focus. */
export function crumbsFor(d: DesignModel, focus: DesignFocus): DScene["crumbs"] {
  const out: DScene["crumbs"] = [{ focus: "context", label: "Context" }];
  if (focus === "context") return out;
  out.push({ focus: "c4:system", label: elementOf(d, "c4:system")?.name ?? "System" });
  const chain: C4Element[] = [];
  for (
    let e = elementOf(d, focus);
    e && e.id !== "c4:system";
    e = e.parent ? elementOf(d, e.parent) : undefined
  )
    chain.unshift(e);
  for (const e of chain) out.push({ focus: e.id, label: e.name });
  return out;
}

/** The focus one level up (context for the system). */
export function parentFocus(d: DesignModel, focus: DesignFocus): DesignFocus | undefined {
  if (focus === "context") return undefined;
  if (focus === "c4:system") return "context";
  return elementOf(d, focus)?.parent ?? "c4:system";
}

/** Aggregate relations onto the boxes shown (targets outside are mapped to their visible ancestor). */
function edgesFor(
  d: DesignModel,
  level: 1 | 2 | 3,
  shown: Set<string>,
  map: (id: string) => string | undefined,
): DEdge[] {
  const out = new Map<string, DEdge>();
  for (const r of d.c4.relations) {
    if (r.level !== level) continue;
    const from = map(r.from);
    const to = map(r.to);
    if (!from || !to || from === to || !shown.has(from) || !shown.has(to)) continue;
    const id = `${from}->${to}`;
    const prev = out.get(id);
    if (prev) {
      prev.kinds = [...new Set([...prev.kinds, ...r.kinds])].sort();
      if (!prev.label.includes(r.label)) prev.label = `${prev.label}; ${r.label}`;
    } else
      out.set(id, {
        id,
        from,
        to,
        label: r.label,
        kinds: [...r.kinds],
        ...(r.kinds.includes("consumes") && r.kinds.length === 1 ? { async: true } : {}),
      });
  }
  return [...out.values()].sort((a, b) => (a.id < b.id ? -1 : 1));
}

/** Container (level 2) holding an element, or the element itself if it is one. */
function containerOf(d: DesignModel, id: string): string | undefined {
  let e = elementOf(d, id);
  while (e && e.level > 2 && e.parent) e = elementOf(d, e.parent);
  return e?.id;
}

/** Scene for a focus: which boxes and arrows to draw. Pure (no layout, no DOM). */
export function sceneFor(
  d: DesignModel,
  index: GraphIndex,
  focus: DesignFocus,
  functionsOf: (path: string) => FnEntry[] | undefined,
): DScene {
  const crumbs = crumbsFor(d, focus);
  const children = (parent: string) => d.c4.elements.filter((e) => e.parent === parent);

  if (focus === "context") {
    const els = d.c4.elements.filter((e) => e.level === 1);
    const boxes = els.map((e) => boxOf(e, false, e.kind === "system"));
    return {
      focus,
      level: 1,
      title: "System context",
      boxes,
      edges: edgesFor(d, 1, new Set(boxes.map((b) => b.id)), (x) => x),
      crumbs,
    };
  }

  if (focus === "c4:system") {
    const inside = d.c4.elements.filter((e) => e.level === 2);
    const outside = d.c4.elements.filter(
      (e) => e.kind === "person" || e.kind === "external-system",
    );
    const boxes = [
      ...inside.map((e) =>
        boxOf(e, true, e.id.startsWith("c4:container:") && children(e.id).length > 0),
      ),
      ...outside.map((e) => boxOf(e, false, false)),
    ];
    const sys = elementOf(d, "c4:system");
    return {
      focus,
      level: 2,
      title: "Containers",
      boundary: { id: "c4:system", label: sys?.name ?? "System", sub: "system boundary" },
      boxes,
      edges: edgesFor(d, 2, new Set(boxes.map((b) => b.id)), (x) => x),
      crumbs,
      ...(d.c4.deployment.length
        ? { note: `Deployment not tied to a folder: ${d.c4.deployment.join(", ")}` }
        : {}),
    };
  }

  const el = elementOf(d, focus);
  if (el && el.level === 2) {
    const comps = children(el.id);
    const compIds = new Set(comps.map((c) => c.id));
    const boxes: DBox[] = comps.map((c) => boxOf(c, true, true));
    // Map other ends: components elsewhere become their container; stores and services stay.
    const map = (id: string): string | undefined => (compIds.has(id) ? id : containerOf(d, id));
    const others = new Set<string>();
    for (const r of d.c4.relations) {
      if (r.level !== 3) continue;
      if (compIds.has(r.from) && !compIds.has(r.to)) others.add(map(r.to)!);
      if (compIds.has(r.to) && !compIds.has(r.from)) others.add(map(r.from)!);
    }
    for (const o of [...others].sort()) {
      const oe = elementOf(d, o);
      if (oe && o !== el.id) boxes.push(boxOf(oe, false, oe.id.startsWith("c4:container:")));
    }
    return {
      focus,
      level: 3,
      title: `Components of ${el.name}`,
      boundary: { id: el.id, label: el.name, sub: techLine(el) || el.kind },
      boxes,
      edges: edgesFor(d, 3, new Set(boxes.map((b) => b.id)), map),
      crumbs,
    };
  }

  if (el && el.level === 3) {
    // Code level: the component's files, each with its functions.
    const container = el.parent ? elementOf(d, el.parent) : undefined;
    const packageModules = new Set(
      index.model.nodes.filter((n) => n.kind === "module" && n.meta?.["package"]).map((n) => n.id),
    );
    const containerModule = container?.nodes[0];
    const files = (
      el.nodes[0]?.startsWith("module:")
        ? index.descendants(el.nodes[0]).filter((id) => {
            if (index.node(id)?.kind !== "file") return false;
            // Skip files of nested packages (they are their own containers).
            return !index
              .ancestors(id)
              .some((a) => packageModules.has(a) && a !== containerModule && a !== el.nodes[0]);
          })
        : el.nodes.filter((id) => id.startsWith("file:"))
    ).sort();
    const shown = files.slice(0, MAX_FILES);
    const fileSet = new Set(shown);
    const boxes: DBox[] = shown.map((id) => {
      const n = index.node(id)!;
      const fns = functionsOf(n.path ?? "") ?? [];
      const lines = fns
        .slice(0, MAX_LINES)
        .map(
          (f) =>
            `${f.name}()${f.routes?.length ? " ⇢ handler" : ""}${f.ops.length ? ` · ${f.ops.length} data` : ""}`,
        );
      if (fns.length > MAX_LINES) lines.push(`+${fns.length - MAX_LINES} more`);
      return {
        id,
        label: n.name,
        sub: n.path ?? "",
        kind: "file",
        lines,
        inside: true,
        nodeId: id,
        provenance: "code" as const,
        tags: [],
      };
    });
    // Arrows: imports between these files; data and imports leaving the component.
    const edges = new Map<string, DEdge>();
    const outside = new Map<string, DBox>();
    const compOfFile = (fileId: string): string | undefined => {
      const comps = d.c4.elements.filter((e) => e.level === 3);
      const direct = comps.find((c) => c.nodes.includes(fileId));
      if (direct) return direct.id;
      const anc = index.ancestors(fileId);
      return comps.find((c) => c.nodes[0]?.startsWith("module:") && anc.includes(c.nodes[0]))?.id;
    };
    for (const f of shown)
      for (const e of index.out(f)) {
        let to: string | undefined;
        if (fileSet.has(e.to)) to = e.to;
        else {
          const target = index.node(e.to);
          if (!target) continue;
          const store = d.c4.elements.find(
            (x) =>
              (x.kind === "datastore" || x.kind === "queue" || x.kind === "external-system") &&
              x.nodes[0] === e.to,
          );
          const other = target.kind === "file" ? compOfFile(e.to) : undefined;
          const elId = store?.id ?? other;
          if (!elId || elId === el.id) continue;
          const oe = elementOf(d, elId);
          if (!oe) continue;
          if (!outside.has(elId)) outside.set(elId, boxOf(oe, false, oe.level === 3));
          to = elId;
        }
        if (to === f) continue;
        const id = `${f}->${to}`;
        const prev = edges.get(id);
        if (prev) {
          if (!prev.kinds.includes(e.kind)) prev.kinds.push(e.kind);
        } else edges.set(id, { id, from: f, to, label: "", kinds: [e.kind] });
      }
    for (const e of edges.values()) {
      const data = e.kinds.filter(
        (k) => k === "reads" || k === "writes" || k === "publishes" || k === "consumes",
      );
      e.label = data.length ? data.join(", ") : e.kinds.includes("uses") ? "uses" : "imports";
      e.kinds.sort();
    }
    return {
      focus,
      level: 4,
      title: `Code in ${el.name}`,
      boundary: { id: el.id, label: el.name, sub: "component" },
      boxes: [...boxes, ...[...outside.values()].sort((a, b) => (a.id < b.id ? -1 : 1))],
      edges: [...edges.values()].sort((a, b) => (a.id < b.id ? -1 : 1)),
      crumbs,
      ...(files.length > MAX_FILES
        ? { note: `Showing ${MAX_FILES} of ${files.length} files.` }
        : {}),
    };
  }

  return sceneFor(d, index, "context", functionsOf);
}
