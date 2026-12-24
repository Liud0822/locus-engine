import { expect, test, afterEach, vi } from "vitest";
import { channel } from "node:diagnostics_channel";
import { structuredDeepSeek } from "../src/tianli/deepseek.ts";
import { freshDeepSeekPlayer } from "../src/alpha/deepseek-player.ts";
import { ConstructionFault } from "../src/tianli/repair.ts";
afterEach(() => {
  vi.unstubAllGlobals();
});
const response = (content: string) =>
  Response.json({
    choices: [{ finish_reason: "stop", message: { content } }],
    usage: {
      prompt_tokens: 150,
      prompt_cache_hit_tokens: 100,
      completion_tokens: 10,
      total_tokens: 160,
    },
  });
test("validates DeepSeek JSON locally, meters rejected responses, sanitizes errors", async () => {
  const fetcher = vi
    .fn()
    .mockResolvedValueOnce(response('{"ids":[2]}'))
    .mockResolvedValueOnce(response('{"ids":"two"}'))
    .mockResolvedValueOnce(
      new Response("private credentials", { status: 429 }),
    );
  vi.stubGlobal("fetch", fetcher);
  const log: any[] = [];
  const record = (e: unknown) => {
    log.push(e);
  };
  const c = channel("locus.deepseek.usage");
  c.subscribe(record);
  try {
    const send = structuredDeepSeek("secret-value", "studio");
    const ask = () =>
      send(
        "page",
        {
          type: "object",
          properties: { ids: { type: "array", items: { type: "integer" } } },
          required: ["ids"],
        },
        new AbortController().signal,
      );
    expect((await ask()).result).toEqual({ ids: [2] });
    await expect(ask()).rejects.toBeInstanceOf(ConstructionFault);
    await expect(ask()).rejects.toThrow("模型额度不足或请求限流");
    expect(log.map((e) => e.tokens)).toEqual([60, 60, null]);
    expect(JSON.stringify(log)).not.toMatch(/secret-value|private credentials/);
  } finally {
    c.unsubscribe(record);
  }
});
test("compaction preserves actual inventory, player goal and only bounded recent turns", async () => {
  const calls: any[] = [];
  vi.stubGlobal(
    "fetch",
    vi.fn(async (_, opts) => {
      calls.push(JSON.parse(opts.body).messages);
      return response(
        calls.length === 1
          ? "   "
          : JSON.stringify({
              op: "pick",
              ordinal: 1,
              line: "",
              goal: "我想散步",
            }),
      );
    }),
  );
  const bot = await freshDeepSeekPlayer("fake");
  for (let i = 0; i < 25; i++) {
    const r = await bot.next({
      name: "行人",
      scene: "小巷",
      coins: i ? 3 : 8,
      bag: i ? ["草帽"] : [],
      feedback: ["记事" + i],
      options: ["看看"],
      freeInput: false,
    });
    if (!i) {
      expect(r.tokens).toBe(120);
      expect(r.cached).toBe(200);
    }
  }
  bot.close();
  for (const n of [13, 25]) {
    expect(calls[n]).toHaveLength(2);
    const text = calls[n][1].content;
    expect(text).toContain("我想散步");
    expect(text).toContain("草帽");
    expect(text).toContain("记事" + (n - 1));
    expect(text).not.toContain("记事0");
    expect(text).toContain('"changed":false');
  }
  expect(calls[2][1].content).toContain("全");
  expect(calls[2].at(-1).content).toContain('"changed":true');
});

import { DatabaseSync } from "node:sqlite";
import { walkablePlaces } from "../src/tianli/gate.ts";
test("gate sees only visible, traversable exits from the speaker", () => {
  const db = new DatabaseSync(":memory:");
  try {
    db.exec("CREATE TABLE snapshot(singleton INTEGER,current TEXT)");
    const entities = [
      { kind: "Actor", id: "a", location: "here" },
      ...["open", "beyond", "hidden", "blocked", "far"].flatMap((to) => [
        { kind: "Location", id: to, name: to },
        {
          kind: "Route",
          from: to === "far" ? "remote" : to === "beyond" ? "open" : "here",
          to,
          seconds: 12,
          cost: 0,
          condition: to === "blocked" ? "closed" : "clear",
          discovery: to === "hidden" ? "secret" : "visible",
        },
      ]),
    ];
    db.prepare("INSERT INTO snapshot VALUES(1,?)").run(
      JSON.stringify({ entities }),
    );
    expect(walkablePlaces(db, "a")).toEqual(["open", "beyond"]);
    expect(walkablePlaces(db, "missing")).toEqual([]);
  } finally {
    db.close();
  }
});
test("invalid off-panel actions never execute and the player decides again from the whole menu", async () => {
  const body: any[] = [];
  vi.stubGlobal(
    "fetch",
    vi.fn(async (_, opts) => {
      body.push(JSON.parse(opts.body).messages.at(-1).content);
      return response(
        body.length < 3
          ? '{"op":"act","line":"试试看"}'
          : '{"op":"pick","ordinal":2}',
      );
    }),
  );
  const bot = await freshDeepSeekPlayer("fake");
  const r = await bot.next({
    name: "行人",
    scene: "巷",
    coins: 0,
    bag: [],
    feedback: [],
    options: ["看看", "走走"],
    freeInput: false,
  });
  bot.close();
  expect(r.action).toEqual({ op: "pick", ordinal: 2 });
  expect(r.tokens).toBe(180);
  expect(body[1]).toContain('["看看","走走"]');
});
