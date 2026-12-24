import { test, expect, afterEach } from "vitest";
import { mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { DatabaseSync } from "node:sqlite";
import { examples as e } from "../fixtures/examples.ts";
import { Ledger } from "../src/storage/ledger.ts";
import { evaluate, index, type State, type Plan } from "../src/core/rules.ts";
import type { Contracts as C } from "../src/contracts/index.ts";

const entities: C["Entity"][] = [
  ...e.Scenario[0]!.testOnly,
  ...e.Entity.filter((x) => x.kind === "World" || x.kind === "Relationship"),
];
const base: State = { revision: 0, entities, contacts: [] };
const request = {
  version: "1.1",
  requestId: "wait",
  expectedRevision: 0,
  mode: "STRUCTURED",
  action: "WAIT",
  parameters: { seconds: 5 },
} as const;
const plan: Plan = {
  rule: "test-wait",
  guard: ["roll", 100, "lt"],
  changes: [{ op: "ADVANCE", seconds: 5 }],
};
const cleanup: (() => void)[] = [];
afterEach(() => {
  while (cleanup.length) cleanup.pop()!();
});
function file() {
  const dir = mkdtempSync(join(tmpdir(), "locus-"));
  cleanup.push(() => rmSync(dir, { recursive: true, force: true }));
  return join(dir, "test.sqlite");
}
function open(path: string) {
  const l = new Ledger(path, entities);
  cleanup.push(() => l.close());
  return l;
}
test("restart, duplicate before stale, two connections and replay", () => {
  const path = file(),
    a = new Ledger(path, entities),
    b = open(path);
  const result = a.commit("visitor", request, plan);
  a.close();
  expect(b.commit("visitor", request, plan)).toEqual(result);
  expect(() =>
    b.commit("visitor", { ...request, requestId: "other" }, plan),
  ).toThrow("stale");
  expect(() =>
    b.commit("visitor", { ...request, parameters: { seconds: 4 } }, plan),
  ).toThrow("conflict");
  expect(
    b.commit(
      "visitor",
      { ...request, requestId: "two", expectedRevision: 1 },
      { ...plan, guard: [1, 2, "gt"] },
    ).result.status,
  ).toBe("FAILED");
  const reopened = open(path);
  expect(reopened.replay()).toEqual(b.read());
  expect(index(b.read()).world.clock).toBe(5);
  expect(b.read().revision).toBe(2);
});
test("late insert failure rolls back snapshot, retry succeeds", () => {
  const path = file(),
    l = open(path),
    db = new DatabaseSync(path);
  cleanup.push(() => db.close());
  db.exec(
    "CREATE TRIGGER fault BEFORE INSERT ON journal BEGIN SELECT RAISE(ABORT,'fault'); END",
  );
  expect(() => l.commit("visitor", request, plan)).toThrow("fault");
  expect(l.replay()).toEqual(base);
  db.exec("DROP TRIGGER fault");
  l.commit("visitor", request, plan);
  db.exec("UPDATE journal SET receipt=json_set(receipt,'$.seed',999)");
  expect(() => l.replay()).toThrow("receipt mismatch");
});
test("no unsupported action or injected write", () => {
  const l = open(file());
  expect(() =>
    l.commit(
      "visitor",
      { ...request, action: "OBSERVE", parameters: {} },
      plan,
    ),
  ).toThrow("unsupported");
  expect(() =>
    l.commit("visitor", request, {
      ...plan,
      changes: [{ op: "MOVE", actor: "visitor", to: "market" }],
    }),
  ).toThrow("unsupported");
  expect(l.read()).toEqual(base);
});
test("typed references, uniqueness and parent cycles", () => {
  const yard = entities.find((x) => x.kind === "Location")!;
  for (const parentId of ["visitor", "missing", "yard"]) {
    expect(() =>
      index({
        ...base,
        entities: entities.map((x) => (x === yard ? { ...yard, parentId } : x)),
      }),
    ).toThrow();
  }
  expect(() => index({ ...base, entities: [...entities, yard] })).toThrow(
    "duplicate",
  );
});
test("deterministic seed, threshold and contact deduplication", () => {
  expect(evaluate(base, plan)).toEqual(evaluate(base, plan));
  const contact = {
    op: "CONTACT",
    actor: "visitor",
    knowledge: "dock",
  } as const;
  for (const threshold of [59, 60]) {
    const result = evaluate(base, {
      ...plan,
      guard: [{ trust: "pair" }, threshold, "gte"],
      changes: [
        contact,
        contact,
        { op: "MOVE", actor: "visitor", to: "market" },
      ],
    });
    expect(result.state.contacts.length).toBe(threshold === 59 ? 1 : 0);
    expect(index(result.state).ref("visitor", "Actor").location).toBe(
      threshold === 59 ? "market" : "yard",
    );
  }
  expect(base.contacts).toEqual([]);
});
test.each([
  [1, 0, "div"],
  [Number.MAX_SAFE_INTEGER, 1, "add"],
  [1, "not"],
  [1, 2],
  ["script"],
  Array(65).fill(1),
])("reject invalid expression %#", (...guard) => {
  expect(() =>
    evaluate(base, { ...plan, guard: guard as Plan["guard"] }),
  ).toThrow();
});
test("reject arbitrary fields, unregistered opcodes and partial changes", () => {
  for (const change of [
    { op: "WRITE", path: "clock" },
    { op: "ADVANCE", seconds: 1, admin: true },
    { op: "MOVE", actor: "visitor", to: "missing" },
  ]) {
    expect(() =>
      evaluate(base, {
        ...plan,
        changes: [...plan.changes, change] as Plan["changes"],
      }),
    ).toThrow();
    expect(index(base).world.clock).toBe(0);
  }
});
test("combined synthetic fixture resolves all entity kinds", () => {
  const combined = [...e.Scenario[0]!.testOnly, ...e.Entity];
  expect(new Set(combined.map((x) => x.kind)).size).toBe(14);
  expect(index({ ...base, entities: combined }).world.id).toBe("demo");
});
