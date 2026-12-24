import { expect, test, afterEach } from "vitest";
import { Ledger } from "../src/storage/ledger.ts";
import { employment } from "../fixtures/work.ts";
import { command } from "../src/local/http.ts";
import { cascade } from "../src/core/work.ts";
import { valid } from "../src/contracts/index.ts";
import { travel, cues } from "../fixtures/travel.ts";
const opened: Ledger[] = [];
afterEach(() => {
  while (opened.length) opened.pop()!.close();
});
function start(s = employment()) {
  const db = new Ledger(":memory:", s.data, s.cues, s.economy, s.job);
  opened.push(db);
  return db;
}
test("three narrative months, one ordered settlement and no remote tick", () => {
  const db = start();
  const other = () =>
    db
      .read()
      .entities.filter((e) => ["farm", "lin", "remote", "bell"].includes(e.id));
  const before = other();
  const request = command("打工 3", 0);
  const receipt = db.commit("visitor", request);
  expect(receipt.engine).toBe("phase45-v1");
  expect(receipt.events).toEqual(["receive", "count", "pay"]);
  expect(receipt.result.elapsedSeconds).toBe(0);
  expect(db.commit("visitor", request)).toEqual(receipt);
  expect(db.commit("visitor", command("打工 3", 1)).result.status).toBe(
    "FAILED",
  );
  const state = db.replay();
  expect(state.work?.settlement).toEqual({
    months: 3,
    received: 3,
    gross: 30,
    cost: 6,
    credited: 24,
    paid: true,
    requestId: request.requestId,
  });
  expect(state.economy?.accounts.map((a) => a.coins)).toEqual([36, 76]);
  expect(state.entities.find((e) => e.kind === "Item")?.holder).toBe("he");
  expect(other()).toEqual(before);
  expect(state.entities.find((e) => e.kind === "World")).not.toHaveProperty(
    "clock",
  );
});
test("short shipment stops at inspection", () => {
  const s = employment();
  s.job.expected = 4;
  const db = start(s);
  expect(db.commit("visitor", command("打工 3", 0)).events).toEqual([
    "receive",
    "count",
  ]);
  expect(db.replay().work?.settlement?.credited).toBe(0);
});
test("late payment error rolls back delivery and inspection", () => {
  const s = employment();
  s.economy.accounts[1]!.coins = 1;
  const db = start(s),
    before = db.read();
  expect(() => db.commit("visitor", command("打工 3", 0))).toThrow();
  expect(db.replay()).toEqual(before);
});
test("cyclic rules execute once and excessive fanout is rejected", () => {
  const cycle = {
    id: "again",
    on: "received" as const,
    apply: () => "received" as const,
  };
  expect(cascade("received", [cycle])).toEqual(["again"]);
  expect(() =>
    cascade(
      "received",
      Array.from({ length: 65 }, (_, i) => ({ ...cycle, id: String(i) })),
    ),
  ).toThrow();
});
test("observing does not consume progress, and wait with no matching event leaves entities alone", () => {
  const db = start();
  db.commit("visitor", command("观察", 0));
  db.commit("visitor", command("观察", 1));
  expect(db.commit("visitor", command("等待 2", 2)).events).toEqual([]);
  expect(
    db.commit("visitor", command("等待 20", 3)).result.elapsedSeconds,
  ).toBe(2);
  const before = db.read().entities;
  expect(
    db.commit("visitor", command("等待 99999", 4)).result.elapsedSeconds,
  ).toBe(99999);
  expect(db.replay().entities).toEqual(before);
  expect(db.commit("lin", command("等待 2", 5)).events).toEqual(["remote"]);
});
test("only listed actions contribute", () => {
  const data = travel();
  data.find((e) => e.kind === "Event")!.local!.actions = ["MOVE"];
  const db = new Ledger(":memory:", data, cues);
  opened.push(db);
  expect(db.commit("visitor", command("等待 999", 0)).events).toEqual([]);
  expect(
    db.commit("visitor", command("前往 街左集场", 1)).result.elapsedSeconds,
  ).toBe(4);
});
test("no client-provided wages or fractional months", () => {
  const req = command("打工 3", 0);
  expect(
    valid("Request", { ...req, parameters: { months: 3, wage: 100 } }),
  ).toBe(false);
  expect(valid("Request", { ...req, parameters: { months: 1.5 } })).toBe(false);
  expect(valid("Request", { ...req, version: "1.2" })).toBe(false);
});

test("unmigrated global due cannot silently enter new settlement", () => {
  const data = travel(),
    event = data.find((e) => e.kind === "Event")!;
  delete event.local;
  event.due = 4;
  const db = new Ledger(":memory:", data, cues);
  opened.push(db);
  expect(() => db.commit("visitor", command("等待 7", 0))).toThrow("migration");
  expect(db.read().revision).toBe(0);
});
