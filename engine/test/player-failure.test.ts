import { expect, test } from "vitest";
import { playerFailure } from "../src/alpha/gpt-player.ts";

test("玩家异常仅报告分类，区分额度、限流、连接和主动中断", () => {
  for (const [code, label] of [
    ["usageLimitExceeded", "玩家额度不足"],
    ["rateLimit", "玩家请求被限流"],
    ["streamDisconnected", "玩家连接中断"],
    ["other", "玩家回合未完成，原因未知"],
  ]) {
    expect(
      playerFailure({
        status: "failed",
        error: {
          codexErrorInfo: code,
          message: "private input",
        },
      }),
    ).toBe(label);
  }
  expect(playerFailure({ status: "interrupted" })).toBe("玩家回合被中断");
});

import { vi } from "vitest";
import * as luna from "../src/local/luna.ts";
import { freshPlayer } from "../src/alpha/gpt-player.ts";
test("player timeout is distinct from stop and survives a minute-long delay", async () => {
  vi.useFakeTimers();
  const listeners = new Map();
  const mock = vi.spyOn(luna, "connectLuna").mockReturnValue({
    ready: Promise.resolve(),
    cwd: "test",
    listeners,
    rpc: async () => ({
      model: "gpt-6-luna",
      thread: { id: "player", turns: [] },
    }),
    close: () => listeners.get("player")?.("closed"),
  } as unknown as ReturnType<typeof luna.connectLuna>);
  try {
    const bot = await freshPlayer("test");
    const turn = bot.next({
      name: "客",
      scene: "路",
      bag: [],
      coins: 0,
      feedback: [],
      options: ["观察周围"],
      freeInput: false,
    });
    const done = expect(turn).rejects.toThrow("玩家回合等待超时");
    await vi.advanceTimersByTimeAsync(60001);
    expect(listeners.has("player")).toBe(true);
    await vi.advanceTimersByTimeAsync(120000);
    await done;
    expect(listeners.size).toBe(0);
  } finally {
    mock.mockRestore();
    vi.useRealTimers();
  }
});
test("confirmed interruption retries only the unsubmitted choice in the same thread", async () => {
  vi.useFakeTimers();
  const listeners = new Map(),
    calls: string[] = [];
  const mock = vi.spyOn(luna, "connectLuna").mockReturnValue({
    ready: Promise.resolve(),
    cwd: "test",
    listeners,
    rpc: async (method: string, args: any) => {
      calls.push(method);
      if (method === "thread/start")
        return { model: "gpt-6-luna", thread: { id: "player", turns: [] } };
      expect(args.threadId).toBe("player");
      const emit = listeners.get("player");
      if (method === "turn/interrupt") {
        expect(args.turnId).toBe("first");
        emit("turn/completed", { turn: { status: "interrupted" } });
      } else if (calls.length === 2)
        emit("turn/started", { turn: { id: "first" } });
      else {
        emit("item/completed", {
          item: { type: "agentMessage", text: '{"op":"pick","ordinal":1}' },
        });
        emit("turn/completed", { turn: { status: "completed" } });
      }
    },
    close: () => listeners.get("player")?.("closed"),
  } as unknown as ReturnType<typeof luna.connectLuna>);
  try {
    const bot = await freshPlayer("test");
    const turn = bot.next({
      name: "客",
      scene: "路",
      bag: [],
      coins: 0,
      feedback: [],
      options: ["观察"],
      freeInput: false,
    });
    await vi.advanceTimersByTimeAsync(180001);
    expect(await turn).toMatchObject({
      retried: true,
      action: { op: "pick", ordinal: 1 },
    });
    expect(calls).toEqual([
      "thread/start",
      "turn/start",
      "turn/interrupt",
      "turn/start",
    ]);
  } finally {
    mock.mockRestore();
    vi.useRealTimers();
  }
});
