import { BUILD_MS } from "../tianli/executor.ts";
import { release } from "./service.ts";
import { runOnce, takeover } from "../tianli/worker.ts";
import { DatabaseSync } from "node:sqlite";
import { join } from "node:path";
import { homedir } from "node:os";
import { readFileSync, statSync } from "node:fs";
import { exportBatch, applyDecision, overview } from "../tianli/batch.ts";

// Backend operator only. Never hand this command, its output or the run
// directory to a player. Output contains raw player input; treat it as untrusted.
const [run, op = "status", file, ...extra] = process.argv.slice(2);
if (
  !run ||
  !/^[a-f0-9]{8}-([a-f0-9]{4}-){3}[a-f0-9]{12}$/.test(run) ||
  ![
    "status",
    "batch",
    "stub",
    "apply",
    "run-stub",
    "takeover",
    "draft-codex",
    "draft-antigravity",
    "draft-stub",
  ].includes(op) ||
  (op === "apply") !== !!file ||
  extra.length
)
  throw Error(
    "用法：RUN [status|batch|stub|apply 决定文件|run-stub|takeover|draft-stub|draft-codex|draft-antigravity]",
  );
const path = join(
  process.env.LOCUS_HOME ?? join(homedir(), ".locus-alpha"),
  "runs",
  run,
  "game.sqlite",
);
if (!statSync(path).isFile()) throw Error("missing ledger");
const session = JSON.parse(
  readFileSync(join(path, "..", "session.json"), "utf8"),
);
if (session.release !== release || session.scene?.testOnly !== true)
  throw Error("请使用本版独立测试局");
const db = new DatabaseSync(path, {
  readOnly: op === "status",
  timeout: 5000,
});
try {
  if (
    op === "draft-codex" ||
    op === "draft-antigravity" ||
    op === "draft-stub"
  ) {
    let execute;
    if (op === "draft-codex") {
      if (process.env.LOCUS_TIANLI !== "codex" || !process.env.LOCUS_HOME)
        throw Error("请显式指定隔离目录和 LOCUS_TIANLI=codex");
      const { codexExecutor } = await import("../tianli/codex.ts");
      execute = codexExecutor(process.env.LOCUS_CODEX_BIN ?? "");
    } else if (op === "draft-antigravity") {
      if (process.env.LOCUS_TIANLI !== "antigravity" || !process.env.LOCUS_HOME)
        throw Error("请显式指定隔离目录和 LOCUS_TIANLI=antigravity");
      const { antigravityExecutor } = await import("../tianli/antigravity.ts");
      execute = antigravityExecutor(process.env.LOCUS_AGY_BIN ?? "", false, {
        model: process.env.LOCUS_AGY_MODEL,
        effort: process.env.LOCUS_AGY_EFFORT,
      });
    } else {
      const { adjudicate } = await import("../../fixtures/tianli.ts");
      execute = async (b: Parameters<typeof adjudicate>[0]) => adjudicate(b);
    }
    const r = await runOnce(
      db,
      execute,
      op === "draft-antigravity" ? BUILD_MS : 90_000,
      "preview",
    );
    if (typeof r === "string") {
      console.error(r);
      process.exitCode = 2;
    } else console.log(JSON.stringify(r.candidate, null, 2));
  } else if (op === "run-stub") {
    console.log(
      await runOnce(db, async (batch) => {
        const { adjudicate } = await import("../../fixtures/tianli.ts");
        return adjudicate(batch);
      }),
    );
  } else if (op === "takeover") {
    takeover(db);
    console.log("已撤销后台执行权，请重新领取。");
  } else if (op === "status")
    console.log(JSON.stringify(overview(db), null, 2));
  else if (op === "batch")
    console.log(JSON.stringify(exportBatch(db), null, 2));
  else if (op === "stub") {
    // Local test double for the fictional scene. Prints a decision; does not apply it.
    const { adjudicate } = await import("../../fixtures/tianli.ts");
    const batch = exportBatch(db);
    console.log(batch ? JSON.stringify(adjudicate(batch), null, 2) : "null");
  } else {
    const result = applyDecision(db, JSON.parse(readFileSync(file!, "utf8")));
    console.log(
      result === "applied"
        ? "已写回，未推进世界版本。"
        : "重复提交，未重复写入。",
    );
  }
} finally {
  db.close();
}
