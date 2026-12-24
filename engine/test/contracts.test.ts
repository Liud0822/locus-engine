import { test, expect } from "vitest";
import { examples as e } from "../fixtures/examples.ts";
import { valid } from "../src/contracts/index.ts";
import "../src/validate.ts";
const free = e.Request[1]!,
  ask = e.Request[0]!;
test("two independent requests at the same revision preserve original wording", () => {
  expect(free.expectedRevision).toBe(ask.expectedRevision);
  const raw = JSON.stringify(free);
  expect(valid("Request", free)).toBe(true);
  expect(JSON.stringify(free)).toBe(raw);
  expect(e.Receipt.map((r) => r.before)).toEqual([0, 0]);
});
test.each([
  { text: " " },
  { text: "" },
  { actor: "he" },
  { admin: true },
  { requestId: "A/" },
  { requestId: "a".repeat(49) },
  { mode: "BAD" },
  { action: "MOVE" },
  { expectedRevision: -1 },
  { expectedRevision: 2 ** 53 },
  { session: "internal" },
])("reject invalid free %#", (patch) => {
  expect(valid("Request", { ...free, ...patch })).toBe(false);
});
test.each([
  { text: "extra" },
  {
    parameters: { ...("parameters" in ask ? ask.parameters : {}), budget: -1 },
  },
  { action: "WAIT" },
  { action: "SCRIPT" },
])("reject invalid structured %#", (patch) => {
  expect(valid("Request", { ...ask, ...patch })).toBe(false);
});
test.each([
  "options",
  "actorId",
  "trust",
  "condition",
  "job",
  "actions",
  "nearby",
])("prevent %s leakage", (key) => {
  const perception = [{ ...e.View[0]!.perception[0], [key]: 1 }];
  expect(valid("View", { perception })).toBe(false);
  expect(valid("Response", { ...e.Response[0], [key]: [] })).toBe(false);
});
test("future content cannot apply immediate changes", () => {
  expect(valid("Patch", { ...e.Patch[0], changes: e.Change })).toBe(false);
});
test("six deferred cases stay distinct", () => {
  expect(new Set(e.Deferred.map((x) => JSON.stringify(x))).size).toBe(6);
  for (const bad of [null, { state: "KNOWN" }, { state: "UNKNOWN", value: 0 }])
    expect(valid("Deferred", bad)).toBe(false);
});
test("14 kinds, independent scenario copies and inert descriptions", () => {
  const entities = [...e.Entity, ...e.Scenario.flatMap((s) => s.testOnly)];
  expect(new Set(entities.map((x) => x.kind)).size).toBe(14);
  const fact = entities.find((x) => x.kind === "Knowledge")!;
  const { statement, ...fields } = fact;
  const copy = structuredClone(fact);
  copy.statement = "unrelated";
  expect(valid("Entity", copy)).toBe(true);
  expect(copy).toEqual({ ...fields, statement: "unrelated" });
  expect(fact.statement).toBe(statement);
  expect(
    valid("Entity", {
      ...e.Entity.find((x) => x.kind === "Relationship"),
      trust: 101,
    }),
  ).toBe(false);
});
