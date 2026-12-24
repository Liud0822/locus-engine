import { test, expect } from "vitest";
import { DatabaseSync } from "node:sqlite";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { gate } from "../src/tianli/gate.ts";
import { initialize, fireFrontiers } from "../src/tianli/batch.ts";
test("desk-only mode suppresses legacy story and only wakes once on a concrete gap", async () => {
  const dir = mkdtempSync(join(tmpdir(), "gate-test-"));
  const file = join(dir, "game.sqlite");
  const db = new DatabaseSync(file);
  const old = process.env.LOCUS_GATE;
  try {
    process.env.LOCUS_GATE = "1";
    initialize(db);
    db.exec("create table journal(revision integer)");
    fireFrontiers(
      db,
      {
        story: {
          frontiers: [{ on: "TALK_FACT", id: "story", target: "a" }],
          said: ["a"],
        },
      } as never,
      "actor",
      { result: { status: "SUCCESS" } } as never,
    );
    let calls = 0,
      wakes = 0;
    const respond = gate(
      async () => ({
        kind: "route",
        decision: ["ignore", "hold", "wake", "ignore"][calls++],
        reason: "test",
      }),
      () => {},
      async () => {
        wakes++;
      },
    );
    for (const line of ["木纹", "问路", "请带路", "请带路？"])
      await respond(file, {
        request: line,
        line,
        op: "act",
        target: "person",
        scene: "场景",
      });
    expect(calls).toBe(3);
    expect(wakes).toBe(1);
    db.exec(
      "insert into world_release(revision,data,batch) values(1,'{}','new')",
    );
    for (const request of ["请带路", "after-release"])
      await respond(file, {
        request,
        line: "请带路",
        target: "person",
        op: "act",
        scene: "场景",
      });
    expect(calls).toBe(4);
    expect(db.prepare("select kind from tianli_frontier").all()).toEqual([
      { kind: "desk" },
    ]);
  } finally {
    if (old === undefined) delete process.env.LOCUS_GATE;
    else process.env.LOCUS_GATE = old;
    db.close();
    rmSync(dir, { recursive: true, force: true });
  }
});
import { deskQueue } from "../src/tianli/gate.ts";
test("slow desk does not block play or overlap two turns for a save", async () => {
  const seen: string[] = [];
  let finish!: () => void;
  const delay = new Promise<void>((resolve) => (finish = resolve));
  const d = deskQueue(async (f, x) => {
    seen.push(x.line);
    await delay;
    return "ok";
  }, 15);
  const x = { line: "one", scene: "", op: "act" as const };
  const a = d.respond("a", x),
    b = d.respond("a", { ...x, line: "two" });
  expect(await a).toContain("没定论");
  expect(d.checking("a")).toBe(true);
  expect(d.checking("b")).toBe(false);
  expect(seen).toEqual(["one"]);
  finish();
  await b;
  expect(seen).toEqual(["one", "two"]);
  expect(d.checking("a")).toBe(false);
  expect(d.latest("a")?.text).toBe("ok");
  expect(d.latest("b")).toBeUndefined();
});

import { vi } from "vitest";
test("a cold Codex decision can arrive after 6.5 seconds without losing the request", async () => {
  const dir = mkdtempSync(join(tmpdir(), "gate-cold-"));
  const file = join(dir, "game.sqlite");
  const db = new DatabaseSync(file);
  vi.useFakeTimers();
  try {
    initialize(db);
    db.exec("create table journal(revision integer)");
    const wake = vi.fn(async () => {});
    const respond = gate(
      async () => {
        await new Promise((r) => setTimeout(r, 8000));
        return { kind: "action", decision: "wake", reason: "test" };
      },
      () => {},
      wake,
      "codex",
    );
    const done = respond(file, {
      target: "person",
      request: "test",
      line: "test",
      op: "act",
      scene: "",
    });
    await vi.advanceTimersByTimeAsync(8000);
    await done;
    expect(wake).toHaveBeenCalledTimes(1);
  } finally {
    vi.useRealTimers();
    db.close();
    rmSync(dir, { recursive: true, force: true });
  }
});
test("only a desk deadline forwards the original request once", async () => {
  const dir = mkdtempSync(join(tmpdir(), "gate-deadline-")),
    file = join(dir, "game.sqlite"),
    db = new DatabaseSync(file);
  vi.useFakeTimers();
  try {
    initialize(db);
    db.exec("create table journal(revision integer)");
    const dispatch = vi.fn(async () => {});
    const review = gate(
      async () => new Promise(() => {}),
      () => {},
      dispatch,
    );
    const x = {
      target: "person",
      request: "one",
      line: "原始行动",
      op: "act" as const,
      scene: "",
    };
    const result = review(file, x);
    await vi.advanceTimersByTimeAsync(30000);
    expect(await result).toContain("核实");
    await review(file, x);
    expect(dispatch).toHaveBeenCalledTimes(1);
    expect(
      db
        .prepare(
          "select note from tianli_frontier join desk_source on frontier=id where request='one'",
        )
        .get()?.note,
    ).toContain("原始行动");
    await gate(
      async () => {
        throw Error("format");
      },
      () => {},
      dispatch,
    )(file, { ...x, request: "two", line: "another" });
    expect(dispatch).toHaveBeenCalledTimes(1);
  } finally {
    vi.useRealTimers();
    db.close();
    rmSync(dir, { recursive: true, force: true });
  }
});
test("gate dedup uses world_release version fallback when working_memory is absent", async () => {
  const dir = mkdtempSync(join(tmpdir(), "gate-ver-"));
  const file = join(dir, "game.sqlite");
  const db = new DatabaseSync(file);
  try {
    db.exec(`CREATE TABLE build_log(at INTEGER,batch TEXT,mode TEXT,stage TEXT,detail TEXT);
      CREATE TABLE local_branch(speaker TEXT,question TEXT,answer TEXT,seen INTEGER,frontier TEXT);
      CREATE TABLE tianli_frontier(id TEXT PRIMARY KEY,target TEXT,note TEXT,revision INTEGER,status TEXT,batch TEXT,kind TEXT);
      CREATE TABLE world_release(serial INTEGER PRIMARY KEY,batch TEXT,data TEXT);
      CREATE TABLE journal(revision INTEGER PRIMARY KEY);`);
    let calls = 0;
    const review = gate(
      async () => {
        calls++;
        return { kind: "evidence", decision: "ignore", reason: "暂无新据" };
      },
      () => {},
      async () => {},
      "antigravity",
    );
    const input = {
      request: "req-1",
      target: "luocen",
      scene: "石作棚",
      line: "再看石纹",
      op: "act" as const,
    };
    await review(file, input);
    expect(calls).toBe(1);
    // Same release -> deduped
    await review(file, { ...input, request: "req-2" });
    expect(calls).toBe(1);
    // After 2 world releases (without working_memory), dedup window advances
    db.exec("INSERT INTO world_release VALUES(1,'b1','{}'),(2,'b2','{}')");
    await review(file, { ...input, request: "req-3" });
    expect(calls).toBe(2);
  } finally {
    db.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

import { diffConstraints } from "../src/tianli/diff.ts";
test("gate separates queued vs inflight frontiers and surfaces constraintDelta", async () => {
  const dir = mkdtempSync(join(tmpdir(), "gate-tristate-"));
  const file = join(dir, "game.sqlite");
  const db = new DatabaseSync(file);
  try {
    initialize(db);
    db.exec("create table journal(revision integer)");
    db.prepare(
      "INSERT INTO tianli_frontier(id,target,note,revision,status,kind) VALUES('f-run','luocen','待核实需求：订购5箱精盐',1,'fired','desk'),('f-wait','luocen','待核实需求：查看采石场旧账',2,'fired','desk')",
    ).run();
    db.prepare(
      "INSERT INTO tianli_batch(id,from_seq,through_seq,digest,payload,status,lease_until) VALUES('b1',0,1,'d',?,'open',9999999999999)",
    ).run(JSON.stringify({ frontiers: [{ id: "f-run", target: "luocen" }] }));

    const payloads: any[] = [];
    const review = gate(
      async (_key, data) => {
        payloads.push(data);
        return { kind: "detail", decision: "wake", reason: "新增时限与数量变更" };
      },
      () => {},
      async () => {},
    );
    await review(file, {
      request: "req-delta",
      target: "luocen",
      scene: "石作棚",
      line: "不要5箱精盐了，改为2箱并在3天内送到",
      op: "say",
    });
    expect(payloads).toHaveLength(1);
    expect(payloads[0].waiting).toEqual([{ note: "待核实需求：查看采石场旧账" }]);
    expect(payloads[0].inflight).toEqual([
      { target: "luocen", note: "待核实需求：订购5箱精盐" },
    ]);
    expect(payloads[0].constraintDelta.added).toContain("时限:3天");
    expect(payloads[0].constraintDelta.added).toContain("数量:2箱");
    expect(payloads[0].constraintDelta.conflicts).toContain("变更:5箱->2箱");
    expect(
      diffConstraints("查询精盐报价", ["查询精盐报价"]),
    ).toEqual({ added: [], conflicts: [] });
  } finally {
    db.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

test("gate short-circuits paraphrased retries of inflight demand without new constraints, but never blocks new topics", async () => {
  const dir = mkdtempSync(join(tmpdir(), "gate-coalesce-"));
  const file = join(dir, "game.sqlite");
  const db = new DatabaseSync(file);
  try {
    initialize(db);
    db.exec("create table journal(revision integer)");
    db.prepare(
      "INSERT INTO tianli_frontier(id,target,note,revision,status,kind) VALUES('f1','xupo','待核实需求：我数出三文钱递到摊上，等许婆把饼夹好递给我，当面点清再接过。。前台判断：交易',1,'fired','desk'),('f2','saien','待核实需求：请问怎么去石作棚。前台判断：问路',1,'fired','desk')",
    ).run();
    let calls = 0;
    const review = gate(
      async () => {
        calls++;
        return { kind: "detail", decision: "wake", reason: "新需求" };
      },
      () => {},
      async () => {},
    );
    // Paraphrased retry of same target with no new constraints -> 0 LLM calls
    const msg = await review(file, {
      request: "r1",
      target: "xupo",
      scene: "茶摊",
      line: "把钱递到摊上，接过饼。钱货当面点清。",
      op: "act",
    });
    expect(msg).toContain("核实中");
    expect(calls).toBe(0);
    // Same question stem but different destination -> must still call LLM
    await review(file, {
      request: "r2",
      target: "saien",
      scene: "路边棚",
      line: "请问怎么去采石场",
      op: "say",
    });
    expect(calls).toBe(1);
    // Same topic but mutated quantity -> must still call LLM
    await review(file, {
      request: "r3",
      target: "xupo",
      scene: "茶摊",
      line: "把四文钱递到摊上，接过饼。钱货当面点清。",
      op: "act",
    });
    expect(calls).toBe(2);
  } finally {
    db.close();
    rmSync(dir, { recursive: true, force: true });
  }
});
