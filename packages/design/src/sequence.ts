import type { Evidence, FnEntry, FunctionsFile, IRNode, Model } from "@buildrax/ir";
import type { Provenance } from "./types.js";

export interface SeqParticipant {
  /** "client", a function id (fn:…), or a model node id (database, queue, file). */
  id: string;
  label: string;
  /** Second line: file of a function, kind of a node. */
  sub: string;
  kind: "client" | "function" | "file" | "datastore" | "queue" | "external";
}

export interface SeqMessage {
  n: number;
  from: string;
  to: string;
  label: string;
  /** call: function call · data: read/write/publish · async: queue delivers to a worker · return. */
  kind: "call" | "data" | "async" | "return";
  /** Nesting depth (0 = the handler), for activation bars. */
  depth: number;
  evidence?: Evidence;
  provenance: Provenance;
}

export interface Sequence {
  route: { id: string; name: string };
  participants: SeqParticipant[];
  messages: SeqMessage[];
  /** Cut short by the step or depth limit. */
  truncated: boolean;
  /** Calls that were not followed (unresolved by name, external packages). */
  notFollowed: number;
}

const MAX_MESSAGES = 40;
const MAX_DEPTH = 3;
const INFRA_STORE = new Set(["database", "cache", "storage", "search"]);
const shortFile = (p: string): string => p.split("/").slice(-2).join("/");
const fnFile = (id: string): string => id.slice(3, id.lastIndexOf("#"));

/** What a data operation touched, from its evidence detail ("db.query → orders in GET"). */
function opWhat(detail: string | undefined): string {
  const m = /→\s*([^\s]+(?:\s*,\s*[^\s]+)*)/.exec(detail ?? "");
  return m?.[1] ? ` ${m[1]}` : "";
}

/**
 * Sequence of one endpoint, from the function index: the handler's calls (followed into repo
 * functions, up to 3 deep), its proven data operations in source order, queue hand-offs to the
 * worker function that consumes the same queue (async), and the response. Static: one path
 * through the code as written, not a recorded run; branches are all shown in line order.
 */
export function buildSequence(
  model: Model,
  functions: FunctionsFile,
  routeId: string,
): Sequence | undefined {
  const route = model.nodes.find((n) => n.id === routeId && n.kind === "route");
  if (!route) return undefined;
  const fns = new Map<string, FnEntry>();
  for (const f of functions.files) for (const fn of f.functions) fns.set(fn.id, fn);
  const handler = [...fns.values()].find((f) => f.routes?.includes(routeId));
  if (!handler) return undefined;
  const nodes = new Map(model.nodes.map((n) => [n.id, n] as const));

  const participants = new Map<string, SeqParticipant>();
  const addNode = (n: IRNode): void => {
    if (participants.has(n.id)) return;
    participants.set(n.id, {
      id: n.id,
      label: n.kind === "file" ? (n.path ?? n.name) : n.name,
      sub: n.kind === "file" ? "file" : n.kind,
      kind:
        n.kind === "file"
          ? "file"
          : n.kind === "queue"
            ? "queue"
            : INFRA_STORE.has(n.kind)
              ? "datastore"
              : "external",
    });
  };
  const addFn = (fn: FnEntry): void => {
    if (!participants.has(fn.id))
      participants.set(fn.id, {
        id: fn.id,
        label: fn.name,
        sub: shortFile(fnFile(fn.id)),
        kind: "function",
      });
  };
  participants.set("client", {
    id: "client",
    label: route.meta?.["type"] === "page" ? "Browser" : "Client",
    sub: "caller",
    kind: "client",
  });

  const messages: SeqMessage[] = [];
  let truncated = false;
  let notFollowed = 0;
  const push = (m: Omit<SeqMessage, "n" | "provenance">): boolean => {
    if (messages.length >= MAX_MESSAGES) {
      truncated = true;
      return false;
    }
    messages.push({ ...m, n: messages.length + 1, provenance: "code" });
    return true;
  };
  // Consumers per queue: worker functions with a `consumes` op on it.
  const consumers = new Map<string, FnEntry[]>();
  for (const fn of fns.values())
    for (const o of fn.ops)
      if (o.kind === "consumes") consumers.set(o.to, [...(consumers.get(o.to) ?? []), fn]);

  const walk = (fn: FnEntry, depth: number, stack: Set<string>): void => {
    const file = fnFile(fn.id);
    const opLines = new Set(fn.ops.map((o) => o.line));
    type Step = { line: number; run: () => void };
    const steps: Step[] = [];
    for (const c of fn.calls) {
      if (!c.to) continue;
      const callee = c.to.startsWith("fn:") ? fns.get(c.to) : undefined;
      if (callee) {
        steps.push({
          line: c.line,
          run: () => {
            if (stack.has(callee.id) || depth + 1 > MAX_DEPTH) {
              if (depth + 1 > MAX_DEPTH) truncated = true;
              addFn(callee);
              push({
                from: fn.id,
                to: callee.id,
                label: `${c.name}()`,
                kind: "call",
                depth,
                evidence: { kind: "verified", file, startLine: c.line },
              });
              return;
            }
            addFn(callee);
            if (
              !push({
                from: fn.id,
                to: callee.id,
                label: `${c.name}()`,
                kind: "call",
                depth,
                evidence: { kind: "verified", file, startLine: c.line },
              })
            )
              return;
            walk(callee, depth + 1, new Set([...stack, callee.id]));
            push({ from: callee.id, to: fn.id, label: "returns", kind: "return", depth });
          },
        });
      } else if (c.via === "file" && !opLines.has(c.line)) {
        const n = nodes.get(c.to);
        if (n)
          steps.push({
            line: c.line,
            run: () => {
              addNode(n);
              push({
                from: fn.id,
                to: n.id,
                label: `${c.name}()`,
                kind: "call",
                depth,
                evidence: { kind: "verified", file, startLine: c.line },
              });
            },
          });
      } else if (c.via === "external") notFollowed++;
    }
    for (const o of fn.ops) {
      const n = nodes.get(o.to);
      if (!n) continue;
      steps.push({
        line: o.line,
        run: () => {
          if (o.kind === "consumes") return; // the worker's own trigger, drawn as the async hop
          addNode(n);
          if (
            !push({
              from: fn.id,
              to: n.id,
              label: `${o.kind}${opWhat(o.detail)}`,
              kind: "data",
              depth,
              evidence: { kind: "verified", file, startLine: o.line },
            })
          )
            return;
          if (o.kind === "publishes")
            for (const w of consumers.get(o.to) ?? []) {
              if (stack.has(w.id)) continue;
              addFn(w);
              if (
                !push({
                  from: n.id,
                  to: w.id,
                  label: "delivers (async)",
                  kind: "async",
                  depth: depth + 1,
                })
              )
                return;
              walk(w, depth + 1, new Set([...stack, w.id]));
            }
        },
      });
    }
    steps.sort((a, b) => a.line - b.line);
    for (const s of steps) s.run();
  };

  addFn(handler);
  push({
    from: "client",
    to: handler.id,
    label: route.name,
    kind: "call",
    depth: 0,
    evidence: route.evidence[0],
  });
  walk(handler, 1, new Set([handler.id]));
  push({ from: handler.id, to: "client", label: "response", kind: "return", depth: 0 });
  notFollowed += [...participants.values()].reduce(
    (s, p) => s + (fns.get(p.id)?.otherCalls ?? 0),
    0,
  );
  return {
    route: { id: route.id, name: route.name },
    participants: [...participants.values()],
    messages,
    truncated,
    notFollowed,
  };
}

const mmId = (i: number): string => `P${i}`;
const mmText = (s: string): string =>
  s
    .replace(/"/g, "'")
    .replace(/[;#<>`]/g, " ")
    .replace(/\s+/g, " ")
    .trim();

export function sequenceToMermaid(seq: Sequence): string {
  const ids = new Map(seq.participants.map((p, i) => [p.id, mmId(i)] as const));
  const lines = ["sequenceDiagram", "  autonumber"];
  for (const p of seq.participants)
    lines.push(
      `  ${p.kind === "client" ? "actor" : "participant"} ${ids.get(p.id)} as ${mmText(p.label)}`,
    );
  for (const m of seq.messages) {
    const arrow = m.kind === "return" ? "-->>" : m.kind === "async" ? "-)" : "->>";
    lines.push(`  ${ids.get(m.from)}${arrow}${ids.get(m.to)}: ${mmText(m.label)}`);
  }
  return lines.join("\n");
}
