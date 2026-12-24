import { readFileSync, readdirSync, writeFileSync, existsSync } from "node:fs";
import { resolve, join } from "node:path";
import { pathToFileURL } from "node:url";
import { DatabaseSync } from "node:sqlite";
import { reviewQueue } from "../src/tianli/reading-review.ts";
import { progress } from "../src/alpha/progress.ts";
import { drawMap } from "../web/map.js";
const safe = (v) =>
  String(v ?? "")
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;");
const num = (v) => Number(v).toLocaleString("en-US");
export function analyze(root) {
  const read = (name) => readFileSync(join(root, name), "utf8");
  const lines = (name) =>
    existsSync(join(root, name))
      ? read(name)
          .split("\n")
          .filter(Boolean)
          .map((s) => JSON.parse(s))
      : [];
  const stats = JSON.parse(read("summary.json")),
    steps = lines("journey.jsonl"),
    usage = lines("usage.jsonl");
  if (stats.provider === "antigravity" && !stats.meterVersion) {
    let prior = { tokens: 0, cached: 0 };
    for (const row of usage.filter((x) => x.role === "player")) {
      const raw = { tokens: row.tokens, cached: row.cached };
      for (const k of ["tokens", "cached"]) {
        if (
          row[k] != null &&
          prior[k] != null &&
          row[k] >= prior[k] &&
          !row.retried
        )
          row[k] -= prior[k];
        else {
          row[k] = null;
          row.missing = true;
        }
      }
      prior = raw;
    }
  }
  const runs = readdirSync(join(root, "runs")).filter((d) =>
    existsSync(join(root, "runs", d, "game.sqlite")),
  );
  if (runs.length !== 1) throw Error("需要单局盲测目录");
  const db = new DatabaseSync(join(root, "runs", runs[0], "game.sqlite"), {
    readOnly: true,
  });
  try {
    const all = (q) => db.prepare(q).all();
    const s = JSON.parse(all("select current from snapshot")[0].current);
    const receipts = all("select receipt from journal order by revision").map(
      (r) => JSON.parse(r.receipt),
    );
    const map = progress(
      s,
      s.story.listener,
      s.entities.find((e) => e.kind === "World").root,
      receipts,
      all("select speaker,seen from local_branch where frontier!='@base'").map(
        (r) => ({ ...r, seen: r.seen != null }),
      ),
    );
    const echoes = all(
      "select 1 from sqlite_master where type='table' and name='echo_review'",
    ).length
      ? all(
          "select reason,object,addition from echo_review order by rowid",
        ).map((row) => ({
          ...row,
          seen:
            !!row.addition &&
            receipts.some(
              (r) =>
                r.request.action === "OBSERVE" &&
                r.request.parameters.focus === row.object &&
                r.result.perception.some((p) => p.text.includes(row.addition)),
            ),
        }))
      : null;
    const memories = all(
      "select 1 from sqlite_master where name='exploration_note'",
    ).length
      ? all(`select count(*) entries,count(distinct frontier) topics,
           count(distinct case when published is not null then frontier end) updated,
           count(distinct case when exists(select 1 from local_branch b where b.frontier=n.frontier and b.seen is not null) then frontier end) asked
           from exploration_note n`)[0]
      : null;
    const suggestions = all(
      "select 1 from sqlite_master where name='npc_offer'",
    ).length
      ? all(
          "select revision,source,place,label from npc_offer order by revision",
        )
      : [];
    const logs = all("select stage,count(*) n from build_log group by stage");
    const cacheHits = all(
      `select count(*) n from build_log where stage='书房查阅' and json_extract(case when json_valid(detail) then detail else '{}' end,'$.cache')='hit'`,
    )[0].n;
    const batches = all(
      "select status,count(*) n from tianli_batch group by status",
    );
    const releases = all(
      "select data from world_release order by serial",
    ).flatMap((row) => JSON.parse(row.data).features ?? []);
    const interactions = all(
      "select question,seen from local_branch where frontier!='@base' order by rowid",
    );
    const npcFile = join(root, "usage.sqlite");
    let npc = "无账本";
    const visits = all("select 1 from sqlite_master where name='npc_visit'")
      .length
      ? {
          groups: all(
            "select status,count(*) n from npc_visit group by status",
          ),
          open: all(
            "select count(*) n from npc_turn where kind in ('待办','承诺','建议') and closed is null",
          )[0].n,
          loops: logs.find((x) => x.stage === "前台循环核查")?.n ?? 0,
          traces: [],
          input: 0,
          output: 0,
          estimate: 0,
        }
      : null;
    let trace = null;
    if (existsSync(npcFile)) {
      const meter = new DatabaseSync(npcFile, { readOnly: true });
      try {
        if (
          meter
            .prepare("select 1 from sqlite_master where name='npc_trace'")
            .get()
        ) {
          const events = meter
            .prepare(
              "select identity,stage,result,ms from npc_trace order by rowid",
            )
            .all();
          if (visits)
            visits.traces = events
              .filter((t) => t.stage === "交往整理")
              .map((t) => ({
                end: t.identity.split(":").at(-1),
                result: t.result,
                ms: t.ms,
              }));
          const desk = db.prepare(
            "select stage,detail from build_log where batch=? and stage like '前台%' order by rowid",
          );
          const source = db
            .prepare("select 1 from sqlite_master where name='desk_source'")
            .get()
            ? db.prepare(
                "select f.status,f.batch from desk_source d join tianli_frontier f on f.id=d.frontier where d.request=?",
              )
            : null;
          trace = steps
            .filter((x) => x.requestId && ["say", "act"].includes(x.op))
            .map((x) => {
              const key = runs[0] + ":" + x.requestId;
              const attempts = events.filter((t) =>
                [key, key + ":scope", key + ":retry"].includes(t.identity),
              );
              const info = desk.all(x.requestId);
              const f = source?.get(x.requestId);
              // Screen evidence is independent of database publication. Repeated wording may be ambiguous.
              const match = (t) => t.endsWith(" · " + x.move);
              const appeared = f
                ? steps.find(
                    (y) =>
                      y.i > x.i &&
                      y.before.exploration?.some(
                        (t) => t.startsWith("有新进展 · ") && match(t),
                      ),
                  )?.i
                : undefined;
              const alerted = f
                ? steps.find(
                    (y) =>
                      y.i > x.i &&
                      y.before.feedback?.some(
                        (t) => t.startsWith("手记更新：") && match(t),
                      ),
                  )?.i
                : undefined;
              return {
                i: x.i,
                id: x.requestId,
                move: x.move,
                outcome: x.outcome,
                attempts: attempts.map(
                  (t) =>
                    (t.identity.endsWith(":retry") ? "重试 · " : "") +
                    t.stage +
                    " · " +
                    t.result +
                    " (" +
                    t.ms +
                    " ms)",
                ),
                desk: info.map((t) => t.stage + " · " + t.detail),
                appeared,
                alerted,
                status: f?.status,
                batch: f?.batch,
              };
            });
        }
        const calls = meter
            .prepare("select identity,estimated,usage from calls")
            .all(),
          u = calls.flatMap((c) => JSON.parse(c.usage));
        if (visits)
          for (const c of calls.filter((c) =>
            c.identity.startsWith(runs[0] + ":memory:"),
          )) {
            visits.estimate += c.estimated;
            for (const r of JSON.parse(c.usage)) {
              visits.input += r.input ?? 0;
              visits.output += r.output ?? 0;
            }
          }
        npc =
          u.length +
          " 条用量记录，输入 " +
          num(u.reduce((n, c) => n + c.input, 0)) +
          "，输出 " +
          num(u.reduce((n, c) => n + c.output, 0)) +
          "，预算估算 " +
          (calls.reduce((n, c) => n + c.estimated, 0) / 1e6).toFixed(6);
      } finally {
        meter.close();
      }
    }
    return {
      stats,
      review: reviewQueue(db),
      cacheHits,
      releases,
      interactions,
      steps,
      usage,
      map,
      logs,
      memories,
      suggestions,
      echoes,
      batches,
      visits,
      trace,
      npc,
      success: receipts.filter((r) => r.result.status === "SUCCESS").length,
      elapsed: receipts.reduce((n, r) => n + (r.result.elapsedSeconds ?? 0), 0),
      navigation: all(
        "select count(*) n from interaction where outcome in ('NAV','REVIEW')",
      )[0].n,
      receipts: receipts.length,
      free: receipts.filter((r) => r.request.mode === "FREE").length,
    };
  } finally {
    db.close();
  }
}
export function report(
  {
    stats,
    review,
    cacheHits = 0,
    releases = [],
    interactions = [],
    steps,
    usage,
    map,
    logs,
    memories,
    suggestions = [],
    echoes,
    batches,
    visits,
    trace,
    npc,
    receipts,
    free,
    success,
    elapsed,
    navigation,
  },
  comment = "",
) {
  const published = batches.find((b) => b.status === "applied")?.n ?? 0;
  const seen = map.places.filter((p) => p.visited).length,
    met = map.people.filter((p) => p.met).length;
  const count = (f) => steps.filter(f).length;
  const turn = (x) =>
    ["下一页", "上一页"].includes(x.move) &&
    x.before.options.includes(x.move) &&
    (!x.op || x.op === "pick");
  const name = (id) => map.places.find((p) => p.id === id)?.name ?? "起点";
  const total = map.people.reduce((n, p) => n + p.total, 0),
    done = map.people.reduce((n, p) => n + p.done, 0);
  const list = (rows) =>
    rows.map((r) => safe(r.stage ?? r.status) + " × " + r.n).join("　") ||
    "无记录";
  const first = new Set(),
    trail = map.trail.map((id) => {
      const fresh = !first.has(id);
      first.add(id);
      return fresh ? "<b>" + safe(name(id)) + "</b>" : safe(name(id));
    });
  let best = [],
    run = [];
  const reached = new Set([name(map.trail[0])]);
  const arrivals = [];
  for (const x of steps) {
    const dest = x.move.startsWith("前往") ? x.move.slice(2) : "";
    if (
      !dest ||
      !x.before.options.includes(x.move) ||
      (x.op && x.op !== "pick") ||
      x.result.some((t) => t.includes("未执行") || t.includes("重新选择"))
    )
      continue;
    if (reached.has(dest)) {
      run.push(x.i);
      if (run.length > best.length) best = [...run];
    } else {
      reached.add(dest);
      arrivals.push(x.i + " " + safe(dest));
      run = [];
    }
  }
  const same = steps.filter(
    (x) => x.op === "say" && x.before.options.includes(x.move.trim()),
  );
  const hints = map.places
    .filter((p) => p.id !== map.trail[0])
    .map((p) => {
      const firstMention = steps.find((x) =>
        x.result.some((t) => t.includes(p.name)),
      );
      const option = "前往" + p.name;
      const visible = steps.find((x) => x.before.options.includes(option));
      const chosen = steps.find(
        (x) =>
          (!x.op || x.op === "pick") &&
          x.move === option &&
          x.before.options.includes(option),
      );
      if (!firstMention && !visible && !chosen) return "";
      return (
        "<tr><td>" +
        safe(p.name) +
        "</td><td>" +
        (firstMention?.i ?? "—") +
        "</td><td>" +
        (visible?.i ?? "—") +
        "</td><td>" +
        (chosen?.i ?? "—") +
        "</td></tr>"
      );
    })
    .join("");
  const failed = steps.filter((x) =>
    x.result.some((t) => t.includes("本次未执行")),
  );
  const updates = steps.filter((x) =>
    x.before.feedback?.some((t) => t.startsWith("手记更新：")),
  );
  const retries = usage.filter((x) => x.role === "player" && x.retried);
  const notes = [
    retries.length
      ? "同会话恢复决策 " + retries.length + " 次。中断请求用量可能不全。"
      : "",
    best.length >= 3
      ? "第 " +
        best[0] +
        "–" +
        best.at(-1) +
        " 步连续选择旧地点 " +
        best.length +
        " 次。对照下表检查当时能否看见出口。"
      : "",
    same.length
      ? "第 " +
        same.map((x) => x.i).join("、") +
        " 步以自由发言输入了可见菜单原文。可结合执行结果核对后续入口。"
      : "",
    failed.length
      ? "第 " +
        failed.map((x) => x.i).join("、") +
        " 步明确未执行。结合前台、转交和发布记录检查后续结果。"
      : "",
    stats.drainTimeout
      ? "关局等待已到上限，仍有在途工作，不能把当前计数当作最终结果。"
      : "",
    published === 0 ? "本局没有发布批次，无法评价新增内容的可达性。" : "",
  ].filter(Boolean);
  const agy = stats.provider === "antigravity";
  const ds = stats.provider === "deepseek";
  const dsPlayer = stats.playerProvider === "deepseek" || ds;
  const roles =
    agy || ds
      ? {
          player: dsPlayer ? "DeepSeek 玩家" : "Gemini 玩家",
          gate: stats.meterVersion ? "前台" : "前台及书房",
          build: "天理 · 主建设",
          ...(stats.meterVersion ? { studio: "天理 · 书房选读" } : {}),
        }
      : {
          player: dsPlayer ? "DeepSeek 玩家" : "GPT 玩家",
          front: "前台",
          tianli: "天理",
          studio: "书房",
        };
  const measured = usage.filter(
    (x) =>
      Object.hasOwn(roles, x.role) && !(dsPlayer && !ds && x.role === "player"),
  );
  const complete =
    measured.length > 0 &&
    measured.every((x) => Number.isFinite(x.tokens) && !x.missing && !x.reset);
  const sumRoles = (...keys) =>
    measured
      .filter((x) => keys.includes(x.role))
      .reduce((n, x) => n + x.tokens, 0);
  const totals =
    (agy || ds) && complete
      ? "<tr><td>" +
        (ds ? "DeepSeek 非 NPC 未缓存合计" : "Gemini 已记录合计") +
        "</td><td>" +
        num(sumRoles(...Object.keys(roles))) +
        (stats.meterVersion
          ? " tokens · 前台 " +
            num(sumRoles("gate")) +
            " · 天理（含书房） " +
            num(sumRoles("build", "studio"))
          : " tokens · 旧记录无法拆分前台与书房") +
        " · 成功发布 " +
        stats.batches +
        " 批" +
        (stats.meterVersion >= 3
          ? " · 书房复用 " +
            cacheHits +
            " 次 · 建设纠错 " +
            (logs.find((x) => x.stage === "天理纠错")?.n ?? 0) +
            " 次"
          : "") +
        "</td></tr>"
      : "";
  const usageRows =
    Object.entries(roles)
      .map(([role, label]) => {
        const u = usage.filter((x) => x.role === role);
        const total = (k) =>
          u.every((x) => Number.isFinite(x[k]))
            ? num(u.reduce((n, x) => n + x[k], 0))
            : "未知";
        const parts = u.length
          ? [
              u.length + " 条",
              total("tokens") + " tokens",
              "输入 " + total("input"),
              "输出 " + total("output"),
              "思考 " + total("thinking"),
              "缓存读取 " + total("cached"),
              ...(u.some((x) => x.missing || x.reset)
                ? ["计数不完整或重置"]
                : []),
            ]
          : ["无用量回执"];
        return (
          "<tr><td>" + label + "</td><td>" + parts.join(" · ") + "</td></tr>"
        );
      })
      .join("") +
    totals +
    (stats.quota ?? [])
      .map(
        (q) =>
          "<tr><td>账户快照 · " +
          safe(q.reason) +
          "</td><td>" +
          q.decisions +
          " 决策 · " +
          q.batches +
          " 批 · 五小时剩余 " +
          (q.fiveHour?.remaining ?? "未知") +
          "% · 周剩余 " +
          (q.weekly?.remaining ?? "未知") +
          "%</td></tr>",
      )
      .join("");
  return `<!doctype html><html lang="zh"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>折渡 · 自主试玩复盘</title><style>
body{background:#f4f5ef;color:#233f40;max-width:1110px;margin:auto;padding:4vw;font:16px/1.75 system-ui}header{border-top:5px solid #136a60;padding-top:24px}h1{font: bold 34px serif}h2{font-size:20px;margin-top:32px}section,details{padding:18px;background:white;border-radius:12px;margin:14px 0;overflow:auto}small{color:#526666}b,summary{color:#087266}summary{cursor:pointer;font-weight:600}.cards{display:grid;grid-template-columns:repeat(auto-fit,minmax(140px,1fr));gap:10px}.cards div{background:#e1ece6;padding:16px;border-radius:10px}.cards b{display:block;font-size:26px}table{width:100%;border-collapse:collapse;text-align:left;font-size:14px}td,th{border-bottom:1px solid #dde6e4;padding:9px;vertical-align:top;overflow-wrap:anywhere}ol{padding-left:24px}li{margin:12px 0}svg{display:block;margin:auto;width:100%;height:auto}.mapZoom{cursor:pointer;color:#116c63;display:block;margin:.6rem 0}.mapZoom:has(input:checked)+div svg{width:auto;min-width:100%;max-width:none}.mapFrame{overflow:auto;background:#f7faf8;border-radius:10px}@media print{.mapZoom{display:none}}p{overflow-wrap:anywhere} @media print{svg{max-width:100%;height:auto}}
</style><header>LOCUS　/　折渡　·　自主试玩复盘<h1>${success} 次成功行动 · ${stats.decisions ?? steps.length} 次决策</h1>
<small>${safe(stats.commit.slice(0, 8))}　·　${safe({ "step-limit": stats.menu === "full" ? "达到成功行动上限" : "达到旧版选择上限", "idle-limit": "连续 50 次成功行动无新触发", "decision-limit": "达到决策上限", checkpoint: "发布检查点，等待复盘", "checkpoint-stop": "检查点结束", "player-stop": "主动结束", "batch-limit": "达到批次上限", "build-limit": "达到建设调用上限", "worker-paused": "建设暂停", error: "运行异常", running: "尚未正常收尾" }[stats.reason] ?? stats.reason)}　·　${(stats.ms / 1000).toFixed(1)} 秒　·　${safe(stats.player)}</small></header>
<div class="cards">${[
    ["到访地点", seen + "/" + map.places.length],
    ["有交谈记录", met + "/" + map.people.length],
    ["结构化问答", done + "/" + total],
    ["成功移动", map.trail.length - 1],
    ["菜单翻页", count(turn)],
    ["已发布批次", published],
  ]
    .map(([k, v]) => "<div>" + k + "<b>" + safe(v) + "</b></div>")
    .join("")}</div>
${comment}
<h2>探索进度</h2><section><small>绿方块为已到访地点，橙框为终点，蓝圆为有交谈记录的人物。绿色实线为走过的路，虚线连接人物与所在地。按连接关系排布，不代表方位。</small><label class="mapZoom"><input type="checkbox"> 放大查看细节（可横向滚动）</label><div class="mapFrame">${drawMap(map)}</div><small>分母为本局已定义的问答节点，包括未解锁层级。分子为已登记的不同节点。自由交谈不自动增加进度。新发布会改变分母。</small></section>
<h2>从起点到终点</h2><section>${trail.join(" → ")}<p>粗体为首次到达。按起点和成功移动统计，${map.trail.length - first.size} 次移动回到旧地点。回访本身不代表迷路。</p><p>首次选择前往新地点　${arrivals.join(" → ") || "无"}</p><p>最长连续选择旧地点　${best.length ? "第 " + best[0] + "–" + best.at(-1) + " 步，共 " + best.length + " 次移动选择，期间可含其他操作。" : "无"} 按菜单名称估计，须结合反馈判断。</p></section>
<h2>引导线索与出口</h2><section><table><tr><th>地点</th><th>反馈首次出现地名</th><th>首次看到出口</th><th>首次选择出口</th></tr>${hints}</table><small>数字为步号。只匹配完整地名与当页可见选项，包含抵达反馈，不推断玩家意图。破折号表示没找到匹配记录。</small>${notes.map((t) => "<p>" + safe(t) + "</p>").join("")}</section>
${echoes ? "<details><summary>作者复盘 · 断代遗痕　" + echoes.filter((e) => e.addition).length + " 次干预 / " + echoes.length + " 批审阅</summary><small>查看回执只能证明看到过文字，无法证明已经理解。</small><ol>" + echoes.map((e) => "<li>" + safe(e.object ?? e.reason) + (e.addition ? " · " + safe(e.addition) + (e.seen ? "（已查看）" : "（未见查看回执）") : "") + "</li>").join("") + "</ol></details>" : ""}
${releases.length || interactions.length ? "<details><summary>本局建设 · " + releases.length + " 件现场物件，" + interactions.length + " 项问答</summary><ul>" + releases.map((f) => "<li><b>" + safe(name(f.at)) + " · " + safe(f.name) + "</b>　" + safe(f.detail) + "</li>").join("") + interactions.map((t) => "<li>" + safe(t.question) + (t.seen == null ? "（未点选）" : "（已点选）") + "</li>").join("") + "</ul></details>" : ""}
${trace ? `<h2>NPC 请求追踪</h2><section>共 ${trace.length} 次自由输入，${trace.filter((x) => x.attempts.some((a) => a.startsWith("重试"))).length} 次重试，${trace.filter((x) => x.desk.length).length} 次有前台记录。<br><small>按请求号关联处理结果。手记与提醒按后续画面中的原话匹配，重复措辞可能混淆。SUCCESS 表示操作入账，不代表调查已解决。</small><table><tr><th>回合与请求</th><th>处理顺序</th><th>前台及建设</th></tr>${trace.map((x) => "<tr><td>" + safe(x.i) + " · " + safe(x.move) + "<br><small>" + safe(x.id) + "</small></td><td>" + (x.attempts.map(safe).join("<br>") || "无模型记录") + "<br>" + safe(x.outcome) + "</td><td>" + (x.desk.map(safe).join("<br>") || "无前台记录") + "<br>" + safe(x.status) + " " + safe(x.batch) + (x.appeared ? "<br>手记可见 #" + safe(x.appeared) : "") + (x.alerted ? "<br>单独提示 #" + safe(x.alerted) : x.appeared ? "<br>未见单独提示" : "") + "</td></tr>").join("")}</table></section>` : ""}
<h2>探索手记</h2><section>${memories ? `记录 ${memories.entries} 条，关联 ${memories.topics} 件事，其中 ${memories.updated} 件有新进展，${memories.asked} 件已问过新增对话。<p>带更新提示的已记录决策回合　${updates.map((x) => safe(x.i)).join("、") || "无"}</p><small>提示进入玩家画面不代表玩家采纳。合并的请求按同一件事统计。</small>` : "本局没有探索手记记录。"}</section>
<h2>人物提议</h2><section>${suggestions.length ? "<table><tr><th>账本版本</th><th>地点与来源</th><th>当时提议</th></tr>" + suggestions.map((o) => "<tr><td>" + safe(o.revision) + "</td><td>" + safe(o.place) + " · " + safe(o.source) + "</td><td>" + safe(o.label) + "</td></tr>").join("") + "</table>" : "没有提议记录"}<small>确认选项被选择 ${count((x) => x.op === "pick" && x.move.startsWith("确认 · "))} 次，明确拒绝 ${count((x) => x.op === "pick" && x.move === "暂时不用")} 次。实际执行结果以回执为准。</small></section>
${review?.screened ? `<h2>书房审阅 · 本局候选</h2><section>筛选 ${review.screened} 组 · 留局 ${review.local} · 观察 ${review.watch.length} 题 · 待审 ${review.pending.length} 题 · 无效 ${review.invalid} 组<small>　未经作者审定，不进入世界事实。</small>${review.excluded?.length ? `<details><summary>查看留局及排除原因</summary>${review.excluded.map((x) => `<p>${safe(x.kind)} · ${safe(x.batch.slice(0, 8))}　${safe(x.reason)}</p>`).join("")}</details>` : ""}${[...review.pending, ...review.watch].map((t) => `<h3>${safe(t.kind)} · ${safe(t.topic)}</h3>${t.items.map((r) => `<p>${safe(r.reason)}　${safe(r.uses.join("、"))}<br>${safe(r.source)}「${safe(r.quote)}」<br><small>批次 ${safe(r.batch)} · ${safe(r.frontier)} · ${safe(r.book)} · 指导 ${safe(r.guide ?? "未知")} · 所读 ${safe(r.pages.join("、"))}</small></p>`).join("")}`).join("")}</section>` : ""}
<h2>行动与执行</h2><section>成功行动 ${success} 次，界面导航 ${navigation} 次，其他未成功选择 ${Math.max(0, steps.length - success - navigation)} 次。回执累计游戏时间 ${elapsed} 秒。下文步号按选择顺序排列。<p>共 ${steps.length} 个选择，账本 ${receipts} 条回执，其中自由输入 ${free} 条。</p>等待操作 ${count((x) => /^等 \d+ 秒$/.test(x.move))} 次，反馈标记未执行 ${count((x) => x.result.some((t) => t.includes("本次未执行")))} 次，收到迟到反馈 ${count((x) => x.result.some((t) => t.includes("刚才的事有了回音")))} 次。<p>自由发言与菜单同文的步号　${steps.some((x) => x.op) ? same.map((x) => x.i).join("、") || "无" : "旧履历未记操作类型，需核对账本"}</p>执行日志　${list(logs)}<br>批次状态　${list(batches)}</section>
${visits ? `<h2>NPC 交往记忆</h2><section>${visits.groups.map((x) => safe({ local: "本地记录", pending: "等待整理", done: "整理完成", fallback: "回退原文" }[x.status]) + " × " + x.n).join("　") || "未分段"}<p>未结建议、待办与承诺共 ${visits.open} 条。转介循环送前台核查 ${visits.loops} 次。</p><p>整理输入 ${num(visits.input)}，输出 ${num(visits.output)}，预算估算 ${(visits.estimate / 1e6).toFixed(6)} 元，已计入 DeepSeek 总量。</p><details><summary>按末条证据版本查看整理记录</summary>${visits.traces.map((t) => "#" + safe(t.end) + " · " + safe(t.result) + " · " + safe(t.ms) + " ms").join("<br>")}</details></section>` : ""}
<h2>用量</h2><section><table>${usageRows}<tr><td>DeepSeek NPC</td><td>${safe(npc)}</td></tr></table><small>Gemini 玩家按会话差分估算，缓存单列。账户快照含同期其他活动，跨重置不可直接比较。缺少回执不代表零消耗。预算估算与实际账单分开。</small></section>
<details><summary>查看全部 ${steps.length} 步与当时可见选项</summary><table><thead><tr><th>步</th><th>选择与可见菜单</th><th>所见反馈</th></tr></thead>${steps.map((x) => "<tr><td>" + x.i + "</td><td><b>" + safe(x.move) + "</b>" + (x.outcome ? " · " + safe(x.outcome) : "") + "<br><small>" + safe(x.before.options.join(" · ")) + "</small></td><td>" + safe(x.result.join(" ")) + "</td></tr>").join("")}</table></details></html>`;
}
if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(process.argv[1]).href
) {
  const root = resolve(process.argv[2] || "");
  writeFileSync(join(root, "analysis.html"), report(analyze(root)), {
    mode: 0o600,
  });
}
