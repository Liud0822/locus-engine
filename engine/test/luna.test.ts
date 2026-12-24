import { test, expect } from "vitest";
import { constructionShape } from "../src/tianli/codex.ts";
import type { Batch } from "../src/tianli/batch.ts";
test("Luna keeps NPC evidence separate from action triage and pins each batch independently", () => {
  const b = {
    batch: "a",
    digest: "b",
    working: { version: 2 },
    items: [],
    memory: { scope: "x", base: 1, through: 3, evidence: [{ seq: 3 }] },
    frontiers: [{ id: "water" }],
  } as unknown as Batch;
  const f = constructionShape(b).properties;
  expect(f.triage.maxItems).toBe(0);
  expect(
    f.memory.properties.entries.items.properties.evidence.items.enum,
  ).toEqual([3]);
  expect(f.working.properties.base.enum).toEqual([2]);
  const g = constructionShape({
    ...b,
    batch: "next",
    items: [{ seq: 7 }],
    memory: { evidence: [] },
  } as unknown as Batch).properties;
  expect(g.triage.items.properties.status.enum).toEqual([
    "dismissed",
    "pending",
  ]);
  expect(g.memory.type).toBe("null");
  expect(g.triage.items.properties.seq.enum).toEqual([7]);
  expect(f.batch.enum).toEqual(["a"]);
});
