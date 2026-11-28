import { GraphIndex, findRoutes } from "@buildrax/graph";
import {
  ABSENT_NOTE,
  buildDesign,
  buildErd,
  buildSequence,
  buildTour,
  erdToMermaid,
  sequenceToMermaid,
  type DesignModel,
  type Erd,
  type Provenance,
  type Sequence,
  type Tour,
} from "@buildrax/design";
import type { ReviewFile } from "@buildrax/ir";
import { promises as fs } from "node:fs";
import path from "node:path";
import { validateReviewFile } from "@buildrax/ir";
import { buildraxDir, loadFunctions, loadModel, loadRationale, loadResearch } from "./data.js";

/** The imported agent review, if any (read here to keep design.ts free of a cycle with review.ts). */
async function loadReviewFile(repo: string): Promise<ReviewFile | undefined> {
  try {
    const raw: unknown = JSON.parse(
      await fs.readFile(path.join(buildraxDir(repo), "design-review.json"), "utf8"),
    );
    const checked = validateReviewFile(raw);
    return checked.ok ? checked.file : undefined;
  } catch {
    return undefined;
  }
}

export const PROVENANCE_LABEL: Record<Provenance, string> = {
  code: "from code",
  config: "from config",
  documented: "documented",
  researched: "researched",
  inferred: "inferred",
  ai: "AI inference, unverified",
};

/** Build the design model from the scan's files (side files are optional; missing ones thin it). */
export async function designCommand(repo: string): Promise<DesignModel> {
  const model = await loadModel(repo);
  const [functions, rationale, research] = await Promise.all([
    loadFunctions(repo).catch(() => undefined),
    loadRationale(repo).catch(() => undefined),
    loadResearch(repo).catch(() => undefined),
  ]);
  return buildDesign({ model, functions, rationale, research });
}

const MARK = { present: "✓", absent: "·", risk: "!", unknown: "?" } as const;

export function formatDesign(
  d: DesignModel,
  opts: { level?: 1 | 2 | 3; review?: ReviewFile } = {},
): string {
  const level = opts.level ?? 2;
  const name = (id: string): string => d.c4.elements.find((e) => e.id === id)?.name ?? id;
  const out: string[] = [
    `DESIGN ${d.repo}  (deterministic: from code, config and docs; no AI)`,
    "",
    "SYSTEM CONTEXT (C1)",
  ];
  for (const e of d.c4.elements.filter((x) => x.level === 1))
    out.push(`  ${e.name} [${e.kind}] ${e.description}  (${PROVENANCE_LABEL[e.provenance]})`);
  for (const r of d.c4.relations.filter((x) => x.level === 1))
    out.push(`    ${name(r.from)} -> ${name(r.to)}: ${r.label}`);

  if (level >= 2) {
    out.push("", "CONTAINERS (C2)");
    for (const e of d.c4.elements.filter((x) => x.level === 2))
      out.push(
        `  ${e.name} [${e.kind}] ${e.description}${e.deployedAs?.length ? `  deployed as ${e.deployedAs.join(", ")}` : ""}`,
      );
    const rels = d.c4.relations.filter((x) => x.level === 2);
    if (rels.length) out.push("  Relationships");
    for (const r of rels)
      out.push(
        `    ${name(r.from)} -> ${name(r.to)}: ${r.label}  (${PROVENANCE_LABEL[r.provenance]})`,
      );
    if (d.c4.deployment.length)
      out.push(`  Deployment not tied to a folder: ${d.c4.deployment.join(", ")}`);
  }

  if (level >= 3) {
    out.push("", "COMPONENTS (C3)");
    for (const c of d.c4.elements.filter(
      (x) => x.level === 2 && x.id.startsWith("c4:container:"),
    )) {
      out.push(`  ${c.name}`);
      for (const e of d.c4.elements.filter((x) => x.level === 3 && x.parent === c.id)) {
        out.push(
          `    ${e.name}${e.tags.length ? ` [${e.tags.join(", ")}]` : ""}  ${e.files ?? 0} file(s)${e.functions !== undefined ? `, ${e.functions} function(s)` : ""}`,
        );
        for (const r of d.c4.relations.filter((x) => x.level === 3 && x.from === e.id))
          out.push(`      -> ${name(r.to)}: ${r.label}`);
      }
    }
  }

  out.push("", `CONCEPTS (${d.concepts.length})`);
  for (const c of d.concepts)
    out.push(
      `  ${c.category.padEnd(13)} ${c.name}: ${c.detail}  (${PROVENANCE_LABEL[c.provenance]}${c.documentedBy?.length ? `; documented in ${c.documentedBy.length} place(s)` : ""})`,
    );

  out.push("", "NFR SCORECARD  (✓ present · absent ! risk ? unknown; counts, not grades)");
  for (const s of d.scorecard.summary) {
    out.push(
      `  ${s.category.padEnd(15)} ${s.present} present, ${s.absent} absent, ${s.risk} risk${s.unknown ? `, ${s.unknown} unknown` : ""}`,
    );
    for (const c of d.scorecard.checks.filter((x) => x.category === s.category))
      out.push(`    ${MARK[c.status]} ${c.label}: ${c.detail}`);
  }
  if (opts.review) out.push(...formatReview(opts.review, d.scannedAt));
  out.push("", ABSENT_NOTE);
  if (!d.inputs.rationale || !d.inputs.functions)
    out.push("Run `buildrax scan` again to add the function and rationale indexes to this view.");
  if (level < 3) out.push("Use --level 3 for components inside each container.");
  return out.join("\n");
}

export function formatReview(r: ReviewFile, scannedAt: string): string[] {
  const out = [
    "",
    `REVIEW (${r.items.length}) by ${r.agent ?? "your agent"}, imported ${r.importedAt.slice(0, 10)}: AI inference, unverified unless cited`,
  ];
  if (r.modelScannedAt !== scannedAt)
    out.push("  (checked against an older scan; the code may have changed since)");
  for (const it of r.items)
    out.push(
      `  ${it.type.toUpperCase()}${it.severity ? ` [${it.severity}]` : ""} ${it.title}  (${it.cited ? "AI inference, cited" : "AI inference, unverified"})`,
      `    ${it.body}`,
      ...(it.evidence?.length
        ? [`    read: ${it.evidence.map((e) => `${e.file}:${e.line}`).join(", ")}`]
        : []),
      ...(it.sources?.length
        ? [`    sources: ${it.sources.map((s) => `${s.url} (${s.accessed})`).join(", ")}`]
        : []),
    );
  return out;
}

/** Sequence diagrams for the endpoints matching a query ("GET /api/orders", a path or a route id). */
export async function sequenceCommand(
  repo: string,
  query: string,
): Promise<{ sequences: Sequence[]; matched: number }> {
  const [model, functions] = await Promise.all([loadModel(repo), loadFunctions(repo)]);
  if (!functions)
    throw new Error(
      `no function index: run \`buildrax scan ${repo}\` first (it writes functions.json).`,
    );
  const routes = findRoutes(new GraphIndex(model), query);
  const sequences = routes
    .map((r) => buildSequence(model, functions, r.id))
    .filter((s): s is Sequence => !!s);
  return { sequences, matched: routes.length };
}

export function formatSequences(
  res: { sequences: Sequence[]; matched: number },
  query: string,
  mermaid = false,
): string {
  if (!res.matched) return `No endpoint matches "${query}". List them with \`buildrax routes\`.`;
  if (!res.sequences.length)
    return `Found the endpoint, but no handler function in the function index (computed or inline handlers are not always resolved). Try \`buildrax flow "${query}"\` for the file-level path.`;
  if (mermaid) return res.sequences.map(sequenceToMermaid).join("\n\n");
  const out: string[] = [];
  for (const s of res.sequences) {
    const label = (id: string): string => {
      const p = s.participants.find((x) => x.id === id);
      return p ? (p.kind === "function" ? `${p.label} (${p.sub})` : p.label) : id;
    };
    out.push(`SEQUENCE ${s.route.name}  (static, from code: one path through the code as written)`);
    for (const m of s.messages)
      out.push(
        `  ${String(m.n).padStart(2)}. ${"  ".repeat(m.depth)}${m.kind === "return" ? `${label(m.to)} <-- ${label(m.from)}` : `${label(m.from)} ${m.kind === "async" ? "~~>" : "-->"} ${label(m.to)}`}: ${m.label}${m.evidence?.file && m.evidence.startLine ? `  ${m.evidence.file}:${m.evidence.startLine}` : ""}`,
      );
    if (s.truncated) out.push("  (cut short: more than 40 steps or 3 calls deep)");
    if (s.notFollowed)
      out.push(`  ${s.notFollowed} call(s) not followed (built-ins, packages, parameters).`);
    out.push("");
  }
  out.push(
    "--> call or data operation · <-- return · ~~> async (queue to worker). Add --mermaid for a diagram.",
  );
  return out.join("\n");
}

export async function erdCommand(repo: string): Promise<Erd> {
  return buildErd(await loadModel(repo));
}

export function formatErd(erd: Erd, mermaid = false): string {
  if (!erd.groups.length)
    return "No data models found. Supported: Prisma, TypeORM, Drizzle, Mongoose, Django, SQLAlchemy.";
  if (mermaid) return erdToMermaid(erd);
  const name = new Map(erd.groups.flatMap((g) => g.entities.map((e) => [e.id, e.name] as const)));
  const out: string[] = [];
  for (const g of erd.groups) {
    out.push(`${g.name}  (${g.entities.length} model(s))`);
    for (const e of g.entities) {
      out.push(
        `  ${e.name}${e.table ? ` [${e.table}]` : ""}  ${e.orm}  ${e.file ?? ""}${e.line ? `:${e.line}` : ""}`,
        `    ${e.fields.map((f) => `${f.pk ? "*" : ""}${f.name}${f.type ? `: ${f.type}` : ""}`).join(", ") || "(no fields read)"}${e.moreFields ? ` +${e.moreFields} more` : ""}`,
      );
      for (const r of erd.relations.filter((x) => x.from === e.id))
        out.push(
          `    -> ${name.get(r.to) ?? r.to}${r.many ? " (many)" : ""} via ${r.fields.join(", ")}`,
        );
      if (e.readBy.length) out.push(`    read by ${e.readBy.map((f) => f.slice(5)).join(", ")}`);
      if (e.writtenBy.length)
        out.push(`    written by ${e.writtenBy.map((f) => f.slice(5)).join(", ")}`);
    }
  }
  out.push("", "* primary key. Add --mermaid for a diagram.");
  return out.join("\n");
}

/** The guided tour of today's scan (deterministic narration, provenance on every line). */
export async function tourCommand(repo: string): Promise<Tour> {
  const [model, functions, rationale, research] = await Promise.all([
    loadModel(repo),
    loadFunctions(repo).catch(() => undefined),
    loadRationale(repo).catch(() => undefined),
    loadResearch(repo).catch(() => undefined),
  ]);
  const design = buildDesign({ model, functions, rationale, research });
  const review = await loadReviewFile(repo);
  return buildTour({ design, model, functions, rationale, review });
}

export function formatTour(t: Tour): string {
  const out = [
    `A tour of ${t.repo}  (scan of ${t.scannedAt.slice(0, 10)}; every line says where it came from)`,
    "",
  ];
  t.stops.forEach((s, i) => {
    out.push(`${String(i + 1).padStart(2)}. ${s.title}`);
    for (const l of s.lines) out.push(`    ${l.text}  [${PROVENANCE_LABEL[l.provenance]}]`);
    out.push("");
  });
  out.push(
    "Open it visually: buildrax view --open, then press D and choose Guided tour. --markdown writes it as a document.",
  );
  return out.join("\n");
}
