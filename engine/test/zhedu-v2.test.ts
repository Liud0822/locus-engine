import { test, expect, afterEach } from "vitest";
import { game } from "../src/alpha/service.ts";
import { loadScene, openLedger, bind } from "../src/alpha/scene.ts";
import { speakers } from "../src/core/story.ts";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { randomUUID } from "node:crypto";
import { DatabaseSync } from "node:sqlite";
import { material } from "../src/tianli/build.ts";
import { prompt } from "../src/tianli/codex.ts";
const scene = loadScene("worlds", "zhedu-v2");
const dirs: string[] = [];
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});
function visit(fixture?: typeof scene) {
  const root = mkdtempSync(join(tmpdir(), "west-"));
  dirs.push(root);
  if (fixture)
    writeFileSync(
      join(root, fixture.version + ".json"),
      JSON.stringify(fixture),
    );
  const play = game({
    root,
    worlds: fixture ? root : "worlds",
    tokens: { web: "x", cli: "y", observer: "z" },
    commit: "test",
  });
  const run = play("web", {
    op: "new",
    version: scene.version,
    profile: "阿禾",
  }).run!;
  const read = () => play("web", { op: "read", run });
  const observer = () => play("observer", { op: "read", run });
  function pick(...steps: string[]) {
    for (const name of steps) {
      for (let n = 0; ; n++) {
        const r = read(),
          menu = r.menu!,
          opts = menu.options;
        let i = opts.findIndex(
          (x) => x.includes(name) && !x.startsWith("回顾"),
        );
        const turn = i < 0;
        if (turn) i = opts.indexOf("下一页");
        if (i < 0 || n > 8) throw Error(name + opts.join());
        play("web", {
          op: "pick",
          run,
          revision: r.revision,
          generation: menu.generation,
          requestId: randomUUID(),
          ordinal: i + 1,
        });
        if (!turn) break;
      }
    }
  }
  const file = join(root, "runs", run, "game.sqlite");
  return { pick, read, observer, file };
}
test("all residents are reachable and matter references are checked", () => {
  for (const p of scene.profiles) bind(scene, p.id);
  const actors = scene.entities.filter((e) => e.kind === "Actor");
  const places = new Set(["west-road"]);
  for (let i = 0; i < 11; i++)
    for (const r of scene.entities)
      if (r.kind === "Route" && places.has(r.from)) places.add(r.to);
  expect(places.size).toBe(11);
  expect(actors.every((a) => places.has(a.location))).toBe(true);
  expect(speakers(scene.story)).toHaveLength(10);
  const wrong = structuredClone(scene);
  wrong.story.matters![0]!.people.push("ghost");
  expect(() => bind(wrong, "visitor")).toThrow();
});
const paths: Record<string, string[]> = {
  craft: ["歇脚院", "石作棚", "棚外料桌", "交谈", "还想学", "最难选"],
  water: ["菜地", "交谈", "叶子", "谁清"],
  grain: ["菜地", "交谈", "打仗", "凭据"],
  freight: ["路边棚", "交谈", "长途货", "值得冒险"],
  wall: [
    "歇脚院",
    "石作棚",
    "北岸石渡",
    "采石场账棚",
    "北岸料坪",
    "交谈",
    "是一对",
    "整坑",
  ],
  "ferry-history": [
    "歇脚院",
    "石作棚",
    "北岸石渡",
    "老渡口",
    "交谈",
    "船工刻",
    "老石头",
  ],
};
for (const [id, path] of Object.entries(paths))
  test(id + " heard is not done", () => {
    const { pick, read, observer, file } = visit();
    const before = observer().matters!.map((m) => m.status);
    pick(...path);
    expect(read().view!.coins).toBe(8);
    expect(read().matters).toBeUndefined();
    expect(observer().matters!.map((m) => m.status)).toEqual(before);
    const db = openLedger(file, scene, "traveler", "resume");
    try {
      expect(db.replay()).toEqual(db.read());
      const b = db.tianliBatch()!;
      expect(b.frontiers.map((f) => f.id)).toEqual(["local-" + id]);
      const sql = new DatabaseSync(file, { readOnly: true });
      try {
        const context = material(sql, b);
        expect(context.matters).toHaveLength(1);
        const data = { ...b, context };
        expect(prompt(data)).not.toContain("必须同时含新地点");
      } finally {
        sql.close();
      }
    } finally {
      db.close();
    }
  });
test("delivery records only the actual change", () => {
  const { pick, observer, read } = visit();
  const before = observer().matters!.map((m) => m.status);
  pick(
    "歇脚院",
    "石作棚",
    "棚外料桌",
    "交谈",
    "称呼",
    "木楔怎么卖",
    "商量购买",
    "买木楔",
    "结束",
    "石作棚",
    "西口歇脚院",
    "交谈",
    "交付木楔",
  );
  expect(read().view!.coins).toBe(10);
  const after = observer().matters!.map((m) => m.status);
  expect(after[0]).toContain("未修好");
  expect(after.slice(1)).toEqual(before.slice(1));
});

import { publish, extras } from "../src/tianli/branches.ts";
import { reply } from "../src/npc/voice.ts";
function releaseForTest(file: string, road = false) {
  const d = new DatabaseSync(file);
  try {
    d.exec("BEGIN IMMEDIATE");
    publish(
      d,
      { batch: "trial", frontiers: [{ id: "trial" }] } as unknown as Parameters<
        typeof publish
      >[1],
      [
        {
          frontier: "trial",
          world: {
            jobs: [],
            people: [],
            updates: [],
            places: road
              ? [
                  {
                    id: "outside",
                    name: "镇外松林",
                    description: "路边是大片松林。",
                  },
                ]
              : [],
            roads: road
              ? [{ from: "west-road", to: "outside", seconds: 2 }]
              : [],
          },
          steps: [
            {
              key: "offer",
              speaker: "fulan",
              question: "不用等柯芮来确认，我现在付四文买下行吗？",
              answer: "四文一包。",
              after: [],
              afterIntro: "",
            },
          ],
        },
      ],
      ["trial"],
    );
    d.exec("COMMIT");
  } finally {
    d.close();
  }
}
test("a released exit can actually be traversed in both directions and replayed", () => {
  const { file, pick, read } = visit();
  releaseForTest(file, true);
  pick("镇外松林");
  expect(read().view!.scene).toContain("松林");
  pick("镇西旧道");
  const l = openLedger(file, scene, "traveler", "readonly");
  try {
    expect(l.replay()).toEqual(l.read());
  } finally {
    l.close();
  }
});
test("text publication preserves the displayed page and a sold package cannot be offered again", () => {
  const { file, pick, read } = visit();
  pick("歇脚院", "石作棚", "棚外料桌", "交谈", "称呼", "木楔怎么卖");
  const before = read().menu;
  releaseForTest(file);
  expect(read().menu).toEqual(before);
  pick("商量购买", "买木楔");
  const d = new DatabaseSync(file);
  try {
    const state = JSON.parse(
      String(d.prepare("select current from snapshot").get()!.current),
    );
    expect(
      extras(d, state, "traveler").some((o) => o.label.includes("付四文")),
    ).toBe(false);
  } finally {
    d.close();
  }
});
test("speech cannot prematurely announce a transfer", async () => {
  for (const content of [
    "行，两文，图给你。",
    "那行，这包木楔你拿去，四文钱我收下。",
  ]) {
    const result = await reply(
      { prompt: { speech: "我想买。" } } as Parameters<typeof reply>[0],
      async () => ({ content }),
    );
    expect(result).not.toBe(content);
  }
});
import { singleRoads } from "../src/tianli/build.ts";
test("collapse only an explicit return leg with identical duration", () => {
  const a = { from: "west-road", to: "outside", seconds: 12 };
  const b = { from: a.to, to: a.from, seconds: 12 };
  expect(singleRoads([a, b])).toEqual([a]);
  expect(singleRoads([a, { ...b, seconds: 11 }])).toHaveLength(2);
  expect(singleRoads([a, a])).toHaveLength(2);
});

import { context } from "../src/npc/memory.ts";
test("自由交谈在人物履历未写姓名时仍获得本人姓名", () => {
  const { pick, file } = visit();
  pick("菜地", "交谈");
  const gameDb = openLedger(file, scene, "traveler", "resume");
  const db = new DatabaseSync(file, { readOnly: true });
  try {
    const state = structuredClone(gameDb.read());
    const actor = state.entities.find((e) => e.id === "nawei");
    if (actor?.kind !== "Actor") throw Error("missing farmer");
    actor.name = "测试菜农";
    const person = state.story!.cast!.find((p) => p.speaker === actor.id)!;
    person.persona = "几年前清过自家田边的沟。";
    const data = context(db, state, state.story!.listener, "大哥怎么称呼？");
    expect(data.prompt.profile).toContain("你叫测试菜农");
    expect(data.prompt.profile).toContain("几年前清过");
  } finally {
    db.close();
    gameDb.close();
  }
});

import { connectPlaces } from "../src/tianli/construction.ts";
import type { Batch } from "../src/tianli/batch.ts";
test("连续十批向外铺路，逐段往返、就地查看、跨场景隔离、重开重放", () => {
  const { file, pick, read } = visit();
  const source = new DatabaseSync(file);
  let from = "west-road";
  try {
    for (let i = 1; i <= 10; i++) {
      const id = "roadstop-" + i,
        branch = "side-" + i;
      const world = {
        places: [
          {
            id,
            name: "第" + i + "坡",
            description: "山坡" + i,
            from,
            seconds: 3,
          },
          {
            id: branch,
            name: "第" + i + "亭",
            description: "路亭" + i,
            from: id,
            seconds: 2,
          },
        ],
        roads: [{ from, to: id, seconds: 3 }],
        features: [{ at: branch, name: "路标", detail: "距西口" + i + "里" }],
        people: [],
        updates: [],
        jobs: [],
      };
      connectPlaces(world);
      expect(world.roads).toHaveLength(2);
      const frontier = "travel-" + i;
      source.exec("BEGIN IMMEDIATE");
      publish(
        source,
        { batch: frontier, frontiers: [{ id: frontier }] } as Batch,
        [
          {
            frontier,
            world,
            steps: [
              {
                speaker: "fulan",
                key: "a",
                question: "路况" + i,
                answer: "可通行",
                after: [],
                afterIntro: "",
              },
            ],
          },
        ],
        [frontier],
      );
      source.exec("COMMIT");
      pick("第" + i + "坡", "第" + i + "亭", "查看路标");
      expect(read().view!.history.at(-1)?.lines).toContain("距西口" + i + "里");
      pick("第" + i + "坡");
      expect(read().menu?.options).not.toContain("查看路标");
      from = id;
    }
    for (let i = 9; i > 0; i--) pick("第" + i + "坡");
    pick("镇西旧道");
  } finally {
    source.close();
  }
  const l = openLedger(file, scene, "traveler", "readonly");
  try {
    expect(l.replay()).toEqual(l.read());
  } finally {
    l.close();
  }
}, 20000);

import { vi } from "vitest";
test("探路去重，错误起点回滚，原位出现新出口并可再探路", () => {
  vi.stubEnv("LOCUS_GATE", "1");
  vi.stubEnv("LOCUS_CONSTRUCT", "1");
  try {
    const fixture = structuredClone(scene);
    fixture.cues.places.find((p) => p.location === "west-road")!.trail =
      "沿旧道向西探路";
    vi.stubEnv("LOCUS_EXPERIMENTAL_TRAILS", "0");
    const { pick, read, file } = visit(fixture);
    expect(read().menu!.options.join()).not.toContain("探路");
    vi.stubEnv("LOCUS_EXPERIMENTAL_TRAILS", "1");
    pick("向西探路", "向西探路");
    expect(read().view!.history.at(-1)?.lines.join()).toContain("前路尚未探明");
    const db = openLedger(file, fixture, "traveler", "resume");
    try {
      const b = db.tianliBatch()!;
      expect(b.frontiers).toHaveLength(1);
      const f = b.frontiers[0]!;
      expect(f.needsRoute).toBe(true);
      const road = { from: "wrong", to: "hill", seconds: 2 };
      const d = {
        batch: b.batch,
        digest: b.digest,
        triage: [],
        followups: [],
        proposals: [],
        consumeFrontiers: [f.id],
        expansions: [
          {
            frontier: f.id,
            world: {
              jobs: [],
              updates: [],
              people: [],
              places: [
                {
                  id: "hill",
                  name: "西丘",
                  description: "一道小坡",
                  trail: "沿坡探路",
                },
              ],
              roads: [road],
            },
            steps: [],
          },
        ],
      };
      const before = db.read();
      expect(() => db.tianliApply(d)).toThrow();
      expect(db.read()).toEqual(before);
      expect(read().view!.exploration).toEqual([
        { update: 0, text: expect.stringContaining("待探究") },
      ]);
      road.from = "west-road";
      expect(db.tianliApply(d)).toBe("applied");
      expect(db.replay()).toEqual(db.read());
    } finally {
      db.close();
    }
    expect(read().view!.exploration).toEqual([
      { update: 1, text: expect.stringContaining("有新进展") },
    ]);
    expect(read().view!.exploration[0]?.text).not.toContain("西丘");
    expect(read().menu!.options[1]).toBe("前往西丘");
    pick("前往西丘", "沿坡探路", "镇西旧道");
  } finally {
    vi.unstubAllEnvs();
  }
});
