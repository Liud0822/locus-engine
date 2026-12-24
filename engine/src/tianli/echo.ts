import type { DatabaseSync } from "node:sqlite";
import type { ExpansionData } from "./branches.ts";

// Experimental local memory. Only new objects and prior interventions are perceptible.
const traces = [
  {
    kind: "register",
    carrier: /(?:名册|工籍簿|花名簿)$/u,
    mark: "有一行没写姓名，行首的序号照排，空处点着两粒墨点。",
  },
  {
    kind: "tally",
    carrier: /(?:计工板|点工板|轮值牌)$/u,
    mark: "两道短凿痕夹着一个空位，后面的工号从下一格接着排。",
  },
  {
    kind: "ration",
    carrier: /(?:分粮簿|领粮册|口粮账)$/u,
    mark: "有一格只点了两点。旁边一行小字写着：「人未归，位仍留，粮不计。」",
  },
] as const;
export function initEcho(db: DatabaseSync) {
  db.exec(
    "CREATE TABLE IF NOT EXISTS echo_review(batch TEXT PRIMARY KEY,reason TEXT NOT NULL,kind TEXT UNIQUE,site TEXT UNIQUE,object TEXT,addition TEXT)",
  );
}
export function reviewEcho(
  db: DatabaseSync,
  batch: string,
  groups: ExpansionData[],
) {
  if (
    !groups.length ||
    !db
      .prepare(
        "select 1 from sqlite_master where type='table' and name='echo_review'",
      )
      .get()
  )
    return groups;
  if (!db.isTransaction)
    throw Error("echo review requires publish transaction");
  const past = db
    .prepare(
      "select kind,site from echo_review where kind is not null or rowid=(select max(rowid) from echo_review) order by rowid desc",
    )
    .all();
  const skip = (reason: string) => {
    db.prepare("insert into echo_review(batch,reason) values(?,?)").run(
      batch,
      reason,
    );
    return groups;
  };
  const used = past.filter((r) => r.kind != null);
  if (used.length >= traces.length) return skip("本轮记忆已尽");
  if (past[0]?.kind) return skip("间隔一批");
  for (const [i, g] of groups.entries()) {
    for (const [j, f] of (g.world.features ?? []).entries()) {
      const trace = traces.find((t) => t.carrier.test(f.name));
      if (!trace || used.some((r) => r.kind === trace.kind || r.site === f.at))
        continue;
      if (
        !/[。！？]$/u.test(f.detail) ||
        /空白|无字|空位|缺页|全满|填满|无缺|未写|烧毁|看不清|两点|墨点|工号|序号|编号|留空|每行|每格|无人|不留|无空|一片空|全是|只有|仅有/u.test(
          f.detail,
        )
      )
        continue;
      if (Array.from(f.detail + trace.mark).length > 160) continue;
      const result = structuredClone(groups);
      result[i]!.world.features![j]!.detail += trace.mark;
      db.prepare("insert into echo_review values(?,?,?,?,?,?)").run(
        batch,
        "保留缺席者的位置",
        trace.kind,
        f.at,
        f.name,
        trace.mark,
      );
      return result;
    }
  }
  return skip("没有合适的新载体");
}
