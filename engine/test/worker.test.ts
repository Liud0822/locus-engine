import { expect, test, afterEach } from "vitest";
import { DatabaseSync } from "node:sqlite";
import { mkdtempSync, rmSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { loadScene, openLedger } from "../src/alpha/scene.ts";
import { adjudicate } from "../fixtures/tianli.ts";
import { claim, renew, runOnce, takeover, TTL } from "../src/tianli/worker.ts";
import { applyDecision, exportBatch } from "../src/tianli/batch.ts";
const cleanup: Array<() => void> = [];
afterEach(() => {
  while (cleanup.length) cleanup.pop()!();
});
function game() {
  const dir = mkdtempSync(join(tmpdir(), "locus-worker-")),
    path = join(dir, "game.sqlite");
  const ledger = openLedger(path, loadScene("worlds", "v3"), "visitor");
  const db = new DatabaseSync(path, { timeout: 5000 });
  cleanup.push(() => {
    db.close();
    ledger.close();
    rmSync(dir, { recursive: true, force: true });
  });
  const act = (line: string) =>
    ledger.interact("visitor", {
      op: "act",
      line,
      revision: ledger.read().revision,
      requestId: crypto.randomUUID(),
    });
  return { db, dir, path, ledger, act };
}
test("two independent processes launch one executor, pending work does not loop", async () => {
  const { db, dir, path, act } = game();
  const file = join(dir, "starts");
  const job = `
 import {DatabaseSync} from "node:sqlite";
 import {appendFileSync} from "node:fs";
 import {runOnce} from "./src/tianli/worker.ts";
 import {adjudicate} from "./fixtures/tianli.ts";
 const db=new DatabaseSync(process.argv[1],{timeout:5000})
 console.log(await runOnce(db,async batch=>{
 appendFileSync(process.argv[2],"start")
 await new Promise(r=>setTimeout(r,300))
 return adjudicate(batch)}))
 db.close()`;
  const start = () =>
    promisify(execFile)(process.execPath, [
      "--input-type=module",
      "-e",
      job,
      path,
      file,
    ]);
  expect(
    await runOnce(db, async () => {
      throw Error();
    }),
  ).toBe("idle");
  act("想找个人帮忙");
  const pair = await Promise.all([start(), start()]);
  expect(pair.map((x) => x.stdout.trim())).toContain("applied");
  expect(readFileSync(file, "utf8")).toBe("start");
  expect(
    await runOnce(db, async () => {
      throw Error();
    }),
  ).toBe("idle");
  act("观察");
  expect(await runOnce(db, async (b) => adjudicate(b))).toBe("applied");
}, 15000);
test("renewal, timeout fencing, duplicate and manual execution", () => {
  const { db, act } = game();
  act("观察");
  const a = claim(db, () => 100);
  if (typeof a === "string") throw Error();
  const decision = adjudicate(a.batch);
  expect(() => applyDecision(db, decision, 101)).toThrow("lost execution");
  renew(db, a, () => 200);
  expect(claim(db, () => TTL + 101)).toBe("busy");
  const b = claim(db, () => TTL + 201);
  if (typeof b === "string") throw Error();
  expect(b.attempt).not.toBe(a.attempt);
  expect(() => applyDecision(db, decision, TTL + 202, a.attempt)).toThrow(
    "lost execution",
  );
  expect(applyDecision(db, decision, TTL + 202, b.attempt)).toBe("applied");
  expect(applyDecision(db, decision, TTL + 203)).toBe("duplicate");
  act("观察");
  const manual = exportBatch(db)!;
  expect(claim(db)).toBe("manual");
  expect(applyDecision(db, adjudicate(manual))).toBe("applied");
});
test("timeout or wrong result pauses until explicit takeover, late results never apply", async () => {
  const { db, act, ledger } = game();
  act("观察");
  await expect(
    runOnce(db, async () => new Promise(() => {}), 10),
  ).rejects.toThrow("天理执行超时");
  const old = ledger.tianliBatch()!;
  expect(claim(db)).toBe("paused");
  takeover(db);
  expect(() => applyDecision(db, adjudicate(old))).toThrow();
  await expect(runOnce(db, async () => ({ batch: "wrong" }))).rejects.toThrow();
  expect(claim(db)).toBe("paused");
  takeover(db);
  expect(await runOnce(db, async (b) => adjudicate(b))).toBe("applied");
  expect(ledger.tianliStatus().applied).toBe(1);
});

import { writeFileSync } from "node:fs";
import { codexExecutor } from "../src/tianli/codex.ts";
import { antigravityExecutor } from "../src/tianli/antigravity.ts";

test("isolated fake CLI receives no inherited API keys, only a validated draft survives", async () => {
  const { dir, db, act, ledger } = game();
  act("观察");
  const cli = join(dir, "fake");
  writeFileSync(
    cli,
    `#!${process.execPath}
 const fs=require("node:fs")
 if(process.env.OPENAI_API_KEY||process.env.DEEPSEEK_API_KEY||process.env.LOCUS_HOME)process.exit(5)
 if(process.argv[2]==="login")console.log("Logged in using ChatGPT")
 else{
 if(!process.argv.includes('forced_login_method="chatgpt"')||!process.argv.includes("read-only"))process.exit(6)
 const schema=JSON.parse(fs.readFileSync("schema.json"))
 if(!schema.required.includes("memory"))process.exit(7)
 const b=JSON.parse(fs.readFileSync(0,"utf8").trim().split("\\n").at(-1))
 fs.writeFileSync("answer.json",JSON.stringify({batch:b.batch,digest:b.digest,triage:[{seq:b.items[0].seq,status:"dismissed",note:"ok"}],memory:null,followups:[],proposals:[],resolutions:[],consumeFrontiers:[]}))
 }
 `,
    { mode: 0o700 },
  );
  const draft = await runOnce(db, codexExecutor(cli), 5000, "preview");
  if (typeof draft === "string") throw Error();
  expect(ledger.tianliStatus().applied).toBe(0);
  expect(ledger.reviewInputs()).toHaveLength(1);
  expect(claim(db)).toBe("manual");
  expect(applyDecision(db, draft.candidate)).toBe("applied");
  expect(ledger.reviewInputs()).toHaveLength(0);
});
test("API login cannot run the executor and the pending work remains available", async () => {
  const { dir, db, act, ledger } = game();
  act("观察");
  const cli = join(dir, "fake");
  writeFileSync(cli, '#!/bin/sh\necho "Logged in using API key"\n', {
    mode: 0o700,
  });
  await expect(
    runOnce(db, codexExecutor(cli), 5000, "preview"),
  ).rejects.toThrow("ChatGPT");
  expect(claim(db)).toBe("paused");
  expect(ledger.reviewInputs()).toHaveLength(1);
});
test("manual approval of pending work stays idle until fresh evidence arrives", async () => {
  const { db, act } = game();
  act("替我打听远方的熟人");
  const d = await runOnce(db, async (b) => adjudicate(b), 5000, "preview");
  if (typeof d === "string") throw Error();
  applyDecision(db, d.candidate);
  expect(claim(db)).toBe("idle");
});
test("isolated fake Antigravity CLI receives no inherited API keys and parses structured_output", async () => {
  const { dir, db, act, ledger } = game();
  act("观察");
  const cli = join(dir, "fake-agy");
  writeFileSync(
    cli,
    `#!${process.execPath}
 const fs=require("node:fs")
 if(process.env.OPENAI_API_KEY||process.env.DEEPSEEK_API_KEY||process.env.GEMINI_API_KEY||process.env.LOCUS_HOME)process.exit(5)
 if(process.argv[2]==="login"&&process.argv[3]==="--status"){console.log("Signed in");process.exit(0)}
 const idx=process.argv.indexOf("--json-schema")
 const pidx=process.argv.indexOf("-p")
 if(idx<0||pidx<0||!process.argv.includes("--disable-slash-commands")||!process.argv.includes("--sandbox"))process.exit(6)
 const schema=JSON.parse(fs.readFileSync(process.argv[idx+1],"utf8"))
 if(!schema.required.includes("memory"))process.exit(7)
 if(process.argv[pidx+1]!==""||process.argv.some(x=>x.includes("观察")))process.exit(8)
 const prompt=JSON.parse(fs.readFileSync(0,"utf8")).message.content
 const b=JSON.parse(prompt.trim().split("\\n").at(-1))
 const structured={batch:b.batch,digest:b.digest,triage:[{seq:b.items[0].seq,status:"dismissed",note:"ok"}],memory:null,followups:[],proposals:[],resolutions:[],consumeFrontiers:[]}
 console.log(JSON.stringify({event:"result",result:{status:"SUCCESS",structured_output:structured}}))
 `,
    { mode: 0o700 },
  );
  const draft = await runOnce(
    db,
    antigravityExecutor(cli, false, { model: "flash" }),
    5000,
    "preview",
  );
  if (typeof draft === "string") throw Error();
  expect(ledger.tianliStatus().applied).toBe(0);
  expect(claim(db)).toBe("manual");
  expect(applyDecision(db, draft.candidate)).toBe("applied");
  expect(ledger.reviewInputs()).toHaveLength(0);
});
test("unauthenticated Antigravity CLI fails closed and pauses worker", async () => {
  const { dir, db, act, ledger } = game();
  act("观察");
  const cli = join(dir, "fake-agy-unauth");
  writeFileSync(cli, "#!/bin/sh\nexit 1\n", { mode: 0o700 });
  await expect(
    runOnce(db, antigravityExecutor(cli), 5000, "preview"),
  ).rejects.toThrow("Antigravity 登录");
  expect(claim(db)).toBe("paused");
  expect(ledger.reviewInputs()).toHaveLength(1);
});
import { HEARTBEAT_MS } from "../src/tianli/worker.ts";
import { BUILD_MS, PRINT_MS, checkResult } from "../src/tianli/executor.ts";
import { ensureKinds } from "../src/tianli/batch.ts";
test("print timeout leaves transport margin and lease renews during construction", () => {
  expect(BUILD_MS - PRINT_MS).toBeGreaterThanOrEqual(10000);
  expect(HEARTBEAT_MS * 3).toBeLessThanOrEqual(TTL);
  const { db, act } = game();
  act("观察");
  const t = claim(db, () => 100);
  if (typeof t === "string") throw Error(t);
  for (let ms = HEARTBEAT_MS; ms < BUILD_MS; ms += HEARTBEAT_MS)
    renew(db, t, () => 100 + ms);
  expect(claim(db, () => 100 + BUILD_MS)).toBe("busy");
});
test.each([
  ["429 quota exhausted", "限流"],
  ["deadline exceeded", "超时"],
  ["ECONNRESET", "通信"],
  ["unknown model", "模型名称"],
])("sanitized worker error %s", async (reason, expected) => {
  const { db, act, dir } = game();
  act("观察");
  const cli = join(dir, "failure");
  writeFileSync(
    cli,
    '#!/bin/sh\n[ "$1" = login ] && exit 0\ncat >/dev/null\necho "private-marker ' +
      reason +
      '" >&2\nexit 1\n',
    { mode: 0o700 },
  );
  const err = await runOnce(db, antigravityExecutor(cli), 4000).catch((e) => e);
  expect(err.message).toContain(expected);
  expect(err.message).not.toContain("private-marker");
  expect(claim(db)).toBe("paused");
});
test("legacy pending identifiers are not mistaken for depletion on migration", () => {
  const d = new DatabaseSync(":memory:");
  d.exec(
    "CREATE TABLE tianli_frontier(id TEXT PRIMARY KEY,status TEXT);INSERT INTO tianli_frontier VALUES('renew-custom','fired')",
  );
  ensureKinds(d);
  ensureKinds(d);
  expect(
    d.prepare("select kind,status,superseded_by from tianli_frontier").get(),
  ).toEqual({ kind: "story", status: "fired", superseded_by: null });
  d.close();
});
test("executor checks bind both modes to the requested digest", () => {
  const { ledger, act } = game();
  act("观察");
  const b = ledger.tianliBatch()!;
  for (const build of [true, false])
    expect(() =>
      checkResult({ ...adjudicate(b), digest: "wrong" }, b, build),
    ).toThrow("wrong batch");
});
test("diagnostics require an explicit home and respect argument precedence", async () => {
  const { dir } = game();
  const tool = join(process.cwd(), "inspect-locus.mjs");
  await expect(
    promisify(execFile)(process.execPath, [tool], { env: {} }),
  ).rejects.toMatchObject({ code: 2 });
  const { stdout } = await promisify(execFile)(process.execPath, [tool, dir], {
    env: { LOCUS_HOME: join(dir, "absent") },
  });
  expect(stdout).toContain("未找到");
});
test("AGY oversize stderr retains only the first 8 KiB", async () => {
  const { db, act, dir } = game();
  act("观察");
  const cli = join(dir, "truncated");
  writeFileSync(
    cli,
    `#!${process.execPath}
 if(process.argv[2]==="login")process.exit(0)
 require("node:fs").readFileSync(0)
 process.stderr.write("x".repeat(8192)+"quota exhausted");process.exitCode=1`,
    { mode: 0o700 },
  );
  await expect(runOnce(db, antigravityExecutor(cli), 5000)).rejects.toThrow(
    "Antigravity 执行失败",
  );
});

import { ConstructionFault, feedback } from "../src/tianli/repair.ts";
test("纠错沿用同一批次，只发布一次", async () => {
  const { db, act, ledger } = game();
  act("观察");
  const ids: string[] = [];
  let hint = "";
  const result = await runOnce(
    db,
    async (b) => {
      ids.push(b.batch);
      if (ids.length === 1)
        throw new ConstructionFault("ambiguous name", "旧店");
      expect(hint).toContain("旧店");
      return adjudicate(b);
    },
    3000,
    "apply",
    (err) => Boolean((hint = feedback(err) ?? "")),
  );
  expect(result).toBe("applied");
  expect(ids).toEqual([ids[0], ids[0]]);
  expect(ledger.tianliStatus().applied).toBe(1);
});
test("纠错至多两次，基础设施故障不进入模型", async () => {
  const { db, act, ledger } = game();
  act("观察");
  let calls = 0;
  await expect(
    runOnce(
      db,
      async () => {
        calls++;
        throw Error("duplicate road");
      },
      3000,
      "apply",
      (err) => !!feedback(err),
    ),
  ).rejects.toThrow("duplicate road");
  expect(calls).toBe(3);
  expect(claim(db)).toBe("paused");
  expect(ledger.tianliStatus().applied).toBe(0);
  for (const e of [
    "lost execution",
    "stale batch",
    "SQLITE_BUSY",
    "天理执行超时",
    "wrong batch",
  ])
    expect(feedback(Error(e))).toBeUndefined();
});
import { constructionShape } from "../src/tianli/codex.ts";
test("AGY stream-json ignores >512KB intermediate delta frames and parses final result", async () => {
  const { db, act, dir } = game();
  act("观察");
  const cli = join(dir, "stream-big");
  writeFileSync(
    cli,
    `#!${process.execPath}
 const fs=require("node:fs")
 if(process.argv[2]==="login")process.exit(0)
 const msg=JSON.parse(fs.readFileSync(0,"utf8").trim())
 const b=JSON.parse(msg.message.content.trim().split("\\n").at(-1))
 for(let i=0;i<600;i++)console.log(JSON.stringify({event:"delta",text:"x".repeat(1024)}))
 const structured={batch:b.batch,digest:b.digest,triage:[{seq:b.items[0].seq,status:"dismissed",note:"ok"}],memory:null,followups:[],proposals:[],resolutions:[],consumeFrontiers:[]}
 console.log(JSON.stringify({event:"result",result:{status:"SUCCESS",structured_output:structured,usage:{total_tokens:123}}}))`,
    { mode: 0o700 },
  );
  const draft = await runOnce(db, antigravityExecutor(cli), 5000, "preview");
  expect(typeof draft).toBe("object");
});
test("constructionShape avoids empty enum string under LOCUS_GATE=1", () => {
  const prev = process.env.LOCUS_GATE;
  process.env.LOCUS_GATE = "1";
  try {
    const shape = constructionShape({
      batch: "b1",
      digest: "d1",
      items: [],
      memory: { scope: "luocen", base: 0, through: 1, evidence: [] },
      frontiers: [{ id: "f1", note: "test" }],
      context: { version: "zhedu-2", people: [{ speaker: "luocen" }] },
    } as any);
    const afterIntro =
      shape.properties.expansions.items.properties.steps.items.properties
        .afterIntro;
    expect(afterIntro.enum).toBeUndefined();
    expect(afterIntro.maxLength).toBe(0);
  } finally {
    if (prev === undefined) delete process.env.LOCUS_GATE;
    else process.env.LOCUS_GATE = prev;
  }
});

import { vi } from "vitest";
import { builder } from "../src/tianli/build.ts";
import { enqueueDesk } from "../src/tianli/construction.ts";
test("Antigravity retries rejected road with endpoints in the same batch and commits once", async () => {
  const dir = mkdtempSync(join(tmpdir(), "agy-repair-")),
    file = join(dir, "game.sqlite"),
    cli = join(dir, "fake-agy");
  vi.stubEnv("LOCUS_CONSTRUCT", "1");
  vi.stubEnv("LOCUS_GATE", "1");
  vi.stubEnv("LOCUS_STUDIO_BOOK", "隔离书房");
  vi.stubEnv("LOCUS_STUDIO_HOME", dir);
  vi.stubEnv("LOCUS_WORKING_MEMORY", "0");
  const ledger = openLedger(file, loadScene("worlds", "zhedu-v2"), "traveler"),
    db = new DatabaseSync(file);
  const run = builder("antigravity", cli);
  try {
    enqueueDesk(db, "saien", "查看绳结", false, "test", "查看绳结");
    writeFileSync(
      cli,
      `#!${process.execPath}
const fs=require("node:fs")
if(process.argv[2]==="login"){console.log("Signed in");process.exit(0)}
const text=JSON.parse(fs.readFileSync(0,"utf8")).message.content;
const b=JSON.parse(text.trim().split("\\n").at(-1));
const repaired=text.includes("duplicate road")&&text.includes("首尾相同")&&text.includes('"from":"road-shelter"');
const world={places:[],people:[],roads:repaired?[]:[{from:"road-shelter",to:"road-shelter",seconds:3}],jobs:[],updates:[],features:[{at:"road-shelter",name:"旧绳头",detail:"绳头打了一个小结。"}]};
const review={kind:"核查",topic:repaired?"最终版本":"失败版本",quote:"绳头打了一个小结",uses:[],reason:"物证与口述范围是否一致？"};
const output={batch:b.batch,digest:b.digest,triage:[],memory:null,expansions:[{frontier:b.frontiers[0].id,review,world,steps:[{key:"q",speaker:"saien",after:[],question:"旧绳头有什么用？",answer:"那是记路用的。",afterIntro:""}]}]};
console.log(JSON.stringify({event:"result",result:{status:"SUCCESS",structured_output:output}}))
`,
      { mode: 0o700 },
    );
    await run(file);
    const logs = db.prepare("select stage,detail from build_log").all();
    expect(ledger.tianliStatus().applied, JSON.stringify(logs)).toBe(1);
    const queue = ledger.tianliStatus().readingReview;
    expect(queue.screened).toBe(1);
    expect(queue.pending[0]?.topic).toBe("最终版本");
    expect(JSON.stringify(ledger.read())).not.toContain("最终版本");
    expect(logs.filter((r) => r.stage === "天理纠错")).toHaveLength(1);
    expect(db.prepare("select count(*) n from tianli_batch").get()?.n).toBe(1);
    expect(ledger.replay()).toEqual(ledger.read());
  } finally {
    run.close?.();
    db.close();
    ledger.close();
    vi.unstubAllEnvs();
    rmSync(dir, { recursive: true, force: true });
  }
}, 15000);
