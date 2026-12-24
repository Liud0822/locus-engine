import { describe, expect, test, afterEach } from "vitest";
import { createServer } from "node:http";
import { once } from "node:events";
import { readFileSync } from "node:fs";
import { channel } from "node:diagnostics_channel";
import {
  freshDeepSeekPlayer,
  deepseekPlayerFailure,
} from "../src/alpha/deepseek-player.ts";

const servers: ReturnType<typeof createServer>[] = [];
afterEach(async () => {
  while (servers.length) {
    const s = servers.pop()!;
    await new Promise<void>((r) => s.close(() => r()));
  }
});

const screen1 = {
  name: "阿禾",
  scene: "你站在镇西旧道。",
  bag: [],
  coins: 8,
  feedback: [],
  options: ["观察周围", "前往西口歇脚院"],
  freeInput: false,
};

const screen2 = {
  name: "阿禾",
  scene: "你站在西口歇脚院。",
  bag: [],
  coins: 8,
  feedback: ["你来到了西口歇脚院。"],
  options: ["与院主交谈", "观察周围"],
  freeInput: true,
};

describe("freshDeepSeekPlayer isolation, delta view, and usage metering", () => {
  test("turn 1 zero history + explore-v1, turn 2 delta + continuity, retry on bad format, stop ends session, run 2 isolated", async () => {
    const received: any[] = [];
    const replies = [
      JSON.stringify({ op: "pick", ordinal: 2, line: "" }),
      JSON.stringify({ op: "pick", ordinal: 99, line: "" }), // invalid -> triggers 1 retry
      JSON.stringify({ op: "say", ordinal: 1, line: "请问怎么称呼？" }),
      JSON.stringify({ op: "stop", ordinal: 1, line: "" }),
      JSON.stringify({ op: "pick", ordinal: 1, line: "" }),
    ];
    const srv = createServer(async (req, res) => {
      let body = "";
      for await (const c of req) body += c;
      const payload = JSON.parse(body);
      received.push(payload);
      const reply = replies.shift()!;
      res.setHeader("content-type", "application/json");
      res.end(
        JSON.stringify({
          choices: [{ finish_reason: "stop", message: { content: reply } }],
          usage: {
            prompt_tokens: 400 + received.length * 100,
            prompt_cache_hit_tokens: received.length > 1 ? 300 : 0,
            prompt_cache_miss_tokens: 180,
            completion_tokens: 24,
          },
        }),
      );
    });
    servers.push(srv);
    srv.listen(0, "127.0.0.1");
    await once(srv, "listening");
    const addr = srv.address();
    if (!addr || typeof addr === "string") throw Error();
    const endpoint = `http://127.0.0.1:${addr.port}/chat/completions`;

    const events: any[] = [];
    const onUsage = (ev: any) => events.push(ev);
    channel("locus.player.usage").subscribe(onUsage);
    try {
      const rules = readFileSync(
        new URL("../mac/explore-v1.txt", import.meta.url),
        "utf8",
      ).trim();

      // Run 1
      const p1 = await freshDeepSeekPlayer("sk-test-key", {
        model: "deepseek-v4-flash",
        view: "delta",
        endpoint,
      });
      const r1 = await p1.next(screen1);
      expect(r1.action).toEqual({ op: "pick", ordinal: 2 });
      expect(r1.tokens).toBe(204);
      expect(r1.cached).toBe(0);

      // Turn 2: first reply invalid ordinal -> mechanical retry succeeds
      const r2 = await p1.next(screen2);
      expect(r2.action).toEqual({ op: "say", line: "请问怎么称呼？" });
      expect(r2.retried).toBe(true);
      expect(r2.tokens).toBe(408);

      // Turn 3: same scene -> compact delta "变" + stop closes session
      const r3 = await p1.next(screen2);
      expect(r3.action).toBeNull();
      await expect(p1.next(screen2)).rejects.toThrow("玩家进程已停止");

      // Run 2: brand new empty history
      const p2 = await freshDeepSeekPlayer("sk-test-key", {
        model: "deepseek-v4-flash",
        view: "delta",
        endpoint,
      });
      const r4 = await p2.next(screen1);
      expect(r4.action).toEqual({ op: "pick", ordinal: 1 });
      p2.close();

      expect(received).toHaveLength(5);
      // Turn 1 has only [system, user]
      expect(received[0].messages).toHaveLength(2);
      expect(received[0].messages[0].content.startsWith(rules + "\n")).toBe(
        true,
      );
      // Turn 3 sends compact delta ("变...")
      expect(received[3].messages.at(-1).content.startsWith("变")).toBe(true);
      // Run 2 starts fresh with only [system, user]
      expect(received[4].messages).toHaveLength(2);
      // Usage events recorded uncached tokens + viewBytes
      expect(events[0].provider).toBe("deepseek");
      expect(events[0].tokens).toBe(204);
      expect(events[0].viewBytes).toBeGreaterThan(0);
    } finally {
      channel("locus.player.usage").unsubscribe(onUsage);
    }
  });

  test("error feedback sanitizes secrets and rejects empty API key", async () => {
    await expect(freshDeepSeekPlayer("")).rejects.toThrow("玩家登录失效");
    expect(deepseekPlayerFailure("HTTP 401 sk-secret-123")).toBe(
      "玩家登录失效",
    );
    expect(deepseekPlayerFailure("HTTP 401 sk-secret-123")).not.toContain(
      "sk-secret-123",
    );
    expect(deepseekPlayerFailure("429 quota exceeded")).toBe("玩家额度不足");
  });
});
