import { test, expect, afterEach } from "vitest";
import { openLedger, loadScene } from "../src/alpha/scene.ts";
import { randomUUID } from "node:crypto";
import type { Ledger } from "../src/storage/ledger.ts";
const dbs: Ledger[] = [];
function start(version = "v2") {
  const db = openLedger(":memory:", loadScene("worlds", version), "visitor");
  dbs.push(db);
  return db;
}
afterEach(() => {
  while (dbs.length) dbs.pop()!.close();
});
function select(db: Ledger, label: string) {
  const { generation, options } = db.menu("visitor");
  const ordinal = options.findIndex((o) => o.includes(label)) + 1;
  expect(ordinal).toBeGreaterThan(0);
  return {
    op: "pick" as const,
    requestId: randomUUID(),
    generation,
    revision: db.read().revision,
    ordinal,
  };
}
function pick(db: Ledger, label: string) {
  return db.interact("visitor", select(db, label));
}
test("only visible layer, navigation does not tick, cannot reuse stale or foreign ordinals", () => {
  const a = start(),
    b = start("v1");
  expect(a.menu("visitor").options).toEqual(b.menu("visitor").options);
  expect(JSON.stringify(a.menu("visitor"))).not.toMatch(
    /河埠|短工|何叔|dock|布捆/,
  );
  const req = select(a, "大叔");
  expect(a.interact("visitor", req)).toBe("NAV");
  expect(a.interact("visitor", req)).toBe("NAV");
  expect(() => b.interact("visitor", req)).toThrow("stale");
  expect(() =>
    a.interact("visitor", { ...req, requestId: randomUUID() }),
  ).toThrow("stale");
  expect(() => a.interact("visitor", { ...req, ordinal: 2 })).toThrow(
    "conflict",
  );
  pick(b, "大叔");
  expect(a.menu("visitor").options).toEqual(b.menu("visitor").options);
  pick(a, "结束");
  expect(a.read().revision).toBe(0);
});
test("buy entirely with options, confirm once after interruption", () => {
  const db = start();
  pick(db, "大叔");
  pick(db, "称呼");
  pick(db, "附近");
  pick(db, "购买");
  expect(pick(db, "× 1")).toBe("INTERRUPTED");
  pick(db, "何叔");
  pick(db, "购买");
  const order = select(db, "× 1");
  for (let n = 0; n < 2; n++)
    expect(db.interact("visitor", order)).toBe("SUCCESS");
  expect(db.replay().economy?.accounts[0]?.coins).toBe(7);
  expect(db.history()).toHaveLength(4);
});
test("pages and return invalidate old choices", () => {
  const scene = loadScene("worlds", "v2");
  const route = scene.entities.find((x) => x.kind === "Route")!;
  for (let n = 0; n < 4; n++) {
    const id = "loc-" + n;
    scene.entities.push(
      {
        id,
        name: "路口" + n,
        kind: "Location",
        environment: { state: "UNKNOWN" },
        schemaVersion: "1.1",
      },
      { ...route, id: "route-" + n, to: id },
    );
  }
  const db = openLedger(":memory:", scene, "visitor");
  dbs.push(db);
  const first = db.menu("visitor");
  expect(first.options.length).toBeLessThanOrEqual(6);
  pick(db, "下一页");
  pick(db, "上一页");
  expect(db.menu("visitor").options).toEqual(first.options);
  expect(db.menu("visitor").generation).not.toBe(first.generation);
});

test("speech records exact input, replays stored reply and never executes words as commands", () => {
  const db = start();
  pick(db, "交谈");
  const speech = {
    op: "say" as const,
    generation: db.cursor().generation,
    requestId: randomUUID(),
    revision: 0,
    line: "购买 布 1 5",
  };
  expect(db.interact("visitor", speech, "我没听清。")).toBe("SUCCESS");
  db.interact("visitor", speech, "不应重复生成");
  expect(db.history()[0]!.result.perception[0]!.text).toBe("我没听清。");
  expect(db.replay().economy!.accounts[0]!.coins).toBe(12);
  expect(db.reviewInputs()[0]).toMatchObject({
    line: speech.line,
    reply: "我没听清。",
  });
  const action = {
    op: "act" as const,
    requestId: randomUUID(),
    revision: 1,
    line: "如果他不同意，我就离开。",
  };
  expect(db.interact("visitor", action)).toBe("UNSUPPORTED");
  expect(db.interact("visitor", action)).toBe("UNSUPPORTED");
  expect(db.reviewInputs()).toHaveLength(2);
  expect(db.read().revision).toBe(1);
  expect(() =>
    db.interact("visitor", { ...speech, revision: 1, requestId: randomUUID() }),
  ).toThrow("stale");
});
test("offline speech and exact synonyms reuse existing rules", () => {
  const db = start();
  pick(db, "交谈");
  for (const line of ["有没有活干？", "不确定的问题", "你好"]) {
    db.interact("visitor", {
      op: "say",
      generation: db.cursor().generation,
      requestId: randomUUID(),
      revision: db.read().revision,
      line,
    });
  }
  const words = db.history().map((r) => r.result.perception[0]!.text);
  expect(words[0]).toContain("短工");
  expect(words.slice(1)).toEqual(["对方想了想，没有细说。", "你好啊。"]);
  expect(db.replay().story?.said).toEqual(["labor"]);
});

test("private input review is bounded, instance-specific and preserves later arrivals", () => {
  const db = start(),
    other = start();
  function add(d: Ledger) {
    d.interact("visitor", {
      op: "act",
      requestId: randomUUID(),
      revision: 0,
      line: "去打听远方消息",
    });
  }
  add(db);
  add(other);
  const first = db.nextReview().token!;
  expect(() => other.markReviewed(first)).toThrow();
  for (let i = 0; i < 33; i++) add(db);
  db.markReviewed(first);
  expect(() => db.markReviewed(first)).toThrow();
  expect(db.reviewInputs()).toHaveLength(32);
  db.markReviewed(db.nextReview().token!);
  expect(db.reviewInputs()).toHaveLength(1);
  db.markReviewed(db.nextReview().token!);
  expect(db.nextReview().token).toBeNull();
  expect(db.replay().revision).toBe(0);
});
