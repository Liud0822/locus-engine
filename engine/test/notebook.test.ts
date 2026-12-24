import { DatabaseSync } from "node:sqlite";
import { randomUUID } from "node:crypto";
import { expect, test } from "vitest";
import { player } from "../src/alpha/player.ts";
test("a publication between screens is announced once, even away from the speaker", async () => {
  const frame = (update: number) => ({
    run: "one",
    revision: 1,
    refresh: false,
    menu: { generation: "same", conversation: false, options: ["观察周围"] },
    view: {
      name: "客",
      scene: "异地",
      bag: [],
      coins: 0,
      history: [],
      exploration: [
        { update, text: update ? "有新进展 · 旧路" : "待探究 · 旧路" },
      ],
    },
  });
  const p = player(async () => frame(1), frame(0));
  expect(p.observe().exploration).toEqual(["待探究 · 旧路"]);
  const next = await p.submit({ op: "pick", ordinal: 1 });
  expect(next.feedback).toEqual(["手记更新：有新进展 · 旧路"]);
  expect(next.options).toEqual(["观察周围"]);
  expect(p.observe().feedback).toEqual([]);
  const concurrent = player(async (q) => {
    if (q.op !== "read")
      throw Object.assign(new Error("本次未执行"), { status: 422 });
    return { ...frame(1), lateDesk: { seq: 1, text: "已记下。" } };
  }, frame(0));
  expect(
    (await concurrent.submit({ op: "pick", ordinal: 1 })).feedback,
  ).toEqual([
    "本次未执行",
    "刚才的事有了回音。已记下。",
    "手记更新：有新进展 · 旧路",
  ]);
  expect(concurrent.observe().feedback).toEqual([]);
  const restored = player(async () => frame(1), frame(1)).observe();
  expect(restored.feedback).toEqual([]);
  expect(restored.exploration).toEqual(["有新进展 · 旧路"]);
});

import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { loadScene, openLedger } from "../src/alpha/scene.ts";
import { gate } from "../src/tianli/gate.ts";
import { vi } from "vitest";
test("a desk request survives reopening and publication without disclosing the new answer", async () => {
  const root = mkdtempSync(join(tmpdir(), "memory-")),
    file = join(root, "game.sqlite"),
    scene = loadScene("worlds", "zhedu-v2");
  vi.stubEnv("LOCUS_GATE", "1");
  let db = openLedger(file, scene, "traveler");
  try {
    const send = gate(
      async () => ({ kind: "action", decision: "wake", reason: "内部判断" }),
      () => {},
      async () => {},
    );
    await send(file, {
      request: "one",
      op: "act",
      line: "查看绳结",
      scene: "路边棚",
      target: "saien",
    });
    expect(db.exploration()).toEqual([
      { target: "saien", line: "查看绳结", published: null, touched: 0 },
    ]);
    const b = db.tianliBatch()!,
      frontier = b.frontiers[0]!.id;
    const decision = {
      batch: b.batch,
      digest: b.digest,
      triage: [],
      followups: [],
      proposals: [],
      consumeFrontiers: [frontier],
      expansions: [
        {
          frontier,
          world: {
            places: [],
            people: [
              {
                id: "boatman",
                name: "闻井",
                alias: "摆渡人",
                at: "road-shelter",
                intro: "有人靠着棚柱。",
                background: "为人摆渡。",
                related: "saien",
                relation: "常为他运料",
                greeting: "我叫闻井。",
              },
            ],
            roads: [],
            jobs: [],
            updates: [],
            features: [
              {
                at: "road-shelter",
                name: "旧绳头",
                detail: "绳头打了一个小结。",
              },
            ],
          },
          steps: [
            {
              key: "q",
              speaker: "saien",
              after: [],
              question: "旧绳头有什么用？",
              answer: "那是记路用的。",
              afterIntro: "",
            },
          ],
        },
      ],
    };
    expect(db.tianliApply(decision)).toBe("applied");
    expect(db.tianliApply(decision)).toBe("duplicate");
    db.close();
    db = openLedger(file, scene, "traveler", "resume");
    expect(db.exploration()).toEqual([
      { target: "saien", line: "查看绳结", published: 1, touched: 0 },
    ]);
    const params = () => ({
      revision: db.read().revision,
      requestId: randomUUID(),
      generation: db.menu("traveler", true).generation,
    });
    for (const label of ["路边棚", "交谈"]) {
      const ordinal =
        db.menu("traveler", true).options.findIndex((x) => x.includes(label)) +
        1;
      expect(ordinal).toBeGreaterThan(0);
      db.interact(
        "traveler",
        { op: "pick", ordinal, ...params() },
        undefined,
        true,
      );
    }
    const choose = (label: string) => {
      const ordinal =
        db.menu("traveler", true).options.findIndex((o) => o.includes(label)) +
        1;
      expect(ordinal).toBeGreaterThan(0);
      return db.interact(
        "traveler",
        { op: "pick", ordinal, ...params() },
        undefined,
        true,
      );
    };
    expect(db.cursor().speaker).toBe("saien");
    const firstMenu = params();
    choose("结束交谈");
    choose("摆渡人");
    db.close();
    db = openLedger(file, scene, "traveler", "resume");
    expect(db.cursor().speaker).toBe("boatman");
    expect(db.menu("traveler", true).options).not.toContain("旧绳头有什么用？");
    expect(() =>
      db.interact(
        "traveler",
        { op: "pick", ordinal: 1, ...firstMenu },
        undefined,
        true,
      ),
    ).toThrow("stale");
    expect(db.npcContext("traveler", "你好").prompt.profile).toContain("闻井");
    expect(choose("怎么称呼")).toBe("SUCCESS");
    expect(db.history().at(-1)?.result.perception[0]?.text).toContain("闻井");
    expect(
      db.interact(
        "traveler",
        { op: "say", line: "船桨修好了么", ...params() },
        "还没修呢。",
        true,
      ),
    ).toBe("SUCCESS");
    expect(JSON.stringify(db.npcContext("traveler", "你好").prompt)).toContain(
      "船桨",
    );
    choose("结束交谈");
    choose("交谈");
    expect(db.cursor().speaker).toBe("saien");
    expect(
      JSON.stringify(db.npcContext("traveler", "你好").prompt),
    ).not.toContain("船桨");
    const question = {
      op: "say" as const,
      line: "旧绳头有什么用？",
      ...params(),
    };
    expect(
      db.visibleQuestion("traveler", question, true)?.branch,
    ).toBeDefined();
    expect(db.interact("traveler", question, undefined, true)).toBe("SUCCESS");
    expect(db.exploration()[0]?.touched).toBe(1);
    expect(db.history().at(-1)?.result.perception[0]?.text).toContain(
      "那是记路用的",
    );
    expect(db.replay()).toEqual(db.read());
  } finally {
    db.close();
    vi.unstubAllEnvs();
    rmSync(root, { recursive: true, force: true });
  }
});

test("a legacy open conversation keeps its menu and speaker on writable resume", () => {
  const root = mkdtempSync(join(tmpdir(), "old-panel-")),
    file = join(root, "game.sqlite"),
    scene = loadScene("worlds", "zhedu-v2"),
    actor = "traveler";
  let db = openLedger(file, scene, actor);
  try {
    for (const label of ["路边棚", "交谈"]) {
      const { generation, options } = db.menu(actor, true);
      const ordinal = options.findIndex((o) => o.includes(label)) + 1;
      db.interact(
        actor,
        {
          op: "pick",
          ordinal,
          generation,
          revision: db.read().revision,
          requestId: randomUUID(),
        },
        undefined,
        true,
      );
    }
    const menu = db.menu(actor, true);
    db.close();
    const legacy = new DatabaseSync(file);
    try {
      legacy.exec("ALTER TABLE panel DROP COLUMN speaker");
    } finally {
      legacy.close();
    }
    db = openLedger(file, scene, actor, "readonly");
    expect(db.menu(actor, true)).toEqual(menu);
    db.close();
    db = openLedger(file, scene, actor, "resume");
    expect(db.cursor().speaker).toBe("saien");
    expect(db.menu(actor, true)).toEqual(menu);
    expect(db.replay()).toEqual(db.read());
  } finally {
    db.close();
    rmSync(root, { recursive: true, force: true });
  }
});
