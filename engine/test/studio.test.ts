import { expect, test } from "vitest";
import { library, type Input } from "../studio/library.ts";
import { randomUUID } from "node:crypto";
const input = (base: number, kind = "draft", body = "题"): Input => ({
  book: "甲",
  kind,
  body,
  base,
  title: "稿",
  entry: "",
  parent: 0,
  note: "",
  refs: [],
  request: randomUUID(),
  model: "codex",
});
const answer = (n: number) => ({
  result: { story: "正文" + n, title: "稿", memory: "记忆" + n },
  tokens: 1,
});
test("百轮续写仅传当前记忆与未整理改动，保留历史，重试不重复调用", async () => {
  let n = 0;
  const lib = library(":memory:", () => async (s) => {
    const data = JSON.parse(s.slice(s.indexOf("\n") + 1));
    expect(data.previousMemory).toBe(n ? "记忆" + n : "");
    expect(data.authorEdits.length).toBe(n && n % 5 === 0 ? 1 : 0);
    expect(s).not.toContain("未选素材");
    expect(s.length).toBeLessThan(1000);
    return answer(++n);
  });
  try {
    await lib.submit(input(0, "source", "未选素材"));
    for (let i = 1; i <= 100; i++) {
      const req = input(lib.state("甲").head);
      const ids = await lib.submit(req);
      expect(await lib.submit(req)).toEqual(ids);
      if (i % 5 === 0) await lib.submit(input(ids[1]!, "author", "改动"));
    }
    expect(n).toBe(100);
    expect(lib.state("甲").rows).toHaveLength(221);
    expect(lib.state("甲").memory?.body).toBe("记忆100");
    await expect(
      lib.submit({ ...input(0), book: "乙", refs: [1] }),
    ).rejects.toThrow("当前世界");
  } finally {
    lib.close();
  }
});
test("晚到稿件单独保存，错误输出不写入记忆", async () => {
  let invalid = false;
  const lib = library(
    ":memory:",
    () => async () => (invalid ? { result: {}, tokens: 0 } : answer(1)),
  );
  try {
    const late = lib.submit(input(0));
    await lib.submit(input(0, "author"));
    await late;
    expect(lib.state("甲").rows.map((r) => r.kind)).toEqual([
      "conflict",
      "author",
    ]);
    invalid = true;
    await expect(lib.submit(input(2))).rejects.toThrow();
    expect(lib.state("甲").head).toBe(2);
    expect(lib.state("甲").memory).toBeUndefined();
  } finally {
    lib.close();
  }
});
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { gameShelf, shelf, shelfCache } from "../studio/catalog.ts";
test("书房按题选读，审定撤回后不再送入游戏，跨世界和越权编号不返回正文", async () => {
  const dir = mkdtempSync(join(tmpdir(), "shelf-")),
    file = join(dir, "library.sqlite");
  let calls = 0;
  const lib = library(file, () => async (s) => {
    calls++;
    if (calls === 2) {
      expect(s).not.toContain("私有正文");
      return { result: { ids: [2] }, tokens: 3 };
    }
    if (calls === 3)
      expect(JSON.parse(s.split("\n").at(-1)!).selected[0].body).toBe(
        "私有正文",
      );
    return answer(1);
  });
  try {
    await lib.submit(input(0, "author", "私有正文"));
    const entry = lib.state("甲").rows[0]!.entry;
    await lib.submit({ ...input(1, "accept", "私有正文"), parent: 1, entry });
    await lib.submit(input(2, "memory", ""));
    await lib.submit({ ...input(3), autoRead: true });
    expect(lib.state("甲").rows[1]?.usage).toBe(4);
    expect(shelf(file, "乙")).toEqual([]);
    const cache = shelfCache();
    let reads = 0;
    const pick = (id: number, scope = "game1") =>
      gameShelf(
        "甲",
        "题",
        async () => {
          reads++;
          return { result: { ids: [id] }, tokens: 2 };
        },
        new AbortController().signal,
        () => {},
        file,
        cache,
        scope,
      );
    expect((await pick(1)).pages).toEqual([]);
    expect((await pick(2)).pages[0]?.body).toBe("私有正文");
    expect((await pick(2)).pages[0]?.body).toBe("私有正文");
    expect(reads).toBe(2);
    await pick(2, "game2");
    expect(reads).toBe(3);
    await lib.submit({ ...input(5, "reject"), parent: 2, entry });
    expect((await pick(2)).pages).toEqual([]);
  } finally {
    lib.close();
    rmSync(dir, { recursive: true, force: true });
  }
});
import { seed } from "../studio/seed.ts";
import { existsSync } from "node:fs";
test("重复导入保持编号，创作基线可查，提案和候选不自动转为正史", async () => {
  const dir = mkdtempSync(join(tmpdir(), "seed-")),
    file = join(dir, "library.sqlite");
  try {
    const first = await seed(file, []);
    const again = await seed(file, []);
    expect(again).toEqual(first);
    if (!existsSync(new URL("../../LOCUS_WORLD_FOUNDATION_v0.1.md", import.meta.url)))
      return;
    const lib = library(file);
    try {
      const rows = lib.state("折渡").rows;
      const baseline = rows.filter((r) => r.kind === "baseline");
      expect(baseline.length).toBeGreaterThan(10);
      expect(shelf(file, "折渡").map((r) => r.id)).toEqual(
        rows
          .filter((r) => ["accept", "baseline"].includes(r.kind))
          .map((r) => r.id),
      );
      expect(rows.some((r) => r.kind === "proposal")).toBe(true);
      expect(rows.some((r) => r.kind === "source")).toBe(true);
      const st = lib.state("折渡");
      expect(st.dirty).toBe(true);
      expect(st.guide?.body).toContain("世界不是围绕");
      const accepted = rows.filter((r) => r.kind === "accept");
      expect(accepted).toHaveLength(2);
      expect(accepted.map((r) => r.body).join("")).not.toMatch(
        /广伯|娜苇|审定履历/,
      );
      const approved = accepted.find((r) => r.title.includes("地方志"))!;
      for (const question of [
        "战时征粮",
        "前些年这儿打过仗吗？",
        "战后哪两方停战？",
      ]) {
        const war = await gameShelf(
          "折渡",
          question,
          async () => ({ result: { ids: [approved.id] }, tokens: 1 }),
          new AbortController().signal,
          () => {},
          file,
        );
        expect(
          war.pages.some(
            (p) => p.kind === "baseline" && p.body.includes("第二次区域战争"),
          ),
        ).toBe(true);
      }
      expect(approved.body).not.toContain("审定与修订履历");
      const result = await gameShelf(
        "折渡",
        "清沟",
        async () => ({ result: { ids: [approved.id] }, tokens: 1 }),
        new AbortController().signal,
        () => {},
        file,
      );
      expect(result.guidance?.body).toBe(st.guide?.body);
      expect(result.pages[0]?.body).toContain("清沟");
      await expect(lib.submit(input(0, "baseline"))).rejects.toThrow(
        "未知操作",
      );
    } finally {
      lib.close();
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

import { DatabaseSync } from "node:sqlite";
import { materials } from "../studio/materials.ts";
test("按批取材须主动选择原话，保留合并意图并排除前台判断和未发布批次", () => {
  const db = new DatabaseSync(":memory:");
  try {
    db.exec(
      "CREATE TABLE tianli_batch(id TEXT,status TEXT,payload TEXT,decision TEXT)",
    );
    const put = db.prepare("INSERT INTO tianli_batch VALUES(?,?,?,?)");
    const payload = JSON.stringify({
      frontiers: [
        {
          id: "one",
          kind: "desk",
          note: "待核实需求：找赶车人。前台判断：缺人\n待核实需求：核对水源。前台判断：缺地点",
        },
        { kind: "history", note: "无关记录" },
      ],
    });
    const content = JSON.stringify({
      expansions: [
        {
          world: {
            places: [{ name: "院后", description: "寄车处" }],
            people: [],
            jobs: [],
            updates: [],
          },
          steps: [],
        },
      ],
    });
    for (const mode of ["stale", "open", "applied"])
      put.run(mode, mode, payload, content);
    expect(materials(db, "run", "甲")[0]?.body).toBe("院后 · 寄车处");
    const rows = materials(db, "run", "甲", true);
    expect(rows).toHaveLength(1);
    expect(rows[0]?.body).toContain("找赶车人\n核对水源");
    expect(rows[0]?.body).not.toMatch(/无关记录|前台判断|缺人|缺地点/);
    db.exec(
      "CREATE TABLE desk_source(request TEXT,frontier TEXT); CREATE TABLE desk_review(request TEXT,line TEXT); INSERT INTO desk_source VALUES('r','one'),('s','two'); INSERT INTO desk_review VALUES('r','原话。前台判断：保留'),('s','其他批次')",
    );
    const text = materials(db, "run", "甲", true)[0]?.body;
    expect(text).toContain("原话。前台判断：保留");
    expect(text).not.toMatch(/其他批次|找赶车人/);
    expect(materials(db, "run", "甲")[0]?.body).toBe("院后 · 寄车处");
  } finally {
    db.close();
  }
});

test("同一人物的相关追问复用书目，新增历史或调查对象仍重新选读", () => {
  const c = shelfCache();
  c.put(
    "session/speaker/catalog",
    "想找点落脚和挣钱的营生，简图上这镇子和周边的商路如何？",
    [8, 9],
  );
  const follow = "我买一张简图，运货这边还有活干吗？西口通往哪里？";
  expect(c.get("session/speaker/catalog", follow)).toEqual([8, 9]);
  expect(
    c.get("session/speaker/catalog", follow + "当年打仗呢？"),
  ).toBeUndefined();
  expect(
    c.get("session/speaker/catalog", follow + "看一下地契。"),
  ).toBeUndefined();
  expect(c.get("session/speaker/revised", follow)).toBeUndefined();
  expect(c.get("session/other/catalog", follow)).toBeUndefined();
});

test("多行合并需求按子项命中书房缓存，仅对未命中子项调用选读并合并正文", async () => {
  const dir = mkdtempSync(join(tmpdir(), "shelf-partial-")),
    file = join(dir, "library.sqlite");
  const lib = library(file);
  try {
    await lib.submit(input(0, "author", "商路正文"));
    const e1 = lib.state("甲").rows[0]!.entry;
    await lib.submit({ ...input(1, "accept", "商路正文"), parent: 1, entry: e1 });
    await lib.submit(input(2, "author", "税房正文"));
    const e2 = lib.state("甲").rows[0]!.entry;
    await lib.submit({ ...input(3, "accept", "税房正文"), parent: 3, entry: e2 });
    const ids = shelf(file, "甲").map((p) => p.id);
    const [taxId, roadId] = ids; // ordered by id DESC
    const cache = shelfCache();
    const seenTopics: string[] = [];
    const stages: string[] = [];
    const send = async (prompt: string) => {
      const payload = JSON.parse(prompt.slice(prompt.indexOf("\n") + 1));
      seenTopics.push(payload.topic);
      return {
        result: { ids: [payload.topic.includes("税房") ? taxId! : roadId!] },
        tokens: 5,
      };
    };
    const run = (topic: string) =>
      gameShelf(
        "甲",
        topic,
        send,
        new AbortController().signal,
        (_stage, detail) => stages.push(detail),
        file,
        cache,
        "game-1",
      );
    // 1. Seed single-line cache for road
    const r1 = await run("待核实需求：简图上西口商路和挣钱营生。前台判断：补线索");
    expect(r1.pages.map((p) => p.body)).toEqual(["商路正文"]);
    expect(seenTopics).toHaveLength(1);

    // 2. Merged two-line topic: first line hits cache, only second line calls browse
    const r2 = await run(
      "待核实需求：买一张简图，西口商路和运货营生怎么走？前台判断：补线索\n待核实需求：税房规矩怎么算？前台判断：查税房",
    );
    expect(seenTopics).toHaveLength(2);
    expect(seenTopics[1]).toContain("税房");
    expect(seenTopics[1]).not.toContain("简图");
    expect(r2.pages.map((p) => p.body).sort()).toEqual(["商路正文", "税房正文"]);
    expect(JSON.parse(stages[1]!).cache).toBe("partial");

    // 3. Re-running merged topic now hits 100% cache with 0 browse calls
    const r3 = await run(
      "待核实需求：买一张简图，西口商路和运货营生怎么走？前台判断：补线索\n待核实需求：税房规矩怎么算？前台判断：查税房",
    );
    expect(seenTopics).toHaveLength(2);
    expect(r3.pages.map((p) => p.body).sort()).toEqual(["商路正文", "税房正文"]);
    expect(JSON.parse(stages[2]!).cache).toBe("hit");
  } finally {
    lib.close();
    rmSync(dir, { recursive: true, force: true });
  }
});
