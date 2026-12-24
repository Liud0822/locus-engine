import { library } from "../studio/library.ts";
import { materials } from "../studio/materials.ts";
import { DatabaseSync } from "node:sqlite";
import { vi } from "vitest";
import { overview } from "../src/tianli/batch.ts";
import { afterEach, expect, test } from "vitest";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { game } from "../src/alpha/service.ts";
import { loadScene, openLedger } from "../src/alpha/scene.ts";
import { offline, builder, material } from "../src/tianli/build.ts";
import { exportBatch, applyDecision } from "../src/tianli/batch.ts";
import { randomUUID } from "node:crypto";
const dirs: string[] = [];
afterEach(() => {
  vi.unstubAllEnvs();
  for (const dir of dirs.splice(0))
    rmSync(dir, { recursive: true, force: true });
});
function start(run = builder("demo")) {
  const root = mkdtempSync(join(tmpdir(), "zhedu-"));
  dirs.push(root);
  let task: Promise<void> | undefined;
  const settings = {
    root,
    worlds: "worlds",
    tokens: { cli: "x", web: "y", observer: "z" },
    commit: "test",
    build: (file: string) => (task = run(file)),
  };
  const play = game(settings);
  const key = play("web", {
    op: "new",
    version: "zhedu-v1",
    profile: "阿青",
  }).run!;
  const read = () => play("web", { op: "read", run: key });
  async function pick(name: string): Promise<{
    op: string;
    run: string;
    ordinal: number;
    revision: number | undefined;
    generation: string;
    requestId: string;
  }> {
    const r = read(),
      menu = r.menu!;
    const ordinal = menu.options.findIndex((l) => l.includes(name)) + 1;
    if (!ordinal && menu.options.includes("下一页")) {
      await pick("下一页");
      return pick(name);
    }
    if (!ordinal) throw Error(name + JSON.stringify(menu.options));
    const input = {
      op: "pick",
      run: key,
      ordinal,
      revision: r.revision,
      generation: menu.generation,
      requestId: randomUUID(),
    };
    play("web", input);
    await task;
    return input;
  }
  const path = join(root, "runs", key, "game.sqlite");
  return { play, key, read, pick, path, settings };
}
test("live publication, two witnesses, review, reopen and replay", async () => {
  const { play, key, read, pick, path, settings } = start();
  for (const s of ["歇脚院", "石作棚", "交谈", "选石料"]) await pick(s);
  expect(read().menu!.options.join()).not.toContain("再指给");
  const old = await pick("断石");
  expect(read().menu!.options.join()).toContain("再指给");
  expect(JSON.stringify(read().view)).not.toContain("先有线，后动锤");
  expect(() =>
    play("web", { ...old, requestId: randomUUID(), revision: read().revision }),
  ).toThrow();
  const input = await pick("再指给");
  const n = read().revision;
  play("web", input);
  await pick("回顾 · 这道");
  expect(read().revision).toBe(n);
  for (const s of ["上一页", "结束", "料桌", "交谈", "试开之前"]) await pick(s);
  expect(read().view!.history.at(-1)!.lines.join()).toContain("先有线");
  expect(game(settings)("web", { op: "read", run: key }).view).toEqual(
    read().view,
  );
  const db = openLedger(
    path,
    loadScene("worlds", "zhedu-v1"),
    "visitor",
    "resume",
  );
  try {
    expect(db.replay()).toEqual(db.read());
    expect(db.tianliStatus().branches[0]).toMatchObject({ grey: 2, total: 3 });
  } finally {
    db.close();
  }
  const second = play("web", {
    op: "new",
    version: "zhedu-v1",
    profile: "阿禾",
  }).run;
  expect(
    play("observer", { op: "read", run: second }).tianli!.branches,
  ).toEqual([]);
});
test("purchase first, complete delivery before introductory talk, no renewed offer", async () => {
  const { read, pick } = start();
  for (const s of [
    "歇脚院",
    "石作棚",
    "料桌",
    "交谈",
    "称呼",
    "怎么卖",
    "商量购买",
    "买木楔",
    "结束",
    "石作棚",
    "歇脚院",
    "交谈",
    "交付",
  ])
    await pick(s);
  expect(read().view!.coins).toBe(10);
  expect(read().menu!.options.join()).toContain("也就修好了");
  await pick("需要人帮忙");
  expect(read().view!.history.at(-1)!.lines.join()).toContain("已经收齐");
});
test("failed graph is atomic, valid retry and duplicate publish exactly once", () => {
  const db = openLedger(":memory:", loadScene("worlds", "zhedu-v1"), "visitor");
  try {
    for (const line of [
      "前往 路边棚",
      "交谈 运输工 工作",
      "交谈 运输工 工作",
    ]) {
      expect(
        db.interact("visitor", {
          op: "act",
          line,
          revision: db.read().revision,
          requestId: randomUUID(),
        }),
      ).toBe("SUCCESS");
    }
    const b = db.tianliBatch()!,
      d = offline(b),
      bad = structuredClone(d);
    const before = db.read();
    for (const change of ["disconnect", "social", "overdraw", "duplicate"]) {
      const rejected = structuredClone(d);
      const w = rejected.expansions![0]!.world;
      if (change === "disconnect") w.roads = [];
      if (change === "social") w.people[0]!.related = "no-person";
      if (change === "overdraw") w.jobs[0]!.reward = 20;
      if (change === "duplicate") w.places[0]!.id = "bench";
      expect(() => db.tianliApply(rejected)).toThrow();
      expect(db.read()).toEqual(before);
      expect(db.tianliStatus().releases).toHaveLength(0);
    }
    bad.expansions![0]!.steps[1]!.after = ["missing"];
    expect(() => db.tianliApply(bad)).toThrow();
    expect(db.tianliStatus().branches).toHaveLength(0);
    expect(db.tianliStatus().frontiers.active).toHaveLength(1);
    expect(db.tianliApply(d)).toBe("applied");
    expect(db.tianliApply(d)).toBe("duplicate");
    expect(db.tianliStatus().branches).toHaveLength(1);
    expect(db.reviewInputs()).toHaveLength(3);
  } finally {
    db.close();
  }
});
test.each([false, true])(
  "fake Codex builds from triggered topic, studio %s",
  async (linked) => {
    const dir = mkdtempSync(join(tmpdir(), "mock-"));
    dirs.push(dir);
    const cli = join(dir, "mock");
    const file = join(dir, "library.sqlite");
    const lib = library(file);
    const req = {
      book: "甲",
      entry: "",
      kind: "author",
      title: "旧渡",
      base: 0,
      parent: 0,
      request: randomUUID(),
      body: "唯一审定正文",
      note: "",
      refs: [],
      model: "codex",
    };
    await lib.submit(req);
    const entry = lib.state("甲").rows[0]!.entry;
    await lib.submit({
      ...req,
      entry,
      parent: 1,
      base: 1,
      kind: "accept",
      request: randomUUID(),
    });
    lib.close();
    vi.stubEnv("LOCUS_STUDIO_HOME", dir);
    vi.stubEnv("LOCUS_STUDIO_BOOK", linked ? "甲" : "");

    writeFileSync(
      cli,
      `#!/usr/bin/env node
 const fs=require("node:fs")
 if(process.argv[2]==="login")console.log("Logged in using ChatGPT")
 else {
 const b=JSON.parse(fs.readFileSync(0,"utf8").trim().split("\\n").at(-1))
 if(b.catalog){if(JSON.stringify(b).includes('唯一审定正文'))process.exit(5);fs.writeFileSync('answer.json',JSON.stringify({ids:[2]}));console.log(JSON.stringify({type:'turn.completed',usage:{input_tokens:1,output_tokens:1}}));process.exit(0)}
 if(${linked}?b.context.studio?.pages[0]?.body!=='唯一审定正文':!!b.context.studio)process.exit(6)
 if(!b.context.core||b.context.topics.length!==1||!b.context.topics[0].includes("洛岑")||process.env.LOCUS_HOME)process.exit(2)
 fs.writeFileSync("answer.json",JSON.stringify({batch:b.batch,digest:b.digest,triage:[],memory:{scope:b.memory.scope,base:b.memory.base,through:b.memory.through,summary:"关心选石。",entries:[]},expansions:[{frontier:b.frontiers[0].id,world:{places:[{id:"dock",name:"石渡口",description:"河道浅窄。"}],roads:[{from:"stone-shed",to:"dock",seconds:4}],people:[{id:"boatman",name:"闻井",alias:"摆渡人",at:"dock",intro:"有人靠着船。",background:"为人摆渡。",related:"luocen",relation:"常为石匠运料",greeting:"姓闻。"}],jobs:[{id:"rope",label:"短绳",detail:"麻绳",seller:"boatman",recipient:"luocen",price:1,reward:2,pitch:"一文。",done:"收好了。"}],updates:[{target:"stone-shed",description:"棚边露出通往渡口的小路。"}]},steps:[{key:"line",afterIntro:"",speaker:"luocen",after:[],question:"当时谁在旁边？",answer:"我闺女。"},{key:"say",afterIntro:"",speaker:"fulan",after:["line"],question:"你在场吗？",answer:"在。"}]}]}))
 }`,
      { mode: 0o700 },
    );
    const { read, pick, path, key } = start(builder("codex", cli));
    for (const s of ["歇脚院", "石作棚", "交谈", "选石料", "断石", "当时谁"])
      await pick(s);
    expect(read().view!.history.at(-1)!.lines.join()).toContain("我闺女");
    await pick("结束");
    expect(read().view!.scene).toContain("棚边露出");
    await pick("石渡口");
    expect(read().view!.scene).toContain("河道浅窄");
    await pick("交谈");
    await pick("怎么称呼");
    expect(read().view!.history.at(-1)!.lines.join()).toContain("闻井");
    const db = new DatabaseSync(path, { readOnly: true });
    try {
      const src = materials(db, key, "甲")[0]!;
      expect(src.refs).toEqual(linked ? [2] : []);
      expect(materials(db, key, "乙")[0]!.refs).toEqual([]);
      const again = library(file);
      try {
        await again.submit({
          ...req,
          kind: "source",
          base: 2,
          source: src.source,
          body: src.body,
          refs: src.refs,
          request: randomUUID(),
        });
        expect(again.state("甲").rows[0]!.source).toContain(key);
      } finally {
        again.close();
      }
    } finally {
      db.close();
    }
  },
);
test("generated economy, state change, next batch and deterministic restart", async () => {
  const { read, pick, path } = start();
  for (const s of [
    "歇脚院",
    "石作棚",
    "交谈",
    "选石料",
    "断石",
    "再指给",
    "结束",
    "料桌",
    "交谈",
    "试开之前",
    "结束",
    "石作棚",
    "交谈",
    "下次若",
    "结束",
    "旧磨房",
    "磨工",
    "称呼",
    "怎么卖",
    "商量购买",
    "买磨纹",
    "结束",
    "查看磨纹",
    "石作棚",
    "交谈",
    "交付磨纹",
    "交到后",
  ])
    await pick(s);
  expect(read().view!.scene).toContain("记数板");
  expect(read().view!.coins).toBe(9);
  expect(read().view!.history.at(-1)!.lines.join()).toContain("已收下");
  const db = openLedger(
    path,
    loadScene("worlds", "zhedu-v1"),
    "visitor",
    "resume",
  );
  try {
    expect(db.tianliStatus().branches).toHaveLength(2);
    expect(
      db.tianliStatus().timeline.filter((e) => e.stage === "已发布"),
    ).toHaveLength(2);
    expect(db.replay()).toEqual(db.read());
  } finally {
    db.close();
  }
});

import { initialize } from "../src/tianli/batch.ts";
import { consume } from "../src/tianli/branches.ts";

test("two groups need four of five each, even if total exceeds 80 percent", () => {
  const db = new DatabaseSync(":memory:");
  try {
    initialize(db);
    db.exec(
      "INSERT INTO world_release(revision,data,batch) VALUES(0,'{}','b')",
    );
    for (let n = 1; n <= 10; n++)
      db.prepare(
        "INSERT INTO local_branch(frontier,step,speaker,question,answer,needs,batch) VALUES(?,?,'a',?,'x','[]','b')",
      ).run(n <= 5 ? "first" : "second", String(n), String(n));
    const count = () =>
      db.prepare("SELECT count(*) n FROM tianli_frontier").get()!.n;
    for (let n = 1; n <= 8; n++) consume(db, n, n);
    expect(count()).toBe(0);
    consume(db, 9, 9);
    expect(count()).toBe(1);
    consume(db, 10, 10);
    expect(count()).toBe(1);
  } finally {
    db.close();
  }
});
test("periodic review after twelve revisions with interaction, never on menu paging", async () => {
  const { pick, play, key } = start();
  const count = () =>
    play("observer", { op: "read", run: key }).tianli!.branches.length;
  for (const s of ["歇脚院", "交谈", "称呼", "结束"]) await pick(s);
  for (let n = 0; n < 9; n++) await pick("观察");
  expect(count()).toBe(0);
  await pick("观察");
  expect(count()).toBe(1);
});
test("queued 80% renewal re-checks after publish and retires when fresh branches land, while story frontiers stay queued", async () => {
  const { pick, settings, key } = start(async () => {});
  for (const s of ["歇脚院", "石作棚", "交谈", "称呼", "选石料", "断石"])
    await pick(s);
  const db = new DatabaseSync(join(settings.root, "runs", key, "game.sqlite"), {
    timeout: 5000,
  });
  try {
    // Queue both a stale 80% renewal and an independent story frontier while frontier-stone is open
    const b = exportBatch(db)!;
    db.prepare(
      "INSERT OR IGNORE INTO tianli_frontier(id,target,note,revision,status,batch,kind) VALUES(?,?,?,?,'fired',NULL,'depletion')",
    ).run("stock-low", "luocen", "已消耗八成", 5);
    db.prepare(
      "INSERT OR IGNORE INTO tianli_frontier(id,target,note,revision,status,batch) VALUES(?,?,?,?,'fired',NULL)",
    ).run("frontier-move", "kerui-move", "迁居线索", 5);
    db.exec(
      "INSERT INTO tianli_frontier(id,target,note,revision,status,kind) VALUES('renew-fake','luocen','故事',5,'fired','story'),('renew-5-history','luocen','新履历',5,'fired','history')",
    );
    // Publish frontier-stone (adds fresh unvisited branches)
    expect(applyDecision(db, offline(b))).toBe("applied");
    const rows = db
      .prepare("SELECT id,status FROM tianli_frontier ORDER BY id")
      .all() as { id: string; status: string }[];
    expect(rows).toEqual([
      { id: "frontier-move", status: "fired" },
      { id: "frontier-stone", status: "consumed" },
      { id: "renew-5-history", status: "fired" },
      { id: "renew-fake", status: "fired" },
      { id: "stock-low", status: "consumed" },
    ]);
    expect(
      db
        .prepare(
          "select superseded_by from tianli_frontier where id='stock-low'",
        )
        .get()?.superseded_by,
    ).toBe(b.batch);
    const info = overview(db);
    expect(info.frontiers).toMatchObject({
      superseded: 1,
      consumed: 1,
      fired: 3,
    });
    expect(info.triggers.find((t) => t.id === "stock-low")?.superseded_by).toBe(
      b.batch,
    );
    expect(exportBatch(db)?.frontiers.map((x) => x.id)).toContain(
      "renew-5-history",
    );
  } finally {
    db.close();
  }
});

test("construction selects the current frontier without scaling with distant settlements", async () => {
  const { pick, path } = start();
  for (const s of ["歇脚院", "石作棚", "交谈", "选石料", "断石"]) await pick(s);
  const db = new DatabaseSync(path);
  try {
    const batch = JSON.parse(
      String(db.prepare("select payload from tianli_batch").get()!.payload),
    );
    const before = material(db, batch);
    expect(before.people.map((p) => p.speaker)).toContain("luocen");
    expect(before.people.map((p) => p.speaker)).toContain("stone-worker");
    expect(before.accounts?.find((a) => a.actor === "luocen")?.reserved).toBe(
      2,
    );
    expect(before.relations.some((r) => r[0] === "stone-worker")).toBe(true);
    const state = JSON.parse(
      String(db.prepare("select current from snapshot").get()!.current),
    );
    for (let i = 0; i < 500; i++) {
      const id = "remote-" + i,
        location = "far-" + i;
      state.entities.push(
        { kind: "Location", id: location, name: "远村" + i },
        { kind: "Actor", id, name: "旅人" + i, location },
        { kind: "Route", id: "r-" + i, from: location, to: "far-" + (i + 1) },
      );
      state.story.cast.push({ speaker: id, alias: "旅人" + i, facts: [] });
      state.economy.accounts.push({ actor: id, coins: 10 });
    }
    db.prepare("update snapshot set current=?").run(JSON.stringify(state));
    expect(material(db, batch)).toEqual(before);
    batch.items.push({ line: "寻找旅人499" });
    expect(material(db, batch).people.map((p) => p.speaker)).toContain(
      "remote-499",
    );
    batch.items = [];
    batch.frontiers = [{ target: "remote-499", id: "renew-17-history" }];
    expect(
      material(db, batch).places?.some((p) => p.location === "stone-shed"),
    ).toBe(true);
    expect(material(db, batch).people.map((p) => p.speaker)).toContain(
      "remote-499",
    );
  } finally {
    db.close();
  }
});

import { buildShape } from "../src/tianli/codex.ts";
import { versions } from "../src/tianli/working.ts";
test("working memory is bounded, atomic, fenced, isolated and restart-safe", async () => {
  vi.stubEnv("LOCUS_WORKING_MEMORY", "1");
  try {
    const { pick, path, play, key, read } = start(async () => {});
    for (const s of ["歇脚院", "石作棚", "交谈", "称呼", "选石料", "断石"])
      await pick(s);
    const db = new DatabaseSync(path);
    try {
      const b = exportBatch(db)!;
      expect(b.working?.version).toBe(0);
      expect(buildShape(b).required).toContain("working");
      const working = {
        base: 0,
        focus: "私有关注",
        decisions: "只核对证据",
        open: "来路",
        limits: "尚未证实",
      };
      const x = { ...offline(b), working };
      expect(() =>
        applyDecision(db, {
          ...x,
          working: { ...working, focus: "余".repeat(301) },
        }),
      ).toThrow();
      expect(() =>
        applyDecision(db, { ...x, working: { ...working, base: 1 } }),
      ).toThrow();
      expect(() => applyDecision(db, offline(b))).toThrow("missing working");
      const bad = structuredClone(x);
      bad.expansions![0]!.steps[0]!.speaker = "unknown-person";
      expect(() => applyDecision(db, bad)).toThrow();
      expect(versions(db)).toEqual([]);
      await pick("结束");
      await pick("观察");
      expect(applyDecision(db, x)).toBe("applied");
      expect(applyDecision(db, x)).toBe("duplicate");
      expect(versions(db)).toHaveLength(1);
      expect(versions(db)[0]!.revision).toBeLessThan(read().revision!);
      expect(JSON.stringify(read())).not.toContain("私有关注");
      expect(
        JSON.stringify(play("observer", { op: "read", run: key })),
      ).toContain("私有关注");
      db.exec(
        "insert into tianli_frontier(id,target,note,revision,status,kind) values('history-next','luocen','核对',6,'fired','history')",
      );
    } finally {
      db.close();
    }
    const next = new DatabaseSync(path);
    try {
      const b = exportBatch(next)!;
      expect(b.working?.version).toBe(1);
      expect(b.working?.prior?.focus).toBe("私有关注");
      expect(material(next, b).recent.length).toBeLessThanOrEqual(1);
    } finally {
      next.close();
    }
  } finally {
    vi.unstubAllEnvs();
  }
});

test("100 offline releases keep just one projected note, park repeats and retain constraints", async () => {
  vi.stubEnv("LOCUS_WORKING_MEMORY", "1");
  try {
    const { path } = start(async () => {});
    const db = new DatabaseSync(path);
    try {
      const add = db.prepare(
        "insert into tianli_frontier(id,target,note,revision,status,kind) values(?,'luocen','核对',0,'fired','history')",
      );
      let peak = 0;
      for (let i = 0; i < 100; i++) {
        add.run("renew-" + (1000 + i) + "-history");
        const b = exportBatch(db)!;
        expect(b.working?.version).toBe(i);
        if (i) {
          expect(b.working?.prior?.focus).toBe("关注第" + i + "项。");
          expect(b.working?.prior?.limits).toBe("尚待核证。");
          expect(b.working?.repeated).toBe(1);
          expect(b.working?.prior?.open.replace(/ /g, "")).toBe(
            (i >= 3 ? "" : "旧支线。") + "核对第" + i + "项。",
          );
          expect(b.working?.parked).toBe(i >= 3 ? 1 : 0);
        }
        peak = Math.max(peak, Buffer.byteLength(JSON.stringify(b.working)));
        const focus = "关注第" + (i + 1) + "项。";
        const working = {
          base: i,
          focus: focus + focus,
          decisions: "按既有材料记录。",
          open: "旧支线。核对第" + (i + 1) + "项。",
          limits: "尚待核证。",
        };
        expect(applyDecision(db, { ...offline(b), working })).toBe("applied");
      }
      expect(peak).toBeLessThan(512);
      expect(versions(db)[0]).toMatchObject({ repeated: 1, parked: 1 });
      expect(versions(db)).toHaveLength(8);
      expect(versions(db, 100)[99]!.note.open).toContain("旧支线");
      console.log("100 releases; peak projected working bytes", peak);
    } finally {
      db.close();
    }
  } finally {
    vi.unstubAllEnvs();
  }
});

test("delivery during generation supplies verified counterevidence without rewriting the archive", async () => {
  vi.stubEnv("LOCUS_WORKING_MEMORY", "1");
  try {
    const { path, pick } = start(async () => {});
    const db = new DatabaseSync(path);
    try {
      for (const s of [
        "歇脚院",
        "石作棚",
        "料桌",
        "交谈",
        "称呼",
        "怎么卖",
        "商量购买",
        "买木楔",
        "结束",
        "石作棚",
        "歇脚院",
        "交谈",
      ])
        await pick(s);
      db.exec(
        "insert into tianli_frontier(id,target,note,revision,status,kind) values('renew-300-history','luocen','核对',1,'fired','history')",
      );
      const b = exportBatch(db)!;
      expect(b.working?.verified.some((v) => v.item === "木楔包")).toBe(true);
      await pick("交付");
      const working = {
        base: 0,
        focus: "木楔尚在旅人手里。",
        decisions: "已购入。",
        open: "送交院主。",
        limits: "不代表完成修理。",
      };
      expect(applyDecision(db, { ...offline(b), working })).toBe("applied");
      const n = exportBatch(db)!;
      expect(n.working?.verified).toContainEqual({
        item: "木楔包",
        holder: "kerui",
        quantity: 1,
        delivered: true,
      });
      expect(versions(db)[0]!.note.focus).toBe(working.focus);
    } finally {
      db.close();
    }
  } finally {
    vi.unstubAllEnvs();
  }
});

test("差分和完整输入分别统计，同批两次纠错只计一次", () => {
  const db = new DatabaseSync(start().path);
  try {
    const log = db.prepare(
      "INSERT INTO build_log(at,batch,mode,stage,detail) VALUES(0,?,'codex',?,'')",
    );
    for (const [key, stage] of [
      ["old", "天理纠错"],
      ["a", "差分建设"],
      ["b", "完整建设"],
      ["a", "天理纠错"],
      ["a", "天理纠错"],
      ["c", "差分建设"],
    ] as const)
      log.run(key, stage);
    expect(overview(db).repairRates).toEqual(
      expect.arrayContaining([
        { stage: "差分建设", total: 2, repaired: 1 },
        { stage: "完整建设", total: 1, repaired: 0 },
      ]),
    );
  } finally {
    db.close();
  }
});
