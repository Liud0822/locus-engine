import { test, expect, afterEach } from "vitest";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Ledger } from "../src/storage/ledger.ts";
import { command } from "../src/local/http.ts";
import { valid } from "../src/contracts/index.ts";
import { goods, shop } from "../fixtures/trade.ts";
import { cues } from "../fixtures/travel.ts";

const opened: Ledger[] = [];
function start(e = shop(), data = goods()) {
  const db = new Ledger(":memory:", data, undefined, e);
  opened.push(db);
  return db;
}
afterEach(() => {
  while (opened.length) opened.pop()!.close();
});
const buy = "购买 布 1 5";
function assets(db: Ledger) {
  const s = db.read();
  return {
    accounts: s.economy!.accounts,
    items: s.entities.filter((i) => i.kind === "Item"),
  };
}
test("interrupt before handover, restart twice, duplicate delivery, replay", () => {
  const dir = mkdtempSync(join(tmpdir(), "locus-trade-"));
  const connect = () =>
    new Ledger(join(dir, "store.sqlite"), goods(), cues, shop());
  let db = connect();
  try {
    const before = assets(db);
    const interrupted = command(buy, 0);
    expect(db.commit("visitor", interrupted).result).toMatchObject({
      status: "INTERRUPTED",
      elapsedSeconds: 4,
    });
    expect(assets(db)).toEqual(before);
    db.close();
    db = connect();
    expect(db.commit("visitor", interrupted).result.status).toBe("INTERRUPTED");
    const retry = command(buy, 1);
    const receipt = db.commit("visitor", retry);
    expect(receipt.result.status).toBe("SUCCESS");
    db.close();
    db = connect();
    expect(db.commit("visitor", retry)).toEqual(receipt);
    expect(db.replay()).toEqual(db.read());
    const { accounts, items } = assets(db);
    expect(accounts).toMatchObject([{ coins: 7 }, { coins: 5 }]);
    expect(items.filter((i) => i.type === "bundle")).toMatchObject([
      { quantity: 2, holder: "he", owner: "he" },
      { quantity: 1, holder: "visitor", owner: "visitor" },
    ]);
    expect(items.reduce((n, i) => n + i.quantity * i.grams, 0)).toBe(350);
  } finally {
    db.close();
    rmSync(dir, { force: true, recursive: true });
  }
});
test.each(["coins", "capacityGrams"] as const)(
  "insufficient %s leaves assets untouched",
  (field) => {
    const economy = shop();
    economy.accounts[0]![field] = 0;
    const db = start(economy),
      before = assets(db);
    expect(db.commit("visitor", command(buy, 0)).result).toMatchObject({
      status: "FAILED",
      elapsedSeconds: 0,
    });
    expect(assets(db)).toEqual(before);
  },
);
test.each([
  "购买 布 1 4",
  "购买 布 4 20",
  "取回 布 1",
  "购买 包袱 1 10",
  "购买 cloth 1 10",
])("reject %s without charge", (line) => {
  const db = start(),
    before = assets(db);
  expect(db.commit("visitor", command(line, 0)).result.status).toBe("FAILED");
  expect(assets(db)).toEqual(before);
});
test("can recover own deposit once, then buy exactly to capacity", () => {
  const db = start();
  expect(db.commit("visitor", command("取回 包袱 1", 0)).result.status).toBe(
    "SUCCESS",
  );
  expect(db.commit("visitor", command("取回 包袱 1", 1)).result.status).toBe(
    "FAILED",
  );
  expect(db.commit("visitor", command("购买 布 2 10", 2)).result.status).toBe(
    "SUCCESS",
  );
  expect(assets(db).accounts[0]).toMatchObject({ coins: 2 });
  expect(assets(db).items.find((i) => i.id === "parcel")).toMatchObject({
    owner: "visitor",
    holder: "visitor",
  });
});
test("full transfer preserves item ID", () => {
  const e = shop();
  Object.assign(e.accounts[0]!, { coins: 15, capacityGrams: 300 });
  const db = start(e);
  expect(db.commit("visitor", command("购买 布 3 15", 0)).result.status).toBe(
    "SUCCESS",
  );
  expect(assets(db).items.find((i) => i.id === "cloth")).toMatchObject({
    holder: "visitor",
    quantity: 3,
  });
  expect(assets(db).accounts.map((a) => a.coins)).toEqual([0, 15]);
});
test("in transit cannot transact at departure location", () => {
  const db = new Ledger(":memory:", goods(), cues, shop());
  opened.push(db);
  db.commit("visitor", command("前往 街左集场", 0));
  expect(db.commit("visitor", command(buy, 1)).result.status).toBe("FAILED");
});
test("overflow rolls back", () => {
  const e = shop();
  e.accounts[1]!.coins = Number.MAX_SAFE_INTEGER;
  const db = start(e);
  expect(() => db.commit("visitor", command(buy, 0))).toThrow();
  expect(db.read().revision).toBe(0);
});
test("closed contract prevents price injection and version downgrade", () => {
  const req = command(buy, 0);
  expect(valid("Request", { ...req, version: "1.1" })).toBe(false);
  for (const patch of [
    { price: 0 },
    { quantity: 0 },
    { budget: -1 },
    { quantity: 0.1 },
    { holder: "he" },
  ]) {
    expect(
      valid("Request", {
        ...req,
        parameters: { label: "布", quantity: 1, budget: 5, ...patch },
      }),
    ).toBe(false);
  }
});
test("unavailable and ambiguous offers do not expose item or seller details", () => {
  const e = shop();
  e.offers.push({ ...e.offers[0]! });
  const data = goods();
  const seller = data.find((x) => x.kind === "Actor" && x.id === "he");
  if (seller?.kind === "Actor") seller.location = "market";
  for (const db of [start(e), start(shop(), data)]) {
    const result = db.commit("visitor", command(buy, 0)).result;
    expect(result.status).toBe("FAILED");
    expect(result.perception).toEqual([
      { type: "VISUAL", text: "这次没能办成。" },
    ]);
  }
});
test("existing load counts against capacity", () => {
  const e = shop();
  e.accounts[0]!.capacityGrams = 249;
  const db = start(e);
  db.commit("visitor", command("取回 包袱 1", 0));
  const before = assets(db);
  expect(db.commit("visitor", command("购买 布 2 10", 1)).result.status).toBe(
    "FAILED",
  );
  expect(assets(db)).toEqual(before);
});
