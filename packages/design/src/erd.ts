import type { Evidence, Model } from "@buildrax/ir";

export interface ErdField {
  name: string;
  type?: string;
  pk?: boolean;
}

export interface ErdEntity {
  id: string;
  name: string;
  table?: string;
  orm: string;
  file?: string;
  line?: number;
  fields: ErdField[];
  moreFields?: number;
  /** Files whose proven data operations name this entity, by verb. */
  readBy: string[];
  writtenBy: string[];
}

export interface ErdRelation {
  id: string;
  from: string;
  to: string;
  fields: string[];
  many: boolean;
  evidence: Evidence[];
}

export interface ErdGroup {
  /** Database node id, or "" for models with no known database. */
  database: string;
  name: string;
  entities: ErdEntity[];
}

export interface Erd {
  groups: ErdGroup[];
  relations: ErdRelation[];
}

/** Data models grouped by database, with relations and the code that reads or writes them. */
export function buildErd(model: Model): Erd {
  const nodes = new Map(model.nodes.map((n) => [n.id, n] as const));
  const access = new Map<string, { reads: Set<string>; writes: Set<string> }>();
  for (const e of model.edges) {
    if (e.kind !== "reads" && e.kind !== "writes") continue;
    for (const ent of (e.meta?.["entities"] as string[] | undefined) ?? []) {
      const a = access.get(ent) ?? { reads: new Set<string>(), writes: new Set<string>() };
      (e.kind === "reads" ? a.reads : a.writes).add(e.from);
      access.set(ent, a);
    }
  }
  const groups = new Map<string, ErdGroup>();
  for (const n of model.nodes) {
    if (n.kind !== "entity") continue;
    const db = n.parent && nodes.get(n.parent)?.kind === "database" ? n.parent : "";
    const g = groups.get(db) ?? {
      database: db,
      name: db ? (nodes.get(db)?.name ?? db) : "No database found",
      entities: [],
    };
    const ev = n.evidence[0];
    const a = access.get(n.id);
    g.entities.push({
      id: n.id,
      name: n.name,
      ...(typeof n.meta?.["table"] === "string" ? { table: n.meta["table"] } : {}),
      orm: String(n.meta?.["orm"] ?? ""),
      ...(ev?.file ? { file: ev.file, line: ev.startLine } : {}),
      fields: ((n.meta?.["fields"] as ErdField[] | undefined) ?? []).map((f) => ({ ...f })),
      ...(typeof n.meta?.["moreFields"] === "number" ? { moreFields: n.meta["moreFields"] } : {}),
      readBy: [...(a?.reads ?? [])].sort(),
      writtenBy: [...(a?.writes ?? [])].sort(),
    });
    groups.set(db, g);
  }
  const relations = model.edges
    .filter((e) => e.kind === "relates")
    .map((e) => ({
      id: e.id,
      from: e.from,
      to: e.to,
      fields: (e.meta?.["fields"] as string[] | undefined) ?? [],
      many: e.meta?.["many"] === true,
      evidence: e.evidence.slice(0, 3),
    }));
  return {
    groups: [...groups.values()]
      .map((g) => ({ ...g, entities: g.entities.sort((a, b) => (a.id < b.id ? -1 : 1)) }))
      .sort((a, b) =>
        a.database === "" ? 1 : b.database === "" ? -1 : a.database < b.database ? -1 : 1,
      ),
    relations,
  };
}

const mmName = (s: string): string => s.replace(/[^A-Za-z0-9_]/g, "_") || "_";

/** Mermaid `erDiagram` text. Names are sanitised to identifiers. */
export function erdToMermaid(erd: Erd): string {
  const names = new Map<string, string>();
  const used = new Set<string>();
  for (const g of erd.groups)
    for (const e of g.entities) {
      let n = mmName(e.name);
      for (let k = 2; used.has(n); k++) n = `${mmName(e.name)}_${k}`;
      used.add(n);
      names.set(e.id, n);
    }
  const lines = ["erDiagram"];
  for (const g of erd.groups)
    for (const e of g.entities) {
      lines.push(`  ${names.get(e.id)} {`);
      for (const f of e.fields)
        lines.push(`    ${mmName(f.type ?? "field")} ${mmName(f.name)}${f.pk ? " PK" : ""}`);
      lines.push("  }");
    }
  for (const r of erd.relations) {
    const a = names.get(r.from);
    const b = names.get(r.to);
    if (!a || !b) continue;
    lines.push(`  ${a} ${r.many ? "||--o{" : "}o--||"} ${b} : "${mmName(r.fields.join("_"))}"`);
  }
  return lines.join("\n");
}
