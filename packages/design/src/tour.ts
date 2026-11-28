import type { FunctionsFile, Model, RationaleFile, ReviewFile } from "@buildrax/ir";
import type { DesignModel } from "./design.js";
import { buildErd } from "./erd.js";
import { buildSequence, type SeqMessage, type Sequence } from "./sequence.js";
import type { C4Element, Provenance } from "./types.js";

/** What the viewer shows at a stop. */
export interface TourView {
  tab: "arch" | "seq" | "erd" | "concepts" | "score";
  /** Architecture zoom focus ("context", "c4:system", a container or component id). */
  focus?: string;
  /** Boxes to highlight (element or entity ids). */
  highlight?: string[];
  /** Sequence: endpoint and step to show. */
  route?: string;
  step?: number;
}

export interface TourLine {
  text: string;
  provenance: Provenance;
}

export interface TourStop {
  id: string;
  title: string;
  lines: TourLine[];
  view: TourView;
}

export interface Tour {
  repo: string;
  /** Date of the scan the tour describes. */
  scannedAt: string;
  stops: TourStop[];
}

const MAX_CONTAINERS = 5;
const MAX_REQUEST_STEPS = 10;

const plural = (n: number, one: string, many = `${one}s`): string => `${n} ${n === 1 ? one : many}`;
const list = (xs: string[], max = 4): string => {
  const shown = xs.slice(0, max);
  const more = xs.length - shown.length;
  if (more > 0) return `${shown.join(", ")} and ${plural(more, "more", "more")}`;
  if (shown.length <= 1) return shown.join("");
  return `${shown.slice(0, -1).join(", ")} and ${shown.at(-1)}`;
};
const a = (word: string): string => (/^[aeiou]/i.test(word) ? `an ${word}` : `a ${word}`);
const KIND_WORD: Record<string, string> = {
  app: "application",
  worker: "background worker",
  service: "service",
  library: "shared library",
};
const shortFile = (p: string): string => p.split("/").slice(-2).join("/");
const fnFile = (id: string): string => id.slice(3, id.lastIndexOf("#"));

/** A risk check named by the problem, not by the healthy condition it tests. */
function riskName(id: string, label: string): string {
  const names: Record<string, string> = {
    "maintainability:circular-imports": "Circular imports",
    "maintainability:hub-files": "Files everything depends on",
    "maintainability:unresolved-imports": "Unresolved imports",
    "maintainability:layer-direction": "Layers inverted",
    "security:known-advisories": "Known security advisories",
    "security:supported-runtimes": "End-of-life versions",
  };
  if (names[id]) return names[id]!;
  if (id.startsWith("data:shared-database:"))
    return `Shared database (${label.replace(/^One service writes to /, "")})`;
  return label;
}

/** "reads, writes (orders)" + "PostgreSQL" → "It reads and writes orders in PostgreSQL." */
function dataSentence(label: string, target: string, queue: boolean): string {
  const m = /^(.*?)(?: \((.*)\))?$/.exec(label);
  const verbs = (m?.[1] ?? label).split(/,\s*/).filter(Boolean);
  const what = m?.[2] ? `${m[2]} ` : "";
  const v = verbs.length > 1 ? `${verbs.slice(0, -1).join(", ")} and ${verbs.at(-1)}` : verbs[0];
  return `It ${v} ${what}${queue ? "on" : "in"} ${target}.`;
}

/** Score of an endpoint's sequence: data steps and async hand-offs make the best example. */
function interest(s: Sequence): number {
  return s.messages.reduce(
    (n, m) => n + (m.kind === "data" ? 2 : m.kind === "async" ? 3 : m.kind === "call" ? 1 : 0),
    0,
  );
}

/** One sequence step in plain words. */
function stepText(s: Sequence, m: SeqMessage): string {
  const p = (id: string) => s.participants.find((x) => x.id === id);
  const who = (id: string): string => {
    const x = p(id);
    if (!x) return id;
    return x.kind === "function" ? `${x.label} (${shortFile(fnFile(x.id))})` : x.label;
  };
  const what = m.label.replace(/^(reads|writes|publishes)\s*/, "").trim();
  if (m.from === "client")
    return `The ${p("client")?.label.toLowerCase() ?? "client"} sends ${s.route.name}; ${who(m.to)} handles it.`;
  if (m.to === "client") return `${who(m.from)} sends the response back.`;
  if (m.kind === "async")
    return `Later, outside the request, ${who(m.from)} hands the job to ${who(m.to)}.`;
  if (m.kind === "return") return `${who(m.from)} returns to ${who(m.to)}.`;
  if (m.kind === "data") {
    if (m.label.startsWith("publishes"))
      return `${who(m.from)} puts a job on ${who(m.to)}${what ? ` (${what})` : ""} and does not wait for it.`;
    if (m.label.startsWith("reads"))
      return `${who(m.from)} reads ${what || "data"} from ${who(m.to)}.`;
    if (m.label.startsWith("writes"))
      return `${who(m.from)} writes ${what || "data"} to ${who(m.to)}.`;
  }
  return `${who(m.from)} calls ${m.label.replace(/\(\)$/, "")} in ${who(m.to)}.`;
}

/**
 * A guided tour of today's scan, in plain words. Every sentence is built from counts, names and
 * relations in the design model (no AI); each carries its provenance. Imported agent review items
 * appear only in their own stop, labelled as AI inference.
 */
export function buildTour(input: {
  design: DesignModel;
  model: Model;
  functions?: FunctionsFile;
  rationale?: RationaleFile;
  review?: ReviewFile;
}): Tour {
  const { design: d, model, functions, rationale, review } = input;
  const els = d.c4.elements;
  const el = (id: string): C4Element | undefined => els.find((e) => e.id === id);
  const name = (id: string): string => el(id)?.name ?? id;
  const containers = els.filter((e) => e.level === 2 && e.id.startsWith("c4:container:"));
  const stores = els.filter((e) => e.kind === "datastore" || e.kind === "queue");
  const externals = els.filter((e) => e.kind === "external-system");
  const people = els.filter((e) => e.kind === "person");
  const rel2 = d.c4.relations.filter((r) => r.level === 2);
  const routes = model.nodes.filter((n) => n.kind === "route");
  const api = routes.filter((r) => r.meta?.["type"] !== "page");
  const pages = routes.length - api.length;
  const stops: TourStop[] = [];
  const code = (text: string): TourLine => ({ text, provenance: "code" });

  // 1. What this is
  const apps = containers.filter((c) => c.kind !== "library");
  stops.push({
    id: "overview",
    title: `What ${d.repo} is`,
    lines: [
      code(
        `${d.repo} is made of ${plural(apps.length, "application")}${apps.length ? ` (${list(apps.map((c) => c.name))})` : ""}${containers.length > apps.length ? ` and ${plural(containers.length - apps.length, "shared library", "shared libraries")}` : ""}, written in ${list(model.meta.languages)}.`,
      ),
      ...(stores.length ? [code(`It keeps data in ${list(stores.map((s) => s.name))}.`)] : []),
      ...(externals.length
        ? [code(`It relies on outside services: ${list(externals.map((e) => e.name))}.`)]
        : []),
      {
        text: `This tour describes the scan of ${d.scannedAt.slice(0, 10)}. Every sentence comes from the code, config or docs and says which.`,
        provenance: "inferred",
      },
    ],
    view: { tab: "arch", focus: "context" },
  });

  // 2. Who uses it
  if (people.length)
    stops.push({
      id: "users",
      title: "Who uses it",
      lines: [
        code(
          `It answers ${plural(api.length, "HTTP endpoint")}${pages ? ` and serves ${plural(pages, "page")}` : ""} across ${plural(new Set(routes.map((r) => String(r.meta?.["framework"] ?? ""))).size, "framework")}.`,
        ),
        {
          text: `Who calls them is not written in the code, so they appear as ${list(people.map((p) => `"${p.name}"`))}.`,
          provenance: "inferred",
        },
      ],
      view: { tab: "arch", focus: "context", highlight: people.map((p) => p.id) },
    });

  // 3. Building blocks
  if (containers.length) {
    const strongest = [...rel2]
      .filter((r) => r.from.startsWith("c4:container:"))
      .sort((x, y) => y.count - x.count || (x.id < y.id ? -1 : 1))
      .slice(0, 3);
    stops.push({
      id: "containers",
      title: "The building blocks",
      lines: [
        code(
          `Inside, there are ${plural(containers.length, "part")} that run or ship on their own: ${list(
            containers.map((c) => `${c.name} (${KIND_WORD[c.kind] ?? c.kind})`),
            6,
          )}.`,
        ),
        ...(stores.length
          ? [
              code(
                `Next to them: ${list(
                  stores.map(
                    (s) =>
                      `${s.name} (${s.kind === "queue" ? "queue" : (s.tags[0] ?? "data store")})`,
                  ),
                  6,
                )}.`,
              ),
            ]
          : []),
        ...strongest.map((r) => code(`${name(r.from)} → ${name(r.to)}: ${r.label}.`)),
        {
          text: "Open any box to zoom into it; the tour does this for the main parts next.",
          provenance: "inferred",
        },
      ],
      view: { tab: "arch", focus: "c4:system" },
    });
  }

  // 4. Main parts
  const routesIn = (c: C4Element, kind: "http" | "page" = "http"): number =>
    d.c4.relations
      .filter(
        (r) =>
          r.level === 2 &&
          r.to === c.id &&
          r.from.startsWith("c4:person:") &&
          r.kinds.includes(kind),
      )
      .reduce((n, r) => n + r.count, 0);
  const weight = (c: C4Element): number =>
    routesIn(c) * 2 +
    rel2.filter((r) => r.from === c.id && !r.to.startsWith("c4:container:")).length * 3 +
    (c.files ?? 0) / 10;
  const main = [...containers]
    .sort((x, y) => weight(y) - weight(x) || (x.id < y.id ? -1 : 1))
    .slice(0, MAX_CONTAINERS);
  for (const c of main) {
    const out = rel2.filter((r) => r.from === c.id);
    const data = out.filter((r) =>
      r.kinds.some((k) => k === "reads" || k === "writes" || k === "publishes" || k === "consumes"),
    );
    const uses = out.filter((r) => !data.includes(r) && !r.to.startsWith("c4:container:"));
    const deps = out.filter((r) => r.to.startsWith("c4:container:"));
    const comps = els.filter((e) => e.parent === c.id);
    const endpoints = routesIn(c);
    const pageCount = routesIn(c, "page");
    const concepts = d.concepts
      .filter((k) => k.id !== "monorepo")
      .filter((k) =>
        k.where.some(
          (w) =>
            c.nodes.includes(w) ||
            model.nodes
              .find((n) => n.id === w)
              ?.path?.startsWith(`${c.nodes[0]?.replace(/^module:/, "")}/`),
        ),
      );
    stops.push({
      id: `part:${c.id}`,
      title: `${c.name}: ${a(KIND_WORD[c.kind] ?? c.kind)}`,
      lines: [
        code(
          `${c.name} is ${a(KIND_WORD[c.kind] ?? c.kind)}${c.technology.length ? ` built with ${list(c.technology, 3)}` : ""}, with ${list([plural(c.files ?? 0, "file"), endpoints ? plural(endpoints, "endpoint") : "", pageCount ? plural(pageCount, "page") : ""].filter(Boolean))}.`,
        ),
        ...data.map((r) => code(dataSentence(r.label, name(r.to), el(r.to)?.kind === "queue"))),
        ...(uses.length ? [code(`It uses ${list(uses.map((r) => name(r.to)))}.`)] : []),
        ...(deps.length
          ? [code(`It imports code from ${list(deps.map((r) => name(r.to)))}.`)]
          : []),
        ...(c.deployedAs?.length
          ? [{ text: `It is deployed as ${list(c.deployedAs)}.`, provenance: "config" as const }]
          : []),
        ...(comps.length > 1
          ? [
              code(
                `Its code is organised in ${plural(comps.length, "folder")}: ${list(comps.map((x) => x.name))}.`,
              ),
            ]
          : []),
        ...(concepts.length
          ? [code(`Concepts found in it: ${list(concepts.map((k) => k.name))}.`)]
          : []),
      ],
      view: {
        tab: "arch",
        focus: comps.length ? c.id : "c4:system",
        highlight: comps.length ? comps.map((x) => x.id) : [c.id],
      },
    });
  }

  // 5. Where the data lives
  if (stores.length) {
    const lines: TourLine[] = [];
    for (const s of stores) {
      const into = rel2.filter((r) => r.to === s.id && r.from.startsWith("c4:container:"));
      const writers = into
        .filter((r) => r.kinds.includes("writes") || r.kinds.includes("publishes"))
        .map((r) => name(r.from));
      const readers = into
        .filter((r) => r.kinds.includes("reads") || r.kinds.includes("consumes"))
        .map((r) => name(r.from));
      const users = into
        .filter((r) => r.kinds.length === 1 && r.kinds[0] === "uses")
        .map((r) => name(r.from));
      const parts = [
        writers.length ? `${s.kind === "queue" ? "fed" : "written"} by ${list(writers)}` : "",
        readers.length ? `${s.kind === "queue" ? "consumed" : "read"} by ${list(readers)}` : "",
        !writers.length && !readers.length && users.length
          ? `used by ${list(users)} (no read or write call recognised)`
          : "",
      ].filter(Boolean);
      lines.push({
        text: `${s.name}: ${parts.join("; ") || "declared in config; no code was found using it"}.`,
        provenance: into.length ? "code" : "config",
      });
    }
    const shared = d.scorecard.checks.filter((c) => c.id.startsWith("data:shared-database:"));
    for (const c of shared)
      lines.push(code(`${c.label.replace(/^One service writes to /, "")} is shared: ${c.detail}`));
    stops.push({
      id: "data",
      title: "Where the data lives",
      lines,
      view: { tab: "arch", focus: "c4:system", highlight: stores.map((s) => s.id) },
    });
  }

  // 6. One request, step by step
  if (functions) {
    const seqs = routes
      .map((r) => buildSequence(model, functions, r.id))
      .filter((s): s is Sequence => !!s)
      .sort((x, y) => interest(y) - interest(x) || (x.route.id < y.route.id ? -1 : 1));
    const best = seqs[0];
    if (best && interest(best) > 2) {
      const steps = best.messages.slice(0, MAX_REQUEST_STEPS);
      stops.push({
        id: "request",
        title: `Follow one request: ${best.route.name}`,
        lines: [
          code(
            `This is the endpoint that touches the most: ${plural(best.participants.length - 1, "part")} in ${plural(best.messages.length, "step")}.`,
          ),
          {
            text: "It is one path through the code as written, not a recorded run.",
            provenance: "inferred",
          },
        ],
        view: { tab: "seq", route: best.route.id, step: 0 },
      });
      steps.forEach((m) =>
        stops.push({
          id: `request:${m.n}`,
          title: `${best.route.name}, step ${m.n} of ${best.messages.length}`,
          lines: [code(stepText(best, m))],
          view: { tab: "seq", route: best.route.id, step: m.n },
        }),
      );
      if (best.messages.length > steps.length)
        stops[stops.length - 1]!.lines.push(
          code(
            `${plural(best.messages.length - steps.length, "more step")} follow in the Sequences tab.`,
          ),
        );
    }
  }

  // 7. Data model
  const erd = buildErd(model);
  const entities = erd.groups.flatMap((g) => g.entities);
  if (entities.length) {
    const orms = [...new Set(entities.map((e) => e.orm))].sort();
    const busiest = [...entities]
      .sort(
        (x, y) =>
          y.readBy.length + y.writtenBy.length - (x.readBy.length + x.writtenBy.length) ||
          (x.id < y.id ? -1 : 1),
      )
      .filter((e) => e.readBy.length + e.writtenBy.length > 0)
      .slice(0, 2);
    const byId = new Map(entities.map((e) => [e.id, e.name] as const));
    stops.push({
      id: "model",
      title: "The data model",
      lines: [
        code(
          `${plural(entities.length, "data model")} are declared in code (${list(orms)})${erd.groups.length === 1 && erd.groups[0]!.database ? `, all in ${erd.groups[0]!.name}` : ""}.`,
        ),
        ...(erd.relations.length
          ? [
              code(
                `They are linked by ${plural(erd.relations.length, "relation")}, for example ${list(erd.relations.slice(0, 2).map((r) => `${byId.get(r.from)} → ${byId.get(r.to)}`))}.`,
              ),
            ]
          : []),
        ...busiest.map((e) =>
          code(
            `${e.name} is ${[e.writtenBy.length ? `written by ${plural(e.writtenBy.length, "file")}` : "", e.readBy.length ? `read by ${plural(e.readBy.length, "file")}` : ""].filter(Boolean).join(" and ")}.`,
          ),
        ),
      ],
      view: { tab: "erd", highlight: busiest.map((e) => e.id) },
    });
  }

  // 8. Patterns
  if (d.concepts.length) {
    const notable = [
      "cache-aside",
      "message-queue",
      "background-workers",
      "layering",
      "shared-library",
      "orm",
    ];
    const picks = d.concepts.filter((c) => notable.includes(c.id)).slice(0, 2);
    stops.push({
      id: "patterns",
      title: "Design patterns in use",
      lines: [
        code(
          `The scan recognised ${plural(d.concepts.length, "system-design concept")}: ${list(
            d.concepts.map((c) => c.name),
            6,
          )}.`,
        ),
        ...picks.map((c) => ({
          text: `${c.name}: ${c.summary} Here: ${c.detail}`,
          provenance: c.provenance,
        })),
      ],
      view: { tab: "concepts" },
    });
  }

  // 9. Decisions
  const adrs = rationale?.sources.filter((s) => s.kind === "adr") ?? [];
  stops.push({
    id: "decisions",
    title: "Why it is built this way",
    lines: adrs.length
      ? [
          {
            text: `The team recorded ${plural(adrs.length, "decision")}:`,
            provenance: "documented",
          },
          ...adrs.slice(0, 4).map((s) => ({
            text: `${s.title} (${s.status ?? "no status"}): ${s.excerpt}`,
            provenance: "documented" as const,
          })),
        ]
      : [
          {
            text: "No decision records were found. Explaining comments and commit messages are shown per part (Why in the details panel, or buildrax why).",
            provenance: "inferred",
          },
        ],
    view: { tab: "arch", focus: "c4:system" },
  });

  // 10. Risks and gaps
  const risks = d.scorecard.checks.filter((c) => c.status === "risk");
  const absent = d.scorecard.checks.filter((c) => c.status === "absent");
  stops.push({
    id: "risks",
    title: "Risks and gaps",
    lines: [
      ...(risks.length
        ? risks.slice(0, 4).map((c) => ({
            text: `${riskName(c.id, c.label)}: ${c.detail}`,
            provenance: c.provenance,
          }))
        : [code("No risk checks fired.")]),
      ...(absent.length
        ? [
            {
              text: `Not seen by the scan (worth checking, not proof they are missing): ${list([...new Set(absent.map((c) => c.label.toLowerCase()))], 6)}.`,
              provenance: "inferred" as const,
            },
          ]
        : []),
      ...(d.scorecard.checks.some((c) => c.status === "unknown")
        ? [
            {
              text: "Security advisories and end-of-life versions were not checked; run buildrax research --online to look them up.",
              provenance: "inferred" as const,
            },
          ]
        : []),
    ],
    view: { tab: "score" },
  });

  // 11. Agent review (AI inference)
  if (review?.items.length)
    stops.push({
      id: "review",
      title: "What your coding agent said",
      lines: [
        {
          text: `${review.agent ?? "Your agent"} reviewed the design on ${review.importedAt.slice(0, 10)}. This is AI inference, unverified unless cited.`,
          provenance: "ai",
        },
        ...review.items.slice(0, 5).map((it) => ({
          text: `${it.type[0]!.toUpperCase()}${it.type.slice(1)}${it.severity ? ` (${it.severity})` : ""}: ${it.title}.`,
          provenance: "ai" as const,
        })),
      ],
      view: {
        tab: "arch",
        focus: "c4:system",
        highlight: [
          ...new Set(review.items.flatMap((it) => it.nodes).filter((n) => n.startsWith("c4:"))),
        ],
      },
    });

  // 12. Next
  stops.push({
    id: "next",
    title: "Where to go from here",
    lines: [
      {
        text: "Open any box to zoom in, down to files and functions; the details panel shows where each fact came from.",
        provenance: "inferred",
      },
      {
        text: "Sequences walks any endpoint step by step; Data model shows every table and who touches it.",
        provenance: "inferred",
      },
      {
        text: "In the terminal: buildrax why <part> for the reasons behind it, buildrax design --pack to ask your coding agent for a review.",
        provenance: "inferred",
      },
    ],
    view: { tab: "arch", focus: "context" },
  });

  return { repo: d.repo, scannedAt: d.scannedAt, stops };
}

const LABEL: Record<Provenance, string> = {
  code: "from code",
  config: "from config",
  documented: "documented",
  researched: "researched",
  inferred: "inferred",
  ai: "AI inference",
};

/** The tour as Markdown (for docs and decks). Text is escaped for Markdown. */
export function tourToMarkdown(t: Tour): string {
  const esc = (s: string): string => s.replace(/([\\`*_[\]<>#|])/g, "\\$1");
  const out = [
    `# A tour of ${esc(t.repo)}`,
    "",
    `_Built from the scan of ${t.scannedAt.slice(0, 10)}. Each line says where it came from._`,
    "",
  ];
  t.stops.forEach((s, i) => {
    out.push(`## ${i + 1}. ${esc(s.title)}`, "");
    for (const l of s.lines) out.push(`- ${esc(l.text)} _(${LABEL[l.provenance]})_`);
    out.push("");
  });
  return out.join("\n");
}
