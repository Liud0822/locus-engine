// Node 24. Read only. Does not contact a service or execute game code.
import { DatabaseSync } from "node:sqlite";
import { existsSync, readdirSync, readFileSync } from "node:fs";

import { join } from "node:path";
const homes = process.argv.slice(2);
if (!homes.length && process.env.LOCUS_HOME) homes.push(process.env.LOCUS_HOME);
if (!homes.length) {
  console.error("请指定存档目录或 LOCUS_HOME");
  process.exit(2);
}
let count = 0;
for (const home of homes) {
  const runs = join(home, "runs");
  if (!existsSync(runs)) continue;
  for (const run of readdirSync(runs)) {
    if (!/^[a-f0-9-]{36}$/.test(run)) continue;
    let db;
    try {
      const meta = JSON.parse(
        readFileSync(join(runs, run, "session.json"), "utf8"),
      );
      if (
        !meta.scene?.testOnly ||
        !["zhedu-v1", "zhedu-v2"].includes(meta.scene.version)
      )
        continue;
      db = new DatabaseSync(join(runs, run, "game.sqlite"), { readOnly: true });
      db.exec("PRAGMA query_only=ON;BEGIN");
      const rows = (q) => db.prepare(q).all();
      const w = rows("SELECT * FROM tianli_worker")[0];
      const events = rows("SELECT * FROM tianli_frontier ORDER BY revision");
      const batches = rows(
        "SELECT status,decision FROM tianli_batch ORDER BY rowid",
      );
      const hasLog = rows(
        "SELECT 1 FROM sqlite_master WHERE name='build_log'",
      ).length;
      const logs = hasLog
        ? rows(
            "SELECT at,mode,stage FROM build_log ORDER BY seq DESC LIMIT 12",
          ).reverse()
        : [];
      count++;
      console.log(
        "\n折渡",
        meta.created,
        meta.release,
        "第",
        rows("SELECT count(*) AS n FROM journal")[0].n,
        "步",
      );
      console.log(
        "后台",
        w.paused
          ? "已暂停"
          : w.deadline > Date.now()
            ? "执行租约有效"
            : w.attempt
              ? "租约过期"
              : "当前无执行租约",
      );
      console.log("触发", events.length, "次，批次", batches.length, "个");
      for (const e of events)
        console.log(
          "第" + e.revision + "步",
          e.id,
          e.superseded_by
            ? "已替代 " + e.superseded_by.slice(0, 8)
            : e.status === "consumed"
              ? "已处理"
              : "待处理",
        );
      for (const b of batches) {
        const d = JSON.parse(b.decision || "null");
        console.log("批次", b.status);
        for (const g of d?.expansions ?? [])
          console.log(
            "发布",
            g.frontier,
            "地点",
            g.world.places.length,
            "人物",
            g.world.people.length,
            "道路",
            g.world.roads.length,
            "任务",
            g.world.jobs.length,
            "互动",
            g.steps.length,
          );
      }
      for (const e of logs)
        console.log(new Date(e.at).toLocaleString(), e.mode, e.stage);
      if (!hasLog)
        console.log("旧版未记录调用模式及具体报错，无法区分离线与真实模型。");
    } catch {
      console.log("有一局读取失败，请检查存档版本及权限。");
    } finally {
      db?.close();
    }
  }
}
if (!count) console.log("未找到折渡测试局。可将 LOCUS_HOME 目录作为参数传入。");
