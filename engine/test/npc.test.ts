import { test, expect, afterEach } from "vitest";
import { mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { openLedger, loadScene } from "../src/alpha/scene.ts";
import { command } from "../src/local/http.ts";
import { reply, deepseek } from "../src/npc/voice.ts";
import { vi } from "vitest";
const scene = loadScene("worlds", "v2");
const clean: (() => void)[] = [];
afterEach(() => {
  while (clean.length) clean.pop()!();
  vi.unstubAllGlobals();
});
function start(actor = "visitor") {
  const db = openLedger(":memory:", scene, actor);
  clean.push(() => db.close());
  return db;
}
test("ordinary turns do not inflate context or expose unrevealed knowledge", () => {
  const db = start();
  const ask = command("交谈 大叔 工作", 0);
  db.commit("visitor", ask);
  db.commit("visitor", ask);
  expect(db.reviewBatch().evidence).toHaveLength(1);
  const c = db.npcContext("visitor", "你好");
  expect(JSON.stringify(c.prompt)).not.toMatch(/短工|河埠|visitor|dock/);
  expect(c.recall("shared", "工作")).toContain("短工");
  expect(c.recall("knowledge", "河埠")).toBe("");
  expect(() => db.npcContext("traveler", "你好")).toThrow();
  expect(() => db.npcContext("visitor", "字".repeat(301))).toThrow();
  for (let i = 1; i <= 35; i++)
    db.commit("visitor", command("交谈 大叔 工作", i));
  expect(db.npcContext("visitor", "你好").prompt).toEqual(c.prompt);
  expect(() => c.recall("shared", "工作")).toThrow();
  expect(db.reviewBatch().evidence).toHaveLength(32);
  expect(
    Array.from(db.npcContext("visitor", "你好").recall("shared", "工作"))
      .length,
  ).toBeLessThanOrEqual(300);
});
test("new evidence during review survives, stale and foreign reviews fail", () => {
  const db = start();
  db.commit("visitor", command("交谈 大叔 工作", 0));
  const { scope, base, through } = db.reviewBatch();
  const review = {
    scope,
    base,
    through,
    summary: "一个熟人。",
    entries: [
      {
        category: "shared" as const,
        topic: "工作",
        text: "他问过短工的事。",
        evidence: [1],
      },
    ],
  };
  db.commit("visitor", command("交谈 大叔 工作", 1));
  expect(() =>
    db.saveReview({ ...review, summary: "字".repeat(151) }),
  ).toThrow();
  expect(() =>
    db.saveReview({
      ...review,
      entries: [...review.entries, { ...review.entries[0]!, evidence: [2] }],
    }),
  ).toThrow();
  expect(db.reviewBatch().base).toBe(0);
  db.saveReview(review);
  expect(() => db.saveReview(review)).toThrow();
  expect(db.reviewBatch().evidence).toHaveLength(1);
  const m = db.npcContext("visitor", "你好");
  expect(m.prompt.summary).toBe("一个熟人。");
  expect(m.recall("shared", "工作")).toMatch(/河埠.*\n他问过短工/);
  expect(db.replay()).toEqual(db.read());
  const other = start("traveler");
  other.commit("traveler", command("交谈 大叔 工作", 0));
  expect(() => other.saveReview(review)).toThrow();
  expect(other.npcContext("traveler", "你好").prompt.summary).not.toBe(
    "一个熟人。",
  );
});
test("interrupted transactions produce no sale, compacted memory survives restart", () => {
  const dir = mkdtempSync(join(tmpdir(), "npc-"));
  const path = join(dir, "a.sqlite");
  let db = openLedger(path, scene, "visitor");
  try {
    db.commit("visitor", command("购买 布 1 5", 0));
    expect(db.reviewBatch().evidence).toEqual([]);
    db.commit("visitor", command("购买 布 1 5", 1));
    expect(db.npcContext("visitor", "你好").recall("shared", "布")).toContain(
      "5文",
    );
    const { scope, base, through } = db.reviewBatch();
    db.saveReview({ scope, base, through, summary: "熟客", entries: [] });
    db.close();
    db = openLedger(path, scene, "visitor", "resume");
    expect(db.npcContext("visitor", "你好").prompt.summary).toBe("熟客");
    expect(db.npcContext("visitor", "你好").recall("shared", "布")).toBe("");
    expect(db.history()).toHaveLength(2);
    db.commit("visitor", command("前往 街左集场", 2));
    expect(() => db.npcContext("visitor", "你好")).toThrow();
  } finally {
    db.close();
    rmSync(dir, { recursive: true, force: true });
  }
});
test("one call normally, two at most with a bounded lookup and no write access", async () => {
  const db = start();
  db.commit("visitor", command("交谈 大叔 工作", 0));
  const m = db.npcContext("visitor", "上回问的短工呢？");
  const direct = vi.fn(async () => ({ content: "不清楚。" }));
  expect(await reply(m, direct)).toBe("不清楚。");
  expect(direct).toHaveBeenCalledTimes(1);
  const call = {
    id: "c",
    type: "function",
    function: { name: "shared", arguments: '{"query":"工作"}' },
  };
  const chat = vi
    .fn()
    .mockResolvedValueOnce({ tool_calls: [call] })
    .mockResolvedValueOnce({ content: "不招短工。" });
  expect(await reply(m, chat)).toBe("不招短工。");
  expect(chat.mock.calls[1]![1]).toEqual([]);
  expect(chat.mock.calls[1]![0].at(-1).content).toContain("短工");
  await expect(
    reply(
      m,
      vi.fn().mockResolvedValue({
        tool_calls: [{ ...call, function: { name: "pay" } }],
      }),
    ),
  ).rejects.toThrow();
  await expect(
    reply(m, vi.fn().mockResolvedValue({ tool_calls: [call] })),
  ).rejects.toThrow();
  expect(db.read().revision).toBe(1);
});
test("adapter disables thinking and sends no private ledger fields", async () => {
  const fake = vi.fn().mockResolvedValue(
    Response.json({
      choices: [{ finish_reason: "stop", message: { content: "你好。" } }],
    }),
  );
  vi.stubGlobal("fetch", fake);
  await reply(start().npcContext("visitor", "你好"), deepseek("mock"));
  const payload = JSON.parse(fake.mock.calls[0]![1].body);
  expect(payload.thinking.type).toBe("disabled");
  expect(payload.tools).toHaveLength(6);
  expect(JSON.stringify(payload)).not.toMatch(
    /visitor|receipt|河埠|revision|coins/,
  );
});

test("usage reservations survive adapter restart and limit paid requests", async () => {
  const { metered, neutral } = await import("../src/npc/dialogue.ts");
  const root = mkdtempSync(join(tmpdir(), "npc-budget-"));
  clean.push(() => rmSync(root, { recursive: true, force: true }));
  const memory = start().npcContext("visitor", "忙吗？");
  const fake = vi.fn().mockResolvedValue(
    Response.json({
      choices: [{ finish_reason: "stop", message: { content: "还好。" } }],
      usage: { prompt_tokens: 1000, completion_tokens: 20 },
    }),
  );
  vi.stubGlobal("fetch", fake);
  expect(await metered(root, "mock", 0.02)(memory, "one")).toBe("还好。");
  expect(await metered(root, "mock", 2)(memory, "one")).toBe(neutral);
  expect(await metered(root, "mock", 0.02)(memory, "two")).toBe(neutral);
  expect(fake).toHaveBeenCalledTimes(1);
});
test("stone context and XML tool envelope never become dialogue", async () => {
  const db = openLedger(":memory:", loadScene("worlds", "zhedu-v1"), "visitor");
  try {
    for (const line of ["前往 西口歇脚院", "前往 石作棚"])
      db.commit("visitor", command(line, db.read().revision));
    const m = db.npcContext("visitor", "旁边那块呢？");
    expect(m.prompt.scene).toContain("仍然完整");
    expect(m.recall("nearby", "石料")).toContain("粉笔线");
    const content =
      '<tool_call>{"name":"affairs","arguments":{"query":"棚前断石旁相近石料"}}</tool_call>';
    const chat = vi
      .fn()
      .mockResolvedValueOnce({ content })
      .mockResolvedValueOnce({ content: "旁边那块没断。" });
    expect(await reply(m, chat)).toBe("旁边那块没断。");
    expect(chat).toHaveBeenCalledTimes(2);
    for (const c of [
      content,
      content + "别的字",
      "<tool_call>{",
      content.replace("affairs", "invalid"),
      '{"name":"affairs","arguments":{}}',
    ])
      await expect(reply(m, async () => ({ content: c }))).rejects.toThrow();
  } finally {
    db.close();
  }
});

test("recall timeout is recorded separately from retry budget refusal, without private errors", async () => {
  const { metered, neutral } = await import("../src/npc/dialogue.ts");
  const { DatabaseSync } = await import("node:sqlite");
  const root = mkdtempSync(join(tmpdir(), "npc-retry-"));
  clean.push(() => rmSync(root, { recursive: true, force: true }));
  const m = start().npcContext("visitor", "你记得什么？");
  const failed = vi.fn();
  let count = 0;
  const voice = metered(root, "fake", 0.02, () => async () => {
    if (count++ === 0)
      return {
        tool_calls: [
          {
            id: "r",
            type: "function",
            function: { name: "nearby", arguments: '{"query":"布"}' },
          },
        ],
      };
    throw new DOMException("private-error", "TimeoutError");
  });
  expect(await voice(m, "first", undefined, failed)).toBe(neutral);
  expect(count).toBe(2);
  expect(failed).toHaveBeenCalledTimes(1);
  expect(await voice(m, "first", undefined, failed)).toBe(neutral);
  expect(failed).toHaveBeenCalledTimes(1);
  const db = new DatabaseSync(join(root, "usage.sqlite"), { readOnly: true });
  try {
    expect(
      db
        .prepare("select identity,stage,result from npc_trace order by rowid")
        .all(),
    ).toEqual([
      { identity: "first", stage: "回忆后回答", result: "请求超时" },
      { identity: "first:retry", stage: "回答", result: "预算不足" },
      { identity: "first", stage: "回答", result: "重复请求" },
    ]);
    expect(db.prepare("select count(*) n from calls").get()?.n).toBe(1);
  } finally {
    db.close();
  }
});

test("recall failure codes distinguish multiple, malformed and unknown calls without exposing arguments", async () => {
  const m = start().npcContext("visitor", "试料呢？");
  const tool = {
    id: "t",
    type: "function" as const,
    function: { name: "private-name", arguments: "private-arg" },
  };
  for (const [calls, code] of [
    [[tool, tool], "一次请求多个回忆工具"],
    [[{ ...tool, type: "bad" }], "回忆调用结构错误"],
    [[tool], "未注册的回忆工具"],
  ] as const) {
    await expect(
      reply(m, async () => ({ tool_calls: [...calls] as (typeof tool)[] })),
    ).rejects.toMatchObject({ code, message: code });
  }
});

test("zhedu-v2 injects pre-generation TurnAffordance, blocks ungrounded trade claims, and triggers anti-stall directive", async () => {
  const db = openLedger(":memory:", loadScene("worlds", "zhedu-v2"), "traveler");
  clean.push(() => db.close());
  // Go to tea stall (xupo has no BUY offer -> canSell is empty)
  db.commit("traveler", command("前往 路边棚", 0));
  db.commit("traveler", command("前往 西口茶摊", db.read().revision));
  const mTea = db.npcContext("traveler", "这菜饼多少钱一张？");
  const affTea = (mTea.prompt as any).affordances;
  expect(affTea.canSell).toEqual([]);
  // If model still claims pancake sale, fallback cleanly refuses instead of luring into hand-to-hand loop
  const blockedTea = await reply(mTea, async () => ({
    content: "三文钱到我手上了，菜饼夹好你拿着。",
  }));
  expect(blockedTea).toContain("没法直接结这项买卖");

  // Trigger anti-stall when NPC repeats near-identical hollow replies
  const talkMenu = db.menu("traveler");
  const talkIdx = talkMenu.options.findIndex((o) => o.includes("交谈")) + 1;
  db.interact("traveler", {
    op: "pick",
    ordinal: talkIdx,
    revision: db.read().revision,
    generation: talkMenu.generation,
    requestId: "p-talk",
  });
  db.interact(
    "traveler",
    {
      op: "say",
      line: "请您念一念纸条上的日期和件数，我对着木牌比一比。",
      revision: db.read().revision,
      generation: db.menu("traveler").generation,
      requestId: "f1",
    },
    "纸条上的日子和件数我这就照着念，您拿木牌对着那两道痕比一比。",
  );
  db.interact(
    "traveler",
    {
      op: "say",
      line: "您还没报具体数字呢，慢慢念日子和件数吧。",
      revision: db.read().revision,
      generation: db.menu("traveler").generation,
      requestId: "f2",
    },
    "纸条上的日子和件数我这就照着念，您听清楚了再拿木牌比那两道痕。",
  );
  const mStall = db.npcContext(
    "traveler",
    "纸条上头一行到底写的哪天、出了几件？",
  );
  expect(mStall.directive).toContain("原地打转");
  let capturedSystem = "";
  await reply(mStall, async (messages) => {
    capturedSystem = String((messages[0] as { content: string }).content);
    return { content: "纸条被水洇了，我手头真没有具体数字，去账棚找严河核簿吧。" };
  });
  expect(capturedSystem).toContain("原地打转");
  expect(capturedSystem).toContain("affordances");

  // Fresh ledger to table (fulan sells 木楔 for 4文)
  const db2 = openLedger(":memory:", loadScene("worlds", "zhedu-v2"), "traveler");
  clean.push(() => db2.close());
  db2.commit("traveler", command("前往 西口歇脚院", db2.read().revision));
  db2.commit("traveler", command("前往 石作棚", db2.read().revision));
  db2.commit("traveler", command("前往 棚外料桌", db2.read().revision));
  const mTable = db2.npcContext("traveler", "木楔怎么卖？");
  expect((mTable.prompt as any).affordances.canSell).toContain("木楔包(4文)");
  const blockedTable = await reply(mTable, async () => ({
    content: "四文钱我收下了，木楔你拿走吧。",
  }));
  expect(blockedTable).toContain("商量选项");
});

test("relevance accepts FAREWELL for polite goodbye without 422", async () => {
  const { metered } = await import("../src/npc/dialogue.ts");
  const root = mkdtempSync(join(tmpdir(), "npc-farewell-"));
  clean.push(() => rmSync(root, { recursive: true, force: true }));
  const m = start().npcContext("visitor", "清楚了，不耽误你干活了，先走一步。");
  const voice = metered(root, "fake", 2, () => async () => ({
    content: "FAREWELL",
  }));
  expect(await voice(m, "fw:scope", "say")).toBe("FAREWELL");
});
