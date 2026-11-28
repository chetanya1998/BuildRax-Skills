import path from "node:path";
import { fileURLToPath } from "node:url";
import { beforeAll, describe, expect, it } from "vitest";
import { scanDetailed } from "@buildrax/ingest";
import type { ReviewFile } from "@buildrax/ir";
import { buildDesign, buildTour, tourToMarkdown, type Tour } from "../src/index.js";

const here = path.dirname(fileURLToPath(import.meta.url));
const fixture = (n: string) => path.resolve(here, "../../../fixtures", n);
let input: Awaited<ReturnType<typeof scanDetailed>>;
let tour: Tour;
beforeAll(async () => {
  input = await scanDetailed(fixture("flows-app"), { now: "2026-11-28T00:00:00.000Z", git: false });
  tour = buildTour({ design: buildDesign(input), ...input });
});
const stop = (id: string) => tour.stops.find((s) => s.id === id)!;
const text = (id: string) => stop(id).lines.map((l) => l.text);

describe("guided tour", () => {
  it("walks from the overview to the next steps, in order", () => {
    expect(tour.stops.map((s) => s.id)).toEqual([
      "overview",
      "users",
      "containers",
      "part:c4:container:module:web",
      "part:c4:container:module:py",
      "part:c4:container:module:api",
      "part:c4:container:module:flask",
      "part:c4:container:module:edge",
      "data",
      "request",
      "request:1",
      "request:2",
      "request:3",
      "request:4",
      "request:5",
      "request:6",
      "model",
      "patterns",
      "decisions",
      "risks",
      "next",
    ]);
    expect(tour.scannedAt.slice(0, 10)).toBe("2026-11-28");
  });

  it("says what the system is and how each main part uses the data, from code", () => {
    expect(text("overview")[0]).toBe(
      "flows-app is made of 6 applications (api, edge, flask, nest and 2 more), written in python and typescript.",
    );
    expect(text("part:c4:container:module:web")).toEqual(
      expect.arrayContaining([
        "web is an application built with nextjs and typescript, with 8 files, 4 endpoints and 1 page.",
        "It reads and writes orders in PostgreSQL.",
        "It consumes and publishes emails on BullMQ (Redis).",
      ]),
    );
    expect(stop("part:c4:container:module:web").view).toMatchObject({
      tab: "arch",
      focus: "c4:container:module:web",
    });
    expect(text("data")).toContain(
      "PostgreSQL is shared: 2 containers write to it (py, web); schema changes must be coordinated across them.",
    );
  });

  it("follows the busiest request step by step in plain words", () => {
    expect(stop("request").title).toBe("Follow one request: POST /api/orders");
    expect([3, 4].map((n) => text(`request:${n}`)[0])).toEqual([
      "POST (orders/route.ts) puts a job on BullMQ (Redis) (emails) and does not wait for it.",
      'Later, outside the request, BullMQ (Redis) hands the job to new Worker("emails") (worker/emails.ts).',
    ]);
    expect(stop("request:4").view).toEqual({
      tab: "seq",
      route: "route:web:POST /api/orders",
      step: 4,
    });
  });

  it("labels every line, quotes decisions as documented and names risks by the problem", () => {
    for (const s of tour.stops)
      for (const l of s.lines)
        expect(l.provenance).toMatch(/code|config|documented|inferred|ai|researched/);
    expect(text("decisions")).toHaveLength(4);
    expect(stop("decisions").lines.every((l) => l.provenance === "documented")).toBe(true);
    expect(text("risks")[0]).toMatch(/^Shared database \(PostgreSQL\): /);
  });

  it("adds the agent review only as labelled AI inference", () => {
    const review: ReviewFile = {
      schemaVersion: "buildrax-design-review/v1",
      agent: "agent",
      importedAt: "2026-11-28T00:00:00.000Z",
      modelScannedAt: "x",
      items: [
        {
          id: "review:1",
          type: "risk",
          severity: "high",
          title: "Shared writes",
          body: "b",
          nodes: ["c4:store:database:postgres"],
          provenance: "ai",
          cited: false,
        },
      ],
    };
    const t = buildTour({ design: buildDesign(input), ...input, review });
    const r = t.stops.find((s) => s.id === "review")!;
    expect(r.lines.every((l) => l.provenance === "ai")).toBe(true);
    expect(r.lines[1]?.text).toBe("Risk (high): Shared writes.");
    expect(r.view.highlight).toEqual(["c4:store:database:postgres"]);
  });

  it("works without the function index and exports Markdown with escaped text", async () => {
    const i2 = await scanDetailed(fixture("sample-monorepo"), {
      now: "2026-11-28T00:00:00.000Z",
      git: false,
    });
    const t = buildTour({ design: buildDesign({ model: i2.model }), model: i2.model });
    expect(t.stops.some((s) => s.id.startsWith("request"))).toBe(false);
    expect(t.stops.find((s) => s.id === "risks")?.lines[0]?.text).toBe(
      "Circular imports: 1 cycle across 2 files.",
    );
    const md = tourToMarkdown(tour);
    expect(md).toMatch(/^# A tour of flows-app/);
    expect(md).toContain("_(from code)_");
    expect(md).toContain("send\\_receipt");
  });
});
