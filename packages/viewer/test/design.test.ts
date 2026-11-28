import path from "node:path";
import { fileURLToPath } from "node:url";
import { beforeAll, describe, expect, it } from "vitest";
import { GraphIndex } from "@buildrax/graph";
import { scanDetailed } from "@buildrax/ingest";
import { buildDesign, type DesignModel } from "@buildrax/design";
import type { FnEntry } from "@buildrax/ir";
import { crumbsFor, parentFocus, sceneFor } from "../app/design-scene.js";
import { boxSize, layoutSequence } from "../app/design-layout.js";
import { buildSequence } from "@buildrax/design";
import { decodeState, encodeState, DEFAULT_STATE } from "../app/state-url.js";

const fixture = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  "../../../fixtures/flows-app",
);
let d: DesignModel;
let index: GraphIndex;
let fns: Map<string, FnEntry[]>;
let input: Awaited<ReturnType<typeof scanDetailed>>;
beforeAll(async () => {
  input = await scanDetailed(fixture, { now: "2026-11-28T00:00:00.000Z", git: false });
  d = buildDesign(input);
  index = new GraphIndex(input.model);
  fns = new Map(input.functions.files.map((f) => [f.path, f.functions] as const));
});
const scene = (focus: string) => sceneFor(d, index, focus, (p) => fns.get(p));

describe("design scenes (C4 zoom levels)", () => {
  it("context shows people, the system and outside services; the system zooms in", () => {
    const s = scene("context");
    expect(s.level).toBe(1);
    expect(s.boxes.map((b) => `${b.kind}:${b.label}${b.drill ? "⤢" : ""}`)).toEqual([
      "person:API clients",
      "person:Web users",
      "system:flows-app⤢",
    ]);
    expect(s.edges.map((e) => e.label)).toEqual(["22 endpoints", "1 page"]);
  });

  it("containers sit inside the system boundary, people outside", () => {
    const s = scene("c4:system");
    expect(s.boundary?.label).toBe("flows-app");
    const web = s.boxes.find((b) => b.id === "c4:container:module:web")!;
    expect(web).toMatchObject({
      inside: true,
      drill: "c4:container:module:web",
      sub: "app · nextjs · typescript",
    });
    expect(s.boxes.find((b) => b.id === "c4:person:api-clients")?.inside).toBe(false);
    expect(
      s.edges.find((e) => e.id === "c4:container:module:web->c4:store:database:postgres")?.label,
    ).toBe("reads, writes (orders)");
  });

  it("components of a container, with the stores they use outside the boundary", () => {
    const s = scene("c4:container:module:web");
    expect(s.level).toBe(3);
    expect(s.boxes.filter((b) => b.inside).map((b) => b.label)).toEqual([
      "web/src/app",
      "web/src/lib",
      "web/src/pages",
      "web/src/worker",
    ]);
    expect(s.boxes.filter((b) => !b.inside).map((b) => b.label)).toEqual([
      "Redis",
      "PostgreSQL",
      "BullMQ (Redis)",
    ]);
    expect(
      s.edges.find(
        (e) => e.from === "c4:component:module:web/src/worker" && e.to === "c4:store:queue:bullmq",
      ),
    ).toMatchObject({ label: "consumes (emails)", async: true });
    expect(crumbsFor(d, s.focus).map((c) => c.label)).toEqual(["Context", "flows-app", "web"]);
    expect(parentFocus(d, s.focus)).toBe("c4:system");
  });

  it("code level lists files with their functions and data arrows", () => {
    const s = scene("c4:component:module:web/src/app");
    expect(s.level).toBe(4);
    const route = s.boxes.find((b) => b.id === "file:web/src/app/api/orders/route.ts")!;
    expect(route.lines).toEqual(["GET() ⇢ handler · 3 data", "POST() ⇢ handler · 2 data"]);
    expect(
      s.edges.find((e) => e.id === "file:web/src/app/api/orders/route.ts->c4:store:queue:bullmq")
        ?.label,
    ).toBe("publishes");
    expect(
      s.edges.find(
        (e) => e.id === "file:web/src/app/api/orders/route.ts->c4:component:module:web/src/lib",
      )?.label,
    ).toBe("imports");
    expect(parentFocus(d, s.focus)).toBe("c4:container:module:web");
  });

  it("unknown focus falls back to the context", () => {
    expect(scene("nope").focus).toBe("context");
  });
});

describe("design layout helpers", () => {
  it("sizes boxes from their text and lays sequences out on a grid", () => {
    expect(boxSize({ label: "web", sub: "app", lines: [], kind: "app" })).toEqual({
      w: 160,
      h: 54,
    });
    expect(boxSize({ label: "x", sub: "", lines: ["a", "b"], kind: "file" }).h).toBe(
      54 + 2 * 15 + 8,
    );
    const seq = buildSequence(input.model, input.functions, "route:web:POST /api/orders")!;
    const lay = layoutSequence(seq);
    expect(lay.x.size).toBe(seq.participants.length);
    expect([...lay.y.values()]).toEqual([...lay.y.values()].sort((a, b) => a - b));
  });
});

describe("design view state in the URL", () => {
  it("round-trips the tab, focus and endpoint, and drops junk", () => {
    const st = {
      ...DEFAULT_STATE,
      design: true,
      designTab: "seq" as const,
      designFocus: "c4:system",
      designRoute: "route:x",
    };
    expect(decodeState(encodeState(st))).toMatchObject({
      design: true,
      designTab: "seq",
      designFocus: "c4:system",
      designRoute: "route:x",
    });
    expect(
      decodeState(encodeURIComponent(JSON.stringify({ designTab: "evil", design: "yes" }))),
    ).toMatchObject({ design: false, designTab: undefined });
  });
});
