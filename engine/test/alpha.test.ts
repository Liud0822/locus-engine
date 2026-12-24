import { command } from "../src/local/http.ts";
import { test, expect, afterEach } from "vitest";
import { once } from "node:events";
import { spawn } from "node:child_process";
import { createServer } from "node:http";
import { randomUUID } from "node:crypto";
import {
  mkdtempSync,
  readFileSync,
  writeFileSync,
  rmSync,
  cpSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { game, service, type Settings } from "../src/alpha/service.ts";
import { loadScene, openLedger } from "../src/alpha/scene.ts";
const cleanup: (() => void)[] = [];
afterEach(() => {
  while (cleanup.length) cleanup.pop()!();
});
const temp = () => {
  const root = mkdtempSync(join(tmpdir(), "alpha-"));
  cleanup.push(() => rmSync(root, { recursive: true, force: true }));
  return root;
};
function setup(): Settings {
  const root = temp(),
    worlds = join(root, "worlds");
  cpSync(resolve("worlds"), worlds, { recursive: true });
  return {
    root,
    worlds,
    commit: "test-build",
    tokens: { cli: randomUUID(), web: randomUUID(), observer: randomUUID() },
  };
}
const start = { op: "new", version: "v1", profile: "阿青" };
const action = (run: string, revision: number, line: string) => ({
  run,
  op: "act",
  requestId: randomUUID(),
  revision,
  line,
});
const open = (run: string) => ({ op: "read", run });
function play(s: Settings) {
  const dispatch = game(s);
  return (input: unknown) => {
    const data = dispatch("web", input);
    if (!data.view) throw Error();
    return data;
  };
}
test("definition edits affect only new runs, memories and offers remain scoped", () => {
  const s = setup(),
    web = play(s);
  const a = web(start);
  expect(a.view.scene).toMatch(/大叔.*布捆/);
  expect(a.view.scene).toContain("街左集场");
  expect(JSON.stringify(a.view)).not.toMatch(
    /河埠|visitor|he"|conditionId|speaker|dock/,
  );
  const one = web(action(a.run, 0, "交谈 大叔 工作"));
  expect(one.view.history[0]?.lines.join()).toContain("短工");
  expect(web(action(a.run, 1, "购买 布 1 5")).outcome).toBe("INTERRUPTED");
  const deal = action(a.run, 2, "购买 布 1 5");
  const sold = web(deal);
  expect(sold.view.coins).toBe(7);
  expect(sold.view.bag).toContainEqual({
    name: "布",
    quantity: 1,
    borrowed: false,
  });
  web({ op: "note", run: a.run, note: "私密甲" });
  const def = loadScene(s.worlds, "v2");
  def.story.facts[3]!.line = "补录的见闻";
  writeFileSync(join(s.worlds, "v2.json"), JSON.stringify(def));
  const resume = play(s);
  const b = resume({ op: "new", version: "v2", profile: "阿禾" });
  expect(b.view.coins).toBe(18);
  expect(b.note).toBe("");
  expect(b.view.history).toHaveLength(0);
  expect(JSON.stringify(b)).not.toContain("补录");
  expect(
    resume(action(b.run, 0, "交谈 大叔 工作")).view.history[0]!.lines.join(),
  ).toContain("短工");
  expect(
    resume(action(b.run, 1, "交谈 大叔 工作")).view.history[1]!.lines.join(),
  ).toBe("补录的见闻");
  expect(resume(action(b.run, 2, "购买 布 1 5")).outcome).toBe("INTERRUPTED");
  expect(resume(action(b.run, 3, "购买 布 1 5")).view.coins).toBe(13);
  expect(resume(action(b.run, 4, "打工 3")).view.coins).toBe(37);
  expect(resume(action(b.run, 5, "打工 3")).outcome).toBe("FAILED");
  rmSync(s.worlds, { recursive: true });
  const old = play(s)(open(a.run));
  expect(old.view).toEqual(sold.view);
  expect(old.note).toBe("私密甲");
  expect(play(s)(deal).view).toEqual(old.view);
  expect(
    resume(action(a.run, 3, "交谈 大叔 工作"))
      .view.history.at(-1)
      ?.lines.join(),
  ).toContain("没有再说");
  const db = openLedger(
    join(s.root, "runs", b.run, "game.sqlite"),
    def,
    "traveler",
    "readonly",
  );
  try {
    expect(db.replay().story?.said).toEqual(["labor", "dock"]);
  } finally {
    db.close();
  }
});
test("conflicts, unsupported natural language, identity injection and private access fail closed", () => {
  const s = setup(),
    dispatch = game(s),
    a = play(s)(start);
  for (const req of [
    open(a.run),
    { op: "note", run: a.run, note: "x" },
    action(a.run, 0, "观察"),
  ])
    expect(() => dispatch("cli", req)).toThrow();
  expect(() => dispatch("observer", start)).toThrow();
  expect(() => dispatch("observer", action(a.run, 0, "观察"))).toThrow();
  const req = action(a.run, 0, "观察");
  expect(() => dispatch("web", { ...req, actor: "he" })).toThrow();
  expect(() => dispatch("web", { ...req, requestId:"unresolved",line: "到远处探听消息" })).toThrow(
    /未执行/,
  );
  expect(() => dispatch("web", { ...req, op: "inspect" })).toThrow();
  expect(()=>dispatch("web",{...req,requestId:"unresolved"})).toThrow(/冲突/)
  dispatch("web", req);
  expect(() => dispatch("web", { ...req, line: "等待 5" })).toThrow(/冲突/);
  expect(() => dispatch("web", action(a.run, 0, "等待 2"))).toThrow(/冲突/);
  expect(play(s)(open(a.run)).revision).toBe(1);
  dispatch("web", { op: "note", run: a.run, note: "only me" });
  const observed = dispatch("observer", open(a.run));
  expect(observed).toHaveProperty("actors");
  expect(observed).toHaveProperty("progress");
  expect(dispatch("web", open(a.run))).not.toHaveProperty("progress");
  expect(JSON.stringify(observed)).not.toContain("only me");
  expect(dispatch("web", open(a.run))).not.toHaveProperty("actors");
});
test("backup, incompatible build and missing state never reset a run", () => {
  const s = setup(),
    web = play(s),
    a = web(start);
  web(action(a.run, 0, "交谈 大叔 附近"));
  const before = web(open(a.run));
  const backup = temp();
  cpSync(join(s.root, "runs"), join(backup, "runs"), { recursive: true });
  const incompatible = play({ ...s, commit: "other" });
  expect(() => incompatible(open(a.run))).toThrow(/不兼容/);
  expect(incompatible(start).run).not.toBe(a.run);
  expect(web(open(a.run))).toEqual(before);
  rmSync(join(s.root, "runs", a.run, "game.sqlite"));
  expect(() => web(open(a.run))).toThrow(/备份/);
  expect(play({ ...s, root: backup })(open(a.run))).toEqual(before);
});
test("perception follows ownership, depletion and location", () => {
  const s = setup();
  const def = loadScene(s.worlds, "v1");
  def.profiles[0]!.coins = 20;
  Object.assign(def.economy.accounts[0]!, { capacityGrams: 400 });
  writeFileSync(join(s.worlds, "v1.json"), JSON.stringify(def));
  const web = play(s),
    { run } = web(start);
  web(action(run, 0, "等待 4"));
  expect(web(action(run, 1, "购买 布 3 15")).view.scene).not.toContain("布捆");
  expect(web(action(run, 2, "前往 街左集场")).view.scene).not.toContain("大叔");
  expect(web(action(run, 3, "交谈 大叔 工作")).outcome).toBe("FAILED");
  expect(web(action(run, 4, "前往 收布院")).view.scene).not.toContain("布捆");
});
async function listen(server: ReturnType<typeof createServer>) {
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  cleanup.push(() => {
    server.close();
    server.closeAllConnections();
  });
  const addr = server.address();
  if (!addr || typeof addr === "string") throw Error();
  return "http://127.0.0.1:" + addr.port;
}
function cli(root: string, ...args: string[]) {
  const child = spawn(process.execPath, ["src/alpha/client.ts", ...args], {
    env: { ...process.env, LOCUS_HOME: root },
  });
  let output = "";
  child.stdout.on("data", (data) => (output += data));
  child.stderr.on("data", (data) => (output += data));
  return once(child, "close").then(([code]) => ({ code, output }));
}
test("real CLI survives post-commit connection loss and process exit", async () => {
  const s = setup(),
    url = await listen(service(s));
  let drop = false;
  const attempts: string[] = [];
  const proxy = await listen(
    createServer(async (req, res) => {
      let body = "";
      for await (const chunk of req) body += chunk;
      const r = await fetch(url + "/alpha/1", {
        method: "POST",
        headers: {
          authorization: req.headers.authorization!,
          "content-type": "application/json",
        },
        body,
      });
      const result = await r.text();
      if (JSON.parse(body).op === "act") attempts.push(body);
      if (drop && JSON.parse(body).op === "act") {
        drop = false;
        res.destroy();
        return;
      }
      res.writeHead(r.status).end(result);
    }),
  );
  writeFileSync(
    join(s.root, "connection.json"),
    JSON.stringify({ url: proxy, token: s.tokens.cli }),
  );
  expect((await cli(s.root, "new")).code).toBe(0);
  expect((await cli(s.root, "等待", "4")).code).toBe(0);
  drop = true;
  expect((await cli(s.root, "购买", "布", "1", "5")).code).toBe(1);
  const { run, pending } = JSON.parse(
    readFileSync(join(s.root, "client.json"), "utf8"),
  );
  expect(pending.line).toBe("购买 布 1 5");
  expect((await cli(s.root, "retry")).output).toContain("付了钱");
  expect(attempts[1]).toEqual(attempts[2]);
  const data = game(s)("cli", open(run));
  expect(data.revision).toBe(2);
  expect(data.view?.coins).toBe(13);
  expect(data.view?.bag.filter((i) => i.name === "布")).toEqual([
    { name: "布", quantity: 1, borrowed: false },
  ]);
  const post = (token: string, body: unknown) =>
    fetch(url + "/alpha/1", {
      method: "POST",
      headers: {
        authorization: "Bearer " + token,
        "content-type": "application/json",
      },
      body: JSON.stringify(body),
    });
  expect((await post(s.tokens.web, open(run))).status).toBe(403);
  expect((await post(s.tokens.cli, { op: "inspect", run })).status).toBe(400);
  expect((await post(s.tokens.observer, action(run, 2, "观察"))).status).toBe(
    403,
  );
  expect((await post("invalid", open(run))).status).toBe(403);
}, 15000);
test("name only resolves after introduction, observer cannot mutate SQL or notes", () => {
  const s = setup(),
    web = play(s),
    { run } = web(start);
  expect(web(action(run, 0, "交谈 何叔 工作")).outcome).toBe("FAILED");
  expect(
    web(action(run, 1, "交谈 大叔 附近"))
      .view.history.at(-1)
      ?.lines.join(),
  ).toContain("何叔");
  expect(web(action(run, 2, "交谈 何叔 工作")).outcome).toBe("SUCCESS");
  expect(() =>
    game(s)("observer", { op: "note", run, note: "invalid" }),
  ).toThrow();
  const db = openLedger(
    join(s.root, "runs", run, "game.sqlite"),
    loadScene(s.worlds, "v1"),
    "visitor",
    "readonly",
  );
  try {
    expect(() => db.commit("visitor", command("观察", 3))).toThrow();
    expect(db.read().revision).toBe(3);
  } finally {
    db.close();
  }
});

test("HTTP speech verifies authorization and stale panel before model use; retries return the original", async () => {
  const s = setup();
  let calls = 0;
  s.voice = async (ctx) => {
    calls++;
    expect(ctx.prompt.speech).toBe("最近怎么样？");
    return "挺好的。";
  };
  const url = await listen(service(s));
  const web = play(s);
  const a = web(start);
  const b = web({
    op: "pick",
    ordinal: 1,
    generation: a.menu.generation,
    requestId: randomUUID(),
    revision: 0,
    run: a.run,
  });
  const say = {
    op: "say",
    line: "最近怎么样？",
    requestId: randomUUID(),
    run: a.run,
    revision: 0,
    generation: b.menu.generation,
  };
  const post = (token: string, body: unknown) =>
    fetch(url + "/alpha/2", {
      method: "POST",
      headers: {
        authorization: "Bearer " + token,
        "content-type": "application/json",
      },
      body: JSON.stringify(body),
    });
  expect((await post(s.tokens.cli, say)).status).toBe(403);
  expect(
    (await post(s.tokens.web, { ...say, generation: a.menu.generation }))
      .status,
  ).toBe(409);
  expect(calls).toBe(0);
  for (let i = 0; i < 2; i++) {
    const response = await post(s.tokens.web, say);
    expect(response.status).toBe(200);
    expect((await response.json()).view.history[0].lines).toEqual(["挺好的。"]);
  }
  expect(calls).toBe(1);
});
