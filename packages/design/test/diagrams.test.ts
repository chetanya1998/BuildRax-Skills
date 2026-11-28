import path from "node:path";
import { fileURLToPath } from "node:url";
import { beforeAll, describe, expect, it } from "vitest";
import { scanDetailed } from "@buildrax/ingest";
import { buildErd, buildSequence, erdToMermaid, sequenceToMermaid } from "../src/index.js";

const fixture = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  "../../../fixtures/flows-app",
);
let input: Awaited<ReturnType<typeof scanDetailed>>;
beforeAll(async () => {
  input = await scanDetailed(fixture, { now: "2026-11-28T00:00:00.000Z", git: false });
});
const steps = (routeId: string) =>
  buildSequence(input.model, input.functions, routeId)!.messages.map(
    (m) =>
      `${m.n} ${m.depth} ${m.kind} ${m.from.split("#").pop()} > ${m.to.split("#").pop()}: ${m.label}`,
  );

describe("sequence diagrams", () => {
  it("orders data operations by source line inside the handler", () => {
    expect(steps("route:web:GET /api/orders")).toEqual([
      "1 0 call client > GET: GET /api/orders",
      "2 1 data GET > cache:redis: reads orders:all",
      "3 1 data GET > database:postgres: reads orders",
      "4 1 data GET > cache:redis: writes orders:all",
      "5 0 return GET > client: response",
    ]);
  });

  it("follows a published job through the queue to the worker that consumes it", () => {
    expect(steps("route:web:POST /api/orders")).toEqual([
      "1 0 call client > POST: POST /api/orders",
      "2 1 data POST > database:postgres: writes orders",
      "3 1 data POST > queue:bullmq: publishes emails",
      '4 2 async queue:bullmq > new Worker("emails"): delivers (async)',
      '5 2 data new Worker("emails") > database:postgres: writes orders',
      "6 0 return POST > client: response",
    ]);
    const mm = sequenceToMermaid(
      buildSequence(input.model, input.functions, "route:web:POST /api/orders")!,
    );
    expect(mm).toContain("participant P4 as new Worker('emails')");
    expect(mm).toContain("P3-)P4: delivers (async)");
  });

  it("returns nothing for unknown routes or routes without a handler function", () => {
    expect(buildSequence(input.model, input.functions, "route:nope")).toBeUndefined();
  });
});

describe("ER diagram", () => {
  it("groups models by database with fields, relations and readers/writers", () => {
    const erd = buildErd(input.model);
    expect(erd.groups.map((g) => [g.name, g.entities.length])).toEqual([["PostgreSQL", 9]]);
    const order = erd.groups[0]!.entities.find((e) => e.name === "Order")!;
    expect(order).toMatchObject({
      table: "orders",
      orm: "prisma",
      readBy: ["file:web/src/app/api/orders/route.ts"],
      writtenBy: [
        "file:web/src/app/api/orders/[id]/route.ts",
        "file:web/src/app/api/orders/route.ts",
        "file:web/src/worker/emails.ts",
      ],
    });
    expect(erd.relations).toHaveLength(6);
    const mm = erdToMermaid(erd);
    expect(mm).toContain('  Customer ||--o{ Order : "orders"');
    expect(mm).toContain("    Int id PK");
  });
});
