import { test, expect } from "vitest";
import { DatabaseSync } from "node:sqlite";
import { screenReview, reviewQueue } from "../src/tianli/reading-review.ts";
const quote = "货物损坏由双方议定";
const group = {
  frontier: "a",
  world: {
    places: [],
    people: [],
    jobs: [],
    updates: [],
    roads: [],
    features: [{ name: "木签", at: "yard", detail: quote }],
  },
  steps: [],
};
const reading = { book: "折渡", pages: [] };
const item = {
  topic: "货损约定",
  reason: "何时划分责任",
  quote,
  kind: "选题",
  uses: ["接货", "退料"],
};
test("验证原文、拒绝重复用途、区分审定知识与核查", () => {
  expect(screenReview(group, item, reading).kind).toBe("选题");
  expect(
    screenReview(group, { ...item, quote: "大伙向来共同赔付" }, reading).kind,
  ).toBe("无效");
  expect(
    screenReview(group, { ...item, uses: ["接货", "接货。"] }, reading).kind,
  ).toBe("线索");
  const known = { ...reading, pages: [{ id: 1, kind: "accept", body: quote }] };
  expect(screenReview(group, item, known).kind).toBe("留局");
  expect(screenReview(group, { ...item, kind: "核查" }, known).kind).toBe(
    "核查",
  );
});
test("按局内主题聚合，独立来源只触发人工核查，开放批次不入队", () => {
  const db = new DatabaseSync(":memory:");
  try {
    db.exec(
      "create table build_log(seq integer primary key,batch,stage,detail);create table tianli_batch(id,status);insert into tianli_batch values ('a','applied'),('b','applied'),('c','open')",
    );
    const row = screenReview(group, { ...item, kind: "线索" }, reading);
    const put = (id: string, r: object) =>
      db
        .prepare(
          "insert into build_log(batch,stage,detail) values (?,'书房筛选',?)",
        )
        .run(id, JSON.stringify({ ...row, ...r }));
    put("a", {});
    put("a", {});
    put("b", { quote: "某户自行承担损失" });
    put("c", { kind: "核查" });
    expect(reviewQueue(db).watch[0]?.items).toHaveLength(2);
    put("b", {
      frontier: "other",
      source: "人物/saien",
      topic: "货损约定？",
      quote: "这笔生意事先议价",
    });
    expect(reviewQueue(db).pending.map((t) => t.kind)).toEqual(["复核来源"]);
  } finally {
    db.close();
  }
});

import { mkdtempSync, mkdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { aggregateReviews } from "../studio/aggregate.ts";
test("跨局聚合仅在多独立局交汇或选题/核查时进入书房待审队列，单局弱线索保留观察", () => {
  const dir = mkdtempSync(join(tmpdir(), "agg-review-"));
  try {
    const makeRun = (name: string, rows: object[]) => {
      const rdir = join(dir, "runs", name);
      mkdirSync(rdir, { recursive: true });
      const file = join(rdir, "game.sqlite");
      const db = new DatabaseSync(file);
      db.exec(
        "create table build_log(seq integer primary key,batch,stage,detail);create table tianli_batch(id,status);insert into tianli_batch values ('b1','applied')",
      );
      for (const r of rows)
        db.prepare(
          "insert into build_log(batch,stage,detail) values ('b1','书房筛选',?)",
        ).run(JSON.stringify(r));
      db.close();
    };
    const baseClue = screenReview(group, { ...item, kind: "线索" }, reading);
    makeRun("run-1", [
      baseClue,
      { ...baseClue, frontier: "b", topic: "单局碎事", quote: "另一条线索内容" },
    ]);
    makeRun("run-2", [
      { ...baseClue, frontier: "c", source: "人物/saien", quote: "不同局同题印证" },
    ]);
    const res = aggregateReviews([dir]);
    expect(res.scannedRuns).toBe(2);
    expect(res.ready.map((t) => [t.topic, t.kind, t.runs.length])).toEqual([
      ["货损约定", "跨局交汇", 2],
    ]);
    expect(res.watch.map((t) => t.topic)).toEqual(["单局碎事"]);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
