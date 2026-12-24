import { choices, type Cursor } from "../alpha/choices.ts";
import { WorldPatch, install } from "./world.ts";
import { Type as T, type Static } from "@sinclair/typebox";
import type { DatabaseSync } from "node:sqlite";
import { randomUUID } from "node:crypto";
import { obj, id } from "../contracts/world.ts";
import { speakers, presentAll } from "../core/story.ts";
import type { State } from "../core/rules.ts";
import type { Batch } from "./batch.ts";

const line = (maxLength: number) =>
  T.String({ minLength: 1, maxLength, pattern: "\\S" });
// Closed vocabulary: existing speaker, prior step(s), player question,
// spoken reply. No script, SQL, or arbitrary write target in the data.
export const Expansion = obj({
  frontier: id,
  world: WorldPatch,
  steps: T.Array(
    obj({
      key: id,
      speaker: id,
      after: T.Array(id, { maxItems: 4 }),
      question: line(48),
      answer: line(240),
      afterIntro: T.String({ maxLength: 160 }),
    }),
    { minItems: 0, maxItems: 10 },
  ),
});
export type ExpansionData = Static<typeof Expansion>;
export function initializeBranches(db: DatabaseSync) {
  db.exec(`CREATE TABLE IF NOT EXISTS world_release(serial INTEGER PRIMARY KEY,revision INTEGER NOT NULL,data TEXT NOT NULL,batch TEXT NOT NULL);
CREATE INDEX IF NOT EXISTS released_at ON world_release(revision);
CREATE TABLE IF NOT EXISTS local_branch(
 frontier TEXT NOT NULL,step TEXT NOT NULL,speaker TEXT NOT NULL,
 question TEXT NOT NULL,answer TEXT NOT NULL,needs TEXT NOT NULL,
 effect TEXT NOT NULL DEFAULT '',batch TEXT NOT NULL,seen INTEGER UNIQUE,stamp TEXT,PRIMARY KEY(frontier,step),UNIQUE(speaker,question));
 CREATE INDEX IF NOT EXISTS branch_actor ON local_branch(speaker);
 CREATE INDEX IF NOT EXISTS branch_progress ON local_branch(frontier,seen);`);
}
export function publish(
  db: DatabaseSync,
  b: Batch,
  groups: ExpansionData[],
  consumed: string[],
) {
  if (!groups.length) return;
  if (!db.isTransaction) throw Error("transaction required");
  const s = JSON.parse(
    String(db.prepare("SELECT current FROM snapshot").get()!.current),
  ) as State;
  const textOnly = groups.every(
    (g) =>
      Object.values(g.world).every((x) => !x.length) &&
      g.steps.every((t) => !t.afterIntro),
  );
  // Keep an open page stable until the next successful interaction.
  const actor = s.story?.listener;
  const cursor =
    actor && s.story?.matters
      ? (db.prepare("SELECT panel,page,generation,speaker FROM panel").get() as
          Cursor | undefined)
      : undefined;
  const menuSnapshot = () =>
    cursor && actor
      ? JSON.stringify(
          [false, true].map((full) =>
            choices(
              s,
              actor,
              cursor,
              cursor.panel === "talk"
                ? extras(db, s, actor, cursor.speaker)
                : [],
              full,
            ),
          ),
        )
      : undefined;
  const before = textOnly ? undefined : menuSnapshot();
  if (cursor?.panel === "talk") {
    db.exec(
      "CREATE TABLE IF NOT EXISTS menu_limit(generation TEXT PRIMARY KEY, ceiling INTEGER); DELETE FROM menu_limit WHERE generation NOT IN (SELECT generation FROM panel); INSERT OR IGNORE INTO menu_limit SELECT generation,(SELECT coalesce(max(rowid),0) FROM local_branch) FROM panel WHERE panel='talk'",
    );
  }
  for (const g of groups) {
    const f = b.frontiers.find((x) => x.id === g.frontier);
    const anchor =
      f?.needsRoute &&
      s.entities.some((e) => e.kind === "Location" && e.id === f.target)
        ? f.target
        : undefined;
    install(
      db,
      s,
      anchor ? { ...g.world, openedTrail: anchor } : g.world,
      b.batch,
    );
  }
  const cast = speakers(s.story!);
  const roots = new Set<string>();
  for (const g of groups) {
    if (
      roots.has(g.frontier) ||
      !consumed.includes(g.frontier) ||
      !b.frontiers.some((f) => f.id === g.frontier)
    )
      throw Error("invalid frontier");
    if (
      !g.steps.length &&
      !b.frontiers.some(
        (x) =>
          x.id === g.frontier &&
          x.needsRoute &&
          s.entities.some((e) => e.kind === "Location" && e.id === x.target),
      )
    )
      throw Error("invalid branch dependencies");
    roots.add(g.frontier);
    if (
      db
        .prepare("SELECT 1 FROM sqlite_master WHERE name='exploration_note'")
        .get()
    )
      db.prepare(
        "UPDATE exploration_note SET published=(SELECT coalesce(max(published),0)+1 FROM exploration_note) WHERE frontier=?",
      ).run(g.frontier);
    const earlier = new Set<string>();
    for (const step of g.steps) {
      const { key, speaker, question, answer, after } = step;
      if (
        cast.some(
          (c) =>
            c.speaker === speaker &&
            c.facts.some((f) => f.question === question),
        ) ||
        !cast.some((c) => c.speaker === speaker) ||
        earlier.has(key) ||
        after.some((n) => !earlier.has(n)) ||
        new Set(after).size !== after.length
      )
        throw Error("invalid branch dependencies");
      if (
        [question, answer, ...(step.afterIntro ? [step.afterIntro] : [])].some(
          (x) =>
            x !== x.trim() || /[\u0000-\u001f]|天理|系统提示|frontier-/.test(x),
        )
      )
        throw Error("invalid public text");
      earlier.add(key);
      db.prepare(
        "INSERT INTO local_branch(frontier,step,speaker,question,answer,needs,effect,batch) VALUES(?,?,?,?,?,?,?,?)",
      ).run(
        g.frontier,
        key,
        speaker,
        question,
        answer,
        JSON.stringify(after),
        step.afterIntro,
        b.batch,
      );
    }
  }
  // New links elsewhere should not invalidate unrelated local ordinals.
  if (!cursor || (!textOnly && before !== menuSnapshot()))
    db.prepare("UPDATE panel SET generation=?,page=0").run(randomUUID());
}
export function extras(
  db: DatabaseSync,
  state: State,
  actor: string,
  target?: string | null,
) {
  const here = presentAll(state, actor).filter(
    (v) => !target || v.speaker.speaker === target,
  );
  if (here.length !== 1) return [];
  const speaker = here[0]!.speaker.speaker;
  const ceiling = db
    .prepare("SELECT 1 FROM sqlite_master WHERE name='menu_limit'")
    .get()
    ? db
        .prepare("SELECT ceiling FROM menu_limit JOIN panel USING(generation)")
        .get()?.ceiling
    : undefined;
  return db
    .prepare(
      `SELECT b.rowid AS n,b.question,b.answer,b.seen,b.stamp FROM local_branch b
 WHERE b.speaker=? AND NOT EXISTS(
 SELECT 1 FROM json_each(b.needs) dep WHERE NOT EXISTS(
 SELECT 1 FROM local_branch a WHERE a.frontier=b.frontier AND a.step=dep.value AND a.seen IS NOT NULL))
 ORDER BY b.seen IS NOT NULL,b.rowid`,
    )
    .all(speaker)
    .filter((r) => {
      if (ceiling != null && Number(r.n) > Number(ceiling)) return false;
      if (r.seen != null) return true;
      const v = here[0]!;
      const question = String(r.question);
      if (
        v.speaker.stock &&
        !v.stocked &&
        /现在付|买下|现在买|还(?:能买|有货)|卖给我|付.{0,5}拿走/.test(question)
      )
        return false;
      if (
        v.speaker.facts.some(
          (f) =>
            f.delivered && v.story.completedDeliveries?.includes(f.delivered),
        ) &&
        /还需要我|我再送|再跑一趟|我去买/.test(question)
      )
        return false;
      return true;
    })
    .map((r) => ({
      label: (r.seen === null ? "" : "回顾 · ") + String(r.question),
      panel: "talk" as const,
      branch: {
        n: Number(r.n),
        question: String(r.question),
        answer:
          (r.stamp ? "【" + String(r.stamp) + " UTC】" : "") + String(r.answer),
        seen: r.seen !== null,
      },
    }));
}
export function consume(db: DatabaseSync, n: number, revision: number) {
  if (
    db
      .prepare(
        "UPDATE local_branch SET seen=?,stamp=datetime('now') WHERE rowid=? AND seen IS NULL",
      )
      .run(revision, n).changes !== 1
  )
    throw Error("stale");
  // Each published group counts once. Reopening a grey answer never calls consume.
  const group = db
    .prepare(
      "SELECT frontier,speaker,effect,batch FROM local_branch WHERE rowid=?",
    )
    .get(n)!;
  if (group.effect) {
    const state = JSON.parse(
      String(db.prepare("SELECT current FROM snapshot").get()!.current),
    ) as State;
    install(
      db,
      state,
      {
        places: [],
        roads: [],
        jobs: [],
        people: [],
        updates: [
          { target: String(group.speaker), description: String(group.effect) },
        ],
      },
      String(group.batch),
    );
  }
  if (
    process.env.LOCUS_GATE !== "1" &&
    !db
      .prepare(
        "SELECT 1 FROM local_branch WHERE frontier!='@base' GROUP BY frontier HAVING count(seen)*5<count(*)*4 LIMIT 1",
      )
      .get()
  ) {
    const key =
      "renew-" +
      String(
        db
          .prepare(
            "SELECT count(*) AS n FROM local_branch WHERE frontier!='@base'",
          )
          .get()!.n,
      );
    db.prepare(
      "INSERT OR IGNORE INTO tianli_frontier(id,target,note,revision,status,batch,kind) VALUES(?,?,?,?,'fired',NULL,'depletion')",
    ).run(
      key,
      String(group.speaker),
      "各续建组已消耗八成，结合近期兴趣补充下一批路线。",
      revision,
    );
  }
}
export function progress(db: DatabaseSync) {
  return db
    .prepare(
      "SELECT frontier,count(seen) AS grey,count(*) AS total FROM local_branch WHERE frontier!='@base' GROUP BY frontier",
    )
    .all();
}

export function archive(
  db: DatabaseSync,
  s: State,
  actor: string,
  questionId: string,
  reply: string,
) {
  const person = presentAll(s, actor).find((p) =>
    p.speaker.facts.some((f) => f.id === questionId),
  );
  const fact = person?.speaker.facts.find((f) => f.id === questionId);
  if (!person || !fact?.question) return;
  db.prepare(
    "INSERT INTO local_branch(frontier,step,speaker,question,answer,needs,batch,seen,stamp) VALUES('@base',?,?,?,?,'[]','@base',?,datetime('now'))",
  ).run(fact.id, person.speaker.speaker, fact.question, reply, s.revision);
}
