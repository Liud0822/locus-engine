import { waitForDecision } from "./checkpoint.mjs";
import { analyze, report } from "./report.mjs";
import { execFile } from "node:child_process";
import { configurePlay, npcKey } from "./runtime.mjs";
import { service } from "../src/alpha/service.ts";
import { builder } from "../src/tianli/build.ts";
import { randomUUID } from "node:crypto";
import { DatabaseSync } from "node:sqlite";
import { once } from "node:events";
import { mkdtempSync } from "node:fs";
import { resolve } from "node:path";
import { homedir } from "node:os";
import { fileURLToPath } from "node:url";
const allDS =
  process.argv.includes("--deepseek") ||
  process.env.LOCUS_BLIND_PROVIDER === "deepseek";
const useAgy =
  !allDS &&
  (process.argv.includes("--antigravity") ||
    process.env.LOCUS_BLIND_PROVIDER === "antigravity");
if (process.argv[2] !== "--live")
  throw Error("需要 --live。会调用模型和 DeepSeek。");
if (useAgy && !process.env.LOCUS_AGY_BIN)
  throw Error(
    "需要 --live --antigravity 和 LOCUS_AGY_BIN。会调用 Antigravity 和 DeepSeek。",
  );
if (!allDS && !useAgy && !process.env.LOCUS_CODEX_BIN)
  throw Error("需要 --live 和 LOCUS_CODEX_BIN。会调用 GPT 和 DeepSeek。");
import {
  limits,
  draining,
  recordOutcome,
  stages,
  idleWindow,
} from "../src/alpha/observation.ts";
import { channel } from "node:diagnostics_channel";
import { writeFileSync, renameSync } from "node:fs";
const long = process.argv.includes("--long");
const cap = limits(process.env, long),
  stage = stages(cap, long, Number(process.env.LOCUS_BLIND_INTERVAL ?? 3));
const count = () =>
  db.prepare("select count(*) n from tianli_batch where status='applied'").get()
    .n;
process.umask(0o077);
process.chdir(fileURLToPath(new URL("../", import.meta.url)));
configurePlay(process.env);
const buildLimit =
  (allDS || useAgy) && process.env.LOCUS_BLIND_BUILD_CALLS
    ? Number(process.env.LOCUS_BLIND_BUILD_CALLS)
    : null;
if (
  buildLimit !== null &&
  (!Number.isSafeInteger(buildLimit) || buildLimit < 1)
)
  throw Error("LOCUS_BLIND_BUILD_CALLS 需要正整数");
const playerView = process.env.LOCUS_AGY_VIEW ?? "delta";
const useDeepSeekPlayer =
  allDS ||
  process.argv.includes("--deepseek-player") ||
  process.env.LOCUS_BLIND_PLAYER === "deepseek";
if ((useAgy || useDeepSeekPlayer) && !["delta", "full"].includes(playerView))
  throw Error("LOCUS_AGY_VIEW 仅支持 delta 或 full");
const secret = npcKey();
const root = mkdtempSync(resolve(homedir(), ".locus-blindmap-"));
import { metered } from "../src/npc/dialogue.ts";
import { execFileSync } from "node:child_process";
const git = (...args) => execFileSync("git", args, { encoding: "utf8" }).trim();
const commit = git("rev-parse", "HEAD");
const start = Date.now();
const agyBuildModel =
  process.env.LOCUS_AGY_MODEL?.trim() || "gemini-4-carbon-low";
const agyGateModel =
  process.env.LOCUS_AGY_GATE_MODEL?.trim() || "gemini-4-hydrogen-low";
const agyPlayerModel =
  process.env.LOCUS_AGY_PLAYER_MODEL?.trim() || "gemini-4-carbon-low";
const deepseekPlayerModel =
  process.env.LOCUS_DEEPSEEK_PLAYER_MODEL?.trim() ||
  process.env.LOCUS_NPC_MODEL?.trim() ||
  "deepseek-v4-flash";
const quota = async () => null;
const dsModels = {
  model: process.env.LOCUS_DEEPSEEK_BUILD_MODEL?.trim() || "deepseek-v4-flash",
  gateModel: "deepseek-v4-flash",
};
const stats = {
  ...(allDS
    ? { buildModel: dsModels.model, gateModel: dsModels.gateModel }
    : {}),
  meterVersion: 3,
  ...(useAgy || useDeepSeekPlayer ? { playerView } : {}),
  buildLimit,
  buildCalls: 0,
  quota: [],
  commit,
  dirty: !!git("status", "--porcelain"),
  start,
  cap,
  long,
  target: stage.target,
  checkpoints: [],
  world: "worlds/zhedu-v2.json",
  book: process.env.LOCUS_STUDIO_BOOK,
  provider: allDS ? "deepseek" : useAgy ? "antigravity" : "codex",
  playerProvider: useDeepSeekPlayer
    ? "deepseek"
    : useAgy
      ? "antigravity"
      : "codex",
  player: useDeepSeekPlayer
    ? deepseekPlayerModel
    : useAgy
      ? agyPlayerModel
      : "gpt-6-luna",
  playerGoal: "explore-v1",
  npcMemory: process.env.LOCUS_VISITS === "1" ? "visits-v1" : "legacy",
  npc: process.env.LOCUS_NPC_MODEL?.trim() || "deepseek-v4-flash",
  dailyBudget: 1,
  ...(useDeepSeekPlayer
    ? { playerMemory: "bounded-12", npcBudgetOnly: true }
    : {}),
  executor: allDS
    ? "deepseek"
    : useAgy
      ? "antigravity"
      : process.env.LOCUS_LUNA === "1"
        ? "luna"
        : "codex-default",
  ...(useAgy ? { buildModel: agyBuildModel, gateModel: agyGateModel } : {}),
  steps: 0,
  decisions: 0,
  navigation: 0,
  unexecuted: 0,
  elapsedSeconds: 0,
  menu: "full",
  echo: process.env.LOCUS_ECHO === "1",
  batches: 0,
  reason: "running",
  tokens: 0,
};
function save() {
  writeFileSync(
    root + "/summary.tmp",
    JSON.stringify({ ...stats, ms: Date.now() - start }, null, 2),
  );
  renameSync(root + "/summary.tmp", root + "/summary.json");
}
let sampling = Promise.resolve();
function sample(reason) {
  if (!useAgy) return sampling;
  const { decisions, batches } = stats;
  sampling = sampling.then(async () => {
    const q = await quota();
    if (q) stats.quota.push(q);
    save();
  });
  return sampling;
}
save();
channel("locus.codex.usage").subscribe((event) =>
  appendFileSync(root + "/usage.jsonl", JSON.stringify(event) + "\n"),
);
const exhausted = () => buildLimit !== null && stats.buildCalls >= buildLimit;
for (const name of ["locus.antigravity.usage", "locus.deepseek.usage"])
  channel(name).subscribe((event) => {
    if (event.role === "build") stats.buildCalls++;
    appendFileSync(root + "/usage.jsonl", JSON.stringify(event) + "\n");
  });
channel("locus.player.usage").subscribe((event) => {
  appendFileSync(root + "/usage.jsonl", JSON.stringify(event) + "\n");
});
console.log(root);
const observer = randomUUID(),
  token = randomUUID(),
  build = allDS
    ? builder(
        "deepseek",
        "",
        { ...dsModels, deepseekKey: secret },
        () => !exhausted() && stage.canClaim(count()),
      )
    : useAgy
      ? builder(
          "antigravity",
          process.env.LOCUS_AGY_BIN,
          {
            model: agyBuildModel,
            gateModel: agyGateModel,
            effort: process.env.LOCUS_AGY_EFFORT,
          },
          () => !exhausted() && stage.canClaim(count()),
        )
      : builder("codex", process.env.LOCUS_CODEX_BIN, undefined, () =>
          stage.canClaim(count()),
        );
const voice = metered(root, secret, 1);
import { flushVisits } from "../src/npc/visits.ts";
const srv = service({
  fullMenu: true,
  root,
  worlds: "worlds",
  tokens: { web: token, cli: randomUUID(), observer },
  commit,
  voice,
  build,
  buildMode: allDS ? "deepseek" : useAgy ? "antigravity" : "codex",
});
srv.listen(0, "127.0.0.1");
await once(srv, "listening");
import { player } from "../src/alpha/player.ts";
import { freshPlayer } from "../src/alpha/gpt-player.ts";
import { freshAgyPlayer } from "../src/alpha/agy-player.ts";
import { freshDeepSeekPlayer } from "../src/alpha/deepseek-player.ts";
import { appendFileSync } from "node:fs";
let outcome = "",
  requestId;
const send = async (q) => {
  if (q.requestId) requestId = q.requestId;
  const res = await fetch(
    "http://127.0.0.1:" + srv.address().port + "/alpha/2",
    {
      method: "POST",
      headers: {
        authorization: "Bearer " + token,
        "content-type": "application/json",
      },
      body: JSON.stringify(q),
    },
  );
  const data = await res.json();
  if (["say", "pick", "act"].includes(q.op))
    outcome = res.ok ? data.outcome : "HTTP-" + res.status;
  if (!res.ok) throw Object.assign(Error(data.message), { status: res.status });
  return data;
};
let bot, db, finishPending;
try {
  await sample("start");
  bot = useDeepSeekPlayer
    ? await freshDeepSeekPlayer(secret, {
        model: deepseekPlayerModel,
        view: playerView,
      })
    : useAgy
      ? await freshAgyPlayer(process.env.LOCUS_AGY_BIN, {
          model: agyPlayerModel,
          view: playerView,
          effort: process.env.LOCUS_AGY_PLAYER_EFFORT,
        })
      : await freshPlayer(process.env.LOCUS_CODEX_BIN);
  const initial = await send({
    op: "new",
    version: "zhedu-v2",
    profile: "阿禾",
  });
  if (process.env.LOCUS_OPEN !== "0")
    execFile(
      "/usr/bin/open",
      ["http://127.0.0.1:" + srv.address().port + "/#observer=" + observer],
      (err) => {
        if (err) console.warn("未打开只读观察页，试玩继续");
      },
    );
  db = new DatabaseSync(root + "/runs/" + initial.run + "/game.sqlite", {
    readOnly: true,
  });
  const p = player(send, initial);
  let screen = p.observe();
  const idle = idleWindow(50);
  function quiet() {
    const merged = db
      .prepare("select 1 from sqlite_master where name='desk_source'")
      .get()
      ? db
          .prepare(
            "select count(*)-count(distinct frontier) n from desk_source",
          )
          .get().n
      : 0;
    const signals =
      db.prepare("select count(*) n from tianli_frontier").get().n + merged;
    const { idleSteps, idleLimit, expired } = idle(stats.steps, signals);
    Object.assign(stats, { idleSteps, idleLimit, signals });
    return expired;
  }
  const file = root + "/runs/" + initial.run + "/game.sqlite";
  async function drain() {
    for (let i = 0; ; i++) {
      stats.checking = build.checking?.(file) ?? false;
      stats.pending = db
        .prepare("select count(*) n from tianli_frontier where status='fired'")
        .get().n;
      stats.paused = !!db.prepare("select paused from tianli_worker").get()
        ?.paused;
      stats.drainTimeout = draining(
        stats.checking,
        stats.pending,
        stats.paused || exhausted() || !stage.canClaim(count()),
      );
      if (!stats.drainTimeout || i === 195) break;
      await new Promise((r) => setTimeout(r, 1000));
    }
    stats.batches = count();
  }
  finishPending = drain;
  let sampledBatches = 0;
  for (let i = 1; ; i++) {
    stats.batches = count();
    if (stats.batches > sampledBatches) {
      sampledBatches = stats.batches;
      sample("published");
    } else if (i > 1 && (i - 1) % 20 === 0) sample("interval");
    if (
      (allDS || useAgy) &&
      db.prepare("select paused from tianli_worker").get()?.paused
    ) {
      stats.reason = "worker-paused";
      break;
    }
    let reason = stage.check(stats.steps, stats.batches, stats.decisions);
    if (!reason && exhausted()) reason = "build-limit";
    if (long && (reason === "step-limit" || reason === "decision-limit")) {
      await drain();
      reason = stage.check(stats.steps, stats.batches, stats.decisions);
    }
    if (long && !reason && quiet()) {
      await drain();
      reason = stage.check(stats.steps, stats.batches, stats.decisions);
      if (quiet() && !reason) reason = "idle-limit";
    }
    if (reason === "checkpoint") {
      while (build.checking?.(file))
        await new Promise((r) => setTimeout(r, 250));
      const n = stage.target;
      const point = {
        batches: n,
        steps: stats.steps,
        decisions: stats.decisions,
        ms: Date.now() - start,
      };
      stats.checkpoints.push(point);
      stats.reason = "checkpoint";
      save();
      writeFileSync(
        root + "/checkpoint-" + n + ".html",
        report(analyze(root)),
        { mode: 0o600 },
      );
      console.log(
        "已到第 " +
          n +
          " 批，检查复盘后执行 node mac/checkpoint.mjs " +
          root +
          " " +
          n +
          " continue 或 stop",
      );
      point.decision = await waitForDecision(root, n);
      if (point.decision === "stop") {
        stats.reason = "checkpoint-stop";
        break;
      }
      stage.advance(stats.steps, n, stats.decisions);
      stats.target = stage.target;
      stats.reason = "running";
      save();
      void build(file);
    } else if (reason) {
      stats.reason = reason;
      break;
    }
    const started = Date.now();
    const { action, tokens, cached, retried } = await bot.next(screen);
    stats.decisions = i;
    stats.tokens += tokens;
    if (!useAgy && !useDeepSeekPlayer)
      appendFileSync(
        root + "/usage.jsonl",
        JSON.stringify({
          role: "player",
          retried,
          i,
          tokens,
          cached,
          ms: Date.now() - started,
        }) + "\n",
      );
    if (!action) {
      stats.reason = "player-stop";
      break;
    }
    const move =
      action.op === "pick" ? screen.options[action.ordinal - 1] : action.line;
    const before = screen;
    screen = await p.submit(action);
    recordOutcome(stats, outcome);
    stats.elapsedSeconds = db
      .prepare(
        "select coalesce(sum(json_extract(receipt,'$.result.elapsedSeconds')),0) n from journal",
      )
      .get().n;
    console.log(i, outcome, move, screen.feedback.join(" ").slice(0, 72));
    appendFileSync(
      root + "/journey.jsonl",
      JSON.stringify({
        i,
        op: action.op,
        requestId,
        outcome,
        successfulActions: stats.steps,
        elapsedSeconds: stats.elapsedSeconds,
        before,
        move,
        result: screen.feedback,
        tokens,
      }) + "\n",
      { mode: 0o600 },
    );

    stats.batches = count();
    if (long) quiet();
    save();
  }
  save();
  if (!stats.drainTimeout) await drain();
  if (long) quiet(); // Include desk signals received during the final drain.
  if (voice.organize) await flushVisits(file, initial.run, voice.organize);
} catch (e) {
  stats.reason = "error";
  stats.failure = /^玩家/.test(e.message) ? e.message.slice(0, 32) : "运行异常";
  if (finishPending && !stats.drainTimeout)
    try {
      await finishPending();
    } catch {
      stats.drainFailed = true;
    }
  throw e;
} finally {
  save();

  bot?.close();
  await sample("finish");
  db?.close();
  if (db)
    try {
      writeFileSync(root + "/analysis.html", report(analyze(root)), {
        mode: 0o600,
      });
      console.log("复盘已生成 analysis.html");
    } catch {
      console.warn("复盘未生成，请检查履历后运行 node mac/report.mjs 存档目录");
    }
  build.close();
  srv.close();
}
