import { describe, expect, test, afterEach } from "vitest";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { freshAgyPlayer, agyPlayerFailure } from "../src/alpha/agy-player.ts";

const dirs: string[] = [];
afterEach(() => {
  while (dirs.length) rmSync(dirs.pop()!, { recursive: true, force: true });
});

function makeStub(body: string) {
  const dir = mkdtempSync(join(tmpdir(), "locus-agy-player-test-"));
  dirs.push(dir);
  const cli = join(dir, "fake-agy");
  writeFileSync(cli, `#!${process.execPath}\n${body}\n`, { mode: 0o700 });
  return { dir, cli };
}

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

describe("freshAgyPlayer isolation and continuity", () => {
  test("turn 1 starts with zero history + explore-v1, turn 2 retains session, run 2 is clean, stop ends session", async () => {
    const logDir = mkdtempSync(join(tmpdir(), "locus-agy-log-"));
    dirs.push(logDir);
    const logFile = join(logDir, "calls.jsonl");
    const { cli } = makeStub(`
const fs = require("node:fs");
const rl = require("node:readline");
if (process.argv[2] === "login") process.exit(0);
const sessionId = Math.random().toString(36).slice(2);
const history = [];
const iface = rl.createInterface({ input: process.stdin });
iface.on("line", (line) => {
  if (!line.trim()) return;
  const msg = JSON.parse(line);
  const content = msg.message.content;
  const prior = history.length;
  history.push(content);
  fs.appendFileSync(${JSON.stringify(logFile)}, JSON.stringify({ sessionId, cwd: process.cwd(), prior, content }) + "\\n");
  let out;
  if (prior === 0) out = { op: "pick", ordinal: 2, line: "" };
  else if (prior === 1) out = { op: "say", ordinal: 1, line: "请问怎么称呼？" };
  else out = { op: "stop", ordinal: 1, line: "" };
  console.log(JSON.stringify({ event: "delta", text: "ignored" }));
  console.log(JSON.stringify({
    event: "result",
    result: {
      status: "SUCCESS",
      structured_output: out,
      usage: { total_tokens: 100 + prior, cache_read_tokens: prior * 50 }
    }
  }));
});
`);

    const rules = readFileSync(
      new URL("../mac/explore-v1.txt", import.meta.url),
      "utf8",
    ).trim();

    // Run 1
    const p1 = await freshAgyPlayer(cli, { model: "gemini-4-carbon-low" });
    const r1 = await p1.next(screen1);
    expect(r1.action).toEqual({ op: "pick", ordinal: 2 });
    expect(r1.tokens).toBe(100);
    expect(r1.cached).toBe(0);

    const r2 = await p1.next(screen2);
    expect(r2.action).toEqual({ op: "say", line: "请问怎么称呼？" });
    expect(r2.tokens).toBe(1);
    expect(r2.cached).toBe(50);

    const r3 = await p1.next(screen2);
    expect(r3.action).toBeNull();
    // After stop, no further calls allowed
    await expect(p1.next(screen2)).rejects.toThrow("玩家进程已停止");

    // Run 2 must be completely isolated with zero prior history
    const p2 = await freshAgyPlayer(cli, { model: "gemini-4-carbon-low" });
    const r4 = await p2.next(screen1);
    expect(r4.action).toEqual({ op: "pick", ordinal: 2 });
    p2.close();

    const entries = readFileSync(logFile, "utf8")
      .trim()
      .split("\n")
      .map((x) => JSON.parse(x));
    expect(entries).toHaveLength(4);
    // Run 1 turns share session & cwd; turn 1 has prior=0 and verbatim rules
    expect(entries[0].prior).toBe(0);
    expect(entries[0].content.startsWith(rules + "\n")).toBe(true);
    expect(entries[1].sessionId).toBe(entries[0].sessionId);
    expect(entries[1].prior).toBe(1);
    expect(entries[1].content).toBe("全" + JSON.stringify(screen2));
    expect(entries[2].content).toBe(
      "变" +
        JSON.stringify({
          feedback: screen2.feedback,
          options: screen2.options,
          freeInput: true,
        }),
    );
    expect(entries[2].sessionId).toBe(entries[0].sessionId);
    expect(entries[2].prior).toBe(2);
    // Run 2 is a brand new session & cwd with prior=0
    expect(entries[3].sessionId).not.toBe(entries[0].sessionId);
    expect(entries[3].cwd).not.toBe(entries[0].cwd);
    expect(entries[3].prior).toBe(0);
  });

  test("error feedback is sanitized and never leaks secrets or prompts", async () => {
    const { cli } = makeStub(`
if (process.argv[2] === "login") {
  process.stderr.write("401 unauthorized SECRET_TOKEN_XYZ");
  process.exit(1);
}
`);
    const err = await freshAgyPlayer(cli).catch((e) => e);
    expect(err.message).toBe("玩家登录失效");
    expect(err.message).not.toContain("SECRET_TOKEN_XYZ");

    expect(agyPlayerFailure("429 quota SECRET_KEY")).toBe("玩家额度不足");
    expect(agyPlayerFailure("429 quota SECRET_KEY")).not.toContain(
      "SECRET_KEY",
    );
  });

  test("blind.mjs --antigravity rejects missing LOCUS_AGY_BIN and never falls back to Codex", async () => {
    const err = await promisify(execFile)(
      process.execPath,
      ["mac/blind.mjs", "--live", "--antigravity"],
      {
        cwd: join(process.cwd()),
        env: { PATH: process.env.PATH ?? "" },
      },
    ).catch((e) => e);
    expect(err.code).toBe(1);
    expect(String(err.stderr)).toContain("LOCUS_AGY_BIN");
    expect(String(err.stderr)).not.toContain("LOCUS_CODEX_BIN");
  });
});

import { playerView } from "../src/alpha/player-view.ts";
test("delta views clear notes, always replace choices and refresh after twelve turns", () => {
  const render = playerView("delta");
  const first = { ...screen1, exploration: ["旧闻"], notebook: ["旧事"] };
  expect(render(first).text.endsWith("全" + JSON.stringify(first))).toBe(true);
  const next = {
    ...screen1,
    coins: 0,
    bag: ["木片"],
    freeInput: true,
    options: ["乙", "甲"],
    feedback: ["回音"],
  };
  const diff = render(next);
  expect(JSON.parse(diff.text.slice(1))).toEqual({
    ...next,
    scene: undefined,
    name: undefined,
    exploration: [],
    notebook: [],
  });
  for (let i = 0; i < 10; i++) expect(render(next).snapshot).toBe(false);
  expect(render(next).text).toBe("全" + JSON.stringify(next));
  expect(render(screen2).snapshot).toBe(true);
  expect(playerView("delta")(next).snapshot).toBe(true);
  expect(playerView("full")(next).text).toBe(JSON.stringify(next));
});
