import { ConstructionFault } from "./repair.ts";
import type { DatabaseSync } from "node:sqlite";
import { randomUUID } from "node:crypto";
import type { ExpansionData } from "./branches.ts";
import type { State } from "../core/rules.ts";
export const enabled = () =>
  process.env.LOCUS_CONSTRUCT === "1" && process.env.LOCUS_GATE === "1";
export function enqueueDesk(
  db: DatabaseSync,
  target: string,
  note: string,
  needsRoute = false,
  request?: string,
  memory?: string,
) {
  // A frozen row stays immutable until the worker consumes it or explicitly releases it.
  const row = enabled()
    ? db
        .prepare(
          `SELECT f.id FROM tianli_frontier f
 WHERE f.status='fired' AND f.kind='desk' AND f.target=? AND length(f.note)<900
 AND NOT EXISTS(SELECT 1 FROM tianli_batch b,json_each(b.payload,'$.frontiers') x WHERE b.status='open' AND json_extract(x.value,'$.id')=f.id)
 ORDER BY f.rowid LIMIT 1`,
        )
        .get(target)
    : undefined;
  const id = row ? String(row.id) : "desk-" + randomUUID();
  if (memory) {
    db.exec(
      "CREATE TABLE IF NOT EXISTS exploration_note(frontier TEXT NOT NULL,line TEXT NOT NULL,published INTEGER)",
    );
    db.prepare("INSERT INTO exploration_note(frontier,line) VALUES(?,?)").run(
      id,
      memory,
    );
  }
  if (request) {
    db.exec(
      "CREATE TABLE IF NOT EXISTS desk_source(request TEXT PRIMARY KEY,frontier TEXT NOT NULL)",
    );
    db.prepare("INSERT INTO desk_source VALUES(?,?)").run(request, id);
  }
  if (needsRoute)
    db.prepare("INSERT OR IGNORE INTO route_request VALUES(?)").run(id);
  if (row) {
    db.prepare(
      "UPDATE tianli_frontier SET note=note||char(10)||? WHERE id=?",
    ).run(note, String(row.id));
    return true;
  }
  db.prepare(
    "INSERT INTO tianli_frontier(id,target,note,revision,status,kind) VALUES(?,?,?,(SELECT coalesce(max(revision),0) FROM journal),'fired','desk')",
  ).run(id, target, note);
  return false;
}
export function requireGrowth(db: DatabaseSync, input: ExpansionData[]) {
  const groups = structuredClone(input);
  const state = JSON.parse(
    String(db.prepare("SELECT current FROM snapshot").get()!.current),
  ) as State;
  const scenes = new Map(state.cues?.places.map((p) => [p.location, p.text]));
  let added = false;
  for (const { world: w } of groups) {
    if (
      w.features?.length ||
      w.people.length ||
      w.places.length ||
      w.roads.length
    )
      added = true;
    for (const u of w.updates) {
      const prior = scenes.get(u.target),
        detail = u.description.trim();
      if (
        !prior ||
        detail.length < 8 ||
        prior.includes(detail) ||
        detail.includes(prior) ||
        /天理|系统提示|frontier-|[\x00-\x1f]/.test(detail)
      )
        throw Error("无效或重复的场景证据");
      const text = prior + " " + detail;
      if ([...text].length > 480) throw Error("原场景无剩余容量");
      scenes.set(u.target, text);
      u.description = text;
      added = true;
    }
  }
  if (!added) throw Error("缺少可接触的世界建设");
  return groups;
}

// Only the model-facing format declares a parent. Persist ordinary edges so
// the ledger, replay, movement and menu use exactly the same topology.
export function connectPlaces(w: ExpansionData["world"]) {
  const incoming = w.places as ((typeof w.places)[number] & {
    from?: string;
    seconds?: number;
  })[];
  const ids = new Set(incoming.map((p) => p.id));
  const seen = new Set<string>();
  const edges = incoming.map(({ from, seconds, id }) => {
    if (
      !from ||
      !seconds ||
      !Number.isInteger(seconds) ||
      seconds < 1 ||
      seconds > 30 ||
      seen.has(id) ||
      (ids.has(from) && !seen.has(from))
    )
      throw new ConstructionFault(
        "新地点需要唯一编号并连接已有或更早地点",
        JSON.stringify({ from, id }),
      );
    seen.add(id);
    return { from, to: id, seconds };
  });
  w.places = incoming.map(({ from, seconds, ...p }) => p);
  // Only remove an exact restatement of a link already implied by places.from.
  w.roads = [
    ...edges,
    ...w.roads.filter(
      (r) =>
        Object.keys(r).length !== 3 ||
        !edges.some(
          (e) => e.from === r.from && e.to === r.to && e.seconds === r.seconds,
        ),
    ),
  ];
}
