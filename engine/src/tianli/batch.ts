import { reviewQueue } from "./reading-review.ts";
import { hasVisits } from "../npc/visits.ts";
import { reviewEcho } from "./echo.ts";
import { enabled } from "./construction.ts";
import { Working, freeze, remember, versions, capacity } from "./working.ts";
import {
  Expansion,
  initializeBranches,
  publish,
  progress,
} from "./branches.ts";
import type { DatabaseSync } from "node:sqlite";
import { createHash, randomUUID } from "node:crypto";
import { Type as T, type Static } from "@sinclair/typebox";
import { Ajv2020 } from "ajv/dist/2020.js";
import { obj, num, id, tag } from "../contracts/world.ts";
import {
  ReviewSchema,
  batch as memoryBatch,
  applyReview,
} from "../npc/memory.ts";
import { presentAll } from "../core/story.ts";
import type { State } from "../core/rules.ts";

// Alpha 0.3 asynchronous Tianli queue. Backend operator only.
// A release can extend current content without advancing time or action revision.
const FRESH = 32;
const ATTEMPTS = 3;
export const LEASE = 15 * 60 * 1000;

const words = (n: number) => T.String({ maxLength: n, pattern: "\\S" });
const refs = T.Array(num, { minItems: 1, maxItems: 16 });
export const DecisionSchema = obj({
  batch: T.String({ pattern: "^[a-f0-9-]{36}$" }),
  digest: T.String({ pattern: "^[a-f0-9]{64}$" }),
  triage: T.Array(
    obj({
      seq: num,
      status: tag("dismissed", "pending", "resolved"),
      note: T.String({ maxLength: 200 }),
    }),
    { maxItems: 64 },
  ),
  working: T.Optional(Working),
  memory: T.Optional(ReviewSchema),
  followups: T.Array(obj({ key: id, line: words(200), evidence: refs }), {
    maxItems: 4,
  }),
  proposals: T.Array(
    obj({
      key: id,
      kind: tag("fact", "rule", "event", "dialogue"),
      text: words(300),
      evidence: refs,
    }),
    { maxItems: 8 },
  ),
  resolutions: T.Optional(
    T.Array(obj({ seq: num, text: words(300) }), { maxItems: 8 }),
  ),
  expansions: T.Optional(T.Array(Expansion, { maxItems: 8 })),
  consumeFrontiers: T.Optional(T.Array(id, { maxItems: 8 })),
});
export type Decision = Static<typeof DecisionSchema>;
const check = new Ajv2020({ strict: true }).compile<Decision>(DecisionSchema);

export type Item = {
  seq: number;
  kind: "say" | "act";
  line: string;
  outcome: string;
  state: "new" | "pending";
  speaker?: string;
  listener?: string;
  reply?: string;
  result?: string[];
  events?: string[];
};
export type FrontierEvent = {
  needsRoute?: boolean;
  kind?: "story" | "history" | "depletion" | "desk";
  id: string;
  target: string;
  note: string;
  revision: number;
};
export type Batch = {
  working?: ReturnType<typeof freeze>;
  batch: string;
  digest: string;
  leaseUntil: number;
  from: number;
  through: number;
  items: Item[];
  memory: ReturnType<typeof memoryBatch>;
  frontiers: FrontierEvent[];
};

function typed(db: DatabaseSync) {
  return db
    .prepare("PRAGMA table_info(tianli_frontier)")
    .all()
    .some((r) => r.name === "superseded_by");
}
export function ensureKinds(db: DatabaseSync) {
  if (typed(db)) return;
  tx(db, () => {
    if (typed(db)) return;
    // Old identifiers are not authoritative. Keep untyped work pending as story work.
    db.exec(
      "ALTER TABLE tianli_frontier ADD COLUMN kind TEXT NOT NULL DEFAULT 'story' CHECK(kind IN ('story','history','depletion','desk')); ALTER TABLE tianli_frontier ADD COLUMN superseded_by TEXT",
    );
  });
}
export function initialize(db: DatabaseSync) {
  initializeBranches(db);
  db.exec(`CREATE TABLE IF NOT EXISTS tianli_worker(singleton INTEGER PRIMARY KEY CHECK(singleton=1),batch TEXT,attempt TEXT,deadline INTEGER NOT NULL DEFAULT 0,paused INTEGER NOT NULL DEFAULT 0,last INTEGER);
 INSERT OR IGNORE INTO tianli_worker(singleton) VALUES(1);
 CREATE TABLE IF NOT EXISTS route_request(frontier TEXT PRIMARY KEY);
 CREATE TABLE IF NOT EXISTS build_log(seq INTEGER PRIMARY KEY,at INTEGER NOT NULL,batch TEXT NOT NULL,mode TEXT NOT NULL,stage TEXT NOT NULL,detail TEXT NOT NULL);
 CREATE TABLE IF NOT EXISTS tianli_batch(id TEXT PRIMARY KEY,from_seq INTEGER NOT NULL,through_seq INTEGER NOT NULL,digest TEXT NOT NULL,payload TEXT NOT NULL,status TEXT NOT NULL CHECK(status IN('open','applied','expired','stale')),lease_until INTEGER NOT NULL,decision TEXT,decision_hash TEXT);
 CREATE TABLE IF NOT EXISTS tianli_triage(seq INTEGER PRIMARY KEY,status TEXT NOT NULL CHECK(status IN('dismissed','pending','resolved')),batch TEXT NOT NULL,note TEXT NOT NULL);
 CREATE TABLE IF NOT EXISTS tianli_followup(id TEXT PRIMARY KEY,speaker TEXT NOT NULL,listener TEXT NOT NULL,batch TEXT NOT NULL,line TEXT NOT NULL,evidence TEXT NOT NULL,status TEXT NOT NULL CHECK(status IN('waiting','delivered')),revision INTEGER);
 CREATE TABLE IF NOT EXISTS tianli_proposal(id TEXT PRIMARY KEY,batch TEXT NOT NULL,kind TEXT NOT NULL,text TEXT NOT NULL,evidence TEXT NOT NULL,status TEXT NOT NULL CHECK(status IN('review')));
 CREATE TABLE IF NOT EXISTS tianli_resolution(seq INTEGER PRIMARY KEY,batch TEXT NOT NULL,text TEXT NOT NULL,revision INTEGER NOT NULL);
 CREATE TABLE IF NOT EXISTS tianli_frontier(id TEXT PRIMARY KEY,target TEXT NOT NULL,note TEXT NOT NULL,revision INTEGER NOT NULL,status TEXT NOT NULL CHECK(status IN('fired','consumed')),batch TEXT,kind TEXT NOT NULL DEFAULT 'story' CHECK(kind IN ('story','history','depletion','desk')),superseded_by TEXT);`);
}

export function fireFrontiers(
  db: DatabaseSync,
  state: State,
  actor: string,
  receipt: import("../contracts/index.ts").Contracts["Receipt"],
) {
  if (process.env.LOCUS_GATE === "1") return;
  const list = state.story?.frontiers;
  if (!list?.length || receipt.result.status !== "SUCCESS") return;
  for (const f of list) {
    let hit = false;
    let note = f.note;
    if (
      f.on === "DELIVER" &&
      receipt.request.mode === "STRUCTURED" &&
      receipt.request.action === "DELIVER"
    ) {
      const label = receipt.request.parameters.label;
      hit = !!state.economy?.offers.some(
        (o) => o.holder === actor && o.label === label && o.item === f.target,
      );
      if (hit) {
        const item = state.entities.find((e) => e.id === f.target);
        if (item?.kind !== "Item") continue;
        const left = item.holder === actor ? item.quantity : 0;
        note =
          "触发时本次交付" +
          receipt.request.parameters.quantity +
          "，原批次尚余" +
          left +
          "。" +
          note;
      }
    } else if (f.on === "TALK_FACT") {
      hit = state.story!.said.includes(f.target);
    }
    if (hit)
      db.prepare(
        "INSERT OR IGNORE INTO tianli_frontier(id,target,note,revision,status,batch) VALUES(?,?,?,?,'fired',NULL)",
      ).run(f.id, f.target, note, receipt.after);
  }
}

export function tx<V>(db: DatabaseSync, work: () => V) {
  if (db.isTransaction) return work();
  db.exec("BEGIN IMMEDIATE");
  try {
    const value = work();
    db.exec("COMMIT");
    return value;
  } catch (e) {
    if (db.isTransaction) db.exec("ROLLBACK");
    throw e;
  }
}
const hash = (value: unknown) =>
  createHash("sha256").update(JSON.stringify(value)).digest("hex");

// Unresolved UNSUPPORTED actions stay open after the inbox cursor passes them.
const OPEN = `(t.status='pending' OR (t.status IS NULL AND i.outcome='UNSUPPORTED'))`;
function items(db: DatabaseSync, where: string, ...args: number[]): Item[] {
  return db
    .prepare(
      `SELECT i.seq,json_extract(i.input,'$.op') AS kind,json_extract(i.input,'$.line') AS line,
 i.outcome,j.receipt,m.speaker,m.listener,${OPEN} AS open
 FROM interaction i LEFT JOIN journal j ON j.request_id=i.id LEFT JOIN npc_evidence e ON e.seq=j.revision LEFT JOIN npc_memory m ON m.scope=e.scope LEFT JOIN tianli_triage t ON t.seq=i.seq
 WHERE json_extract(i.input,'$.op') IN ('say','act') AND ${where} ORDER BY i.seq LIMIT ${FRESH}`,
    )
    .all(...args)
    .map((row) => {
      const item: Item = {
        seq: Number(row.seq),
        kind: row.kind === "say" ? "say" : "act",
        line: String(row.line),
        outcome: String(row.outcome),
        state: row.open ? "pending" : "new",
      };
      if (typeof row.receipt === "string") {
        const r = JSON.parse(row.receipt);
        const lines: string[] = r.result.perception.map(
          (p: { text: string }) => p.text,
        );
        if (item.kind === "say") {
          if (
            typeof row.speaker === "string" &&
            typeof row.listener === "string"
          ) {
            item.speaker = row.speaker;
            item.listener = row.listener;
          }
          if (lines[0] !== undefined) item.reply = lines[0];
        } else {
          item.result = lines;
          item.events = r.events;
        }
      }
      return item;
    });
}
function cursor(db: DatabaseSync) {
  return Number(
    db.prepare("SELECT reviewed FROM input_cursor").get()!.reviewed,
  );
}

// Fix one range for this run. Later inputs wait for the next batch.
export function exportBatch(
  db: DatabaseSync,
  now = Date.now(),
  lease = LEASE,
): Batch | null {
  return tx(db, () => {
    ensureKinds(db);
    const open = db
      .prepare(
        "SELECT id,payload,lease_until FROM tianli_batch WHERE status='open'",
      )
      .get();
    if (open) {
      if (Number(open.lease_until) >= now)
        return JSON.parse(String(open.payload)) as Batch;
      db.prepare("UPDATE tianli_batch SET status='expired' WHERE id=?").run(
        String(open.id),
      );
    }
    const from = cursor(db);
    const fresh = items(db, "i.seq>?", from);
    const older = items(db, `i.seq<=? AND ${OPEN}`, from);
    const memory = memoryBatch(db);
    if (hasVisits(db)) {
      memory.summary = "";
      memory.evidence = [];
      memory.through = memory.base;
    }
    const frontiers: FrontierEvent[] = db
      .prepare(
        "SELECT id,target,note,revision,kind,EXISTS(SELECT 1 FROM route_request WHERE frontier=tianli_frontier.id) AS needsRoute FROM tianli_frontier WHERE status='fired' ORDER BY revision,rowid" +
          (enabled() ? " LIMIT 3" : ""),
      )
      .all()
      .map((r) => ({
        ...(r.needsRoute ? { needsRoute: true } : {}),
        id: String(r.id),
        kind: r.kind as NonNullable<FrontierEvent["kind"]>,
        target: String(r.target),
        note: String(r.note),
        revision: Number(r.revision),
      }));
    if (
      !fresh.length &&
      !older.length &&
      !memory.evidence.length &&
      !frontiers.length
    )
      return null;
    const tries = Number(
      db
        .prepare(
          "SELECT count(*) AS n FROM tianli_batch WHERE status='expired' AND from_seq=?",
        )
        .get(from)!.n,
    );
    if (tries >= ATTEMPTS) throw Error("manual check required");
    const body = {
      batch: randomUUID(),
      leaseUntil: now + lease,
      from,
      through: fresh.at(-1)?.seq ?? from,
      items: [...older, ...fresh],
      memory,
      frontiers,
      ...(process.env.LOCUS_WORKING_MEMORY === "1" && frontiers.length
        ? { working: freeze(db) }
        : {}),
    };
    const result: Batch = { ...body, digest: hash(body) };
    db.prepare(
      "INSERT INTO tianli_batch(id,from_seq,through_seq,digest,payload,status,lease_until) VALUES(?,?,?,?,?,'open',?)",
    ).run(
      result.batch,
      from,
      result.through,
      result.digest,
      JSON.stringify(result),
      result.leaseUntil,
    );
    return result;
  });
}

function audience(payload: Batch, evidence: number[]) {
  const source = payload.items.find((i) => i.seq === evidence[0]);
  if (
    !source?.speaker ||
    !source.listener ||
    evidence.some(
      (n) =>
        !payload.items.some(
          (i) =>
            i.seq === n &&
            i.speaker === source.speaker &&
            i.listener === source.listener,
        ),
    )
  )
    throw Error("invalid followup audience");
  return [source.speaker, source.listener] as const;
}
function validate(d: Decision, payload: Batch) {
  const known = new Map(payload.items.map((i) => [i.seq, i]));
  const triaged = new Set<number>();
  for (const t of d.triage) {
    if (!known.has(t.seq) || triaged.has(t.seq)) throw Error("invalid triage");
    triaged.add(t.seq);
  }
  const cited = new Set<number>(),
    keys = new Set<string>();
  for (const x of [...d.followups, ...d.proposals]) {
    if (keys.has(x.key)) throw Error("duplicate key");
    keys.add(x.key);
    for (const n of x.evidence) {
      if (!known.has(n)) throw Error("invalid evidence");
      cited.add(n);
    }
  }
  const resolvedSeqs = new Set<number>();
  for (const r of d.resolutions ?? []) {
    const item = known.get(r.seq);
    if (!item || item.kind !== "act" || resolvedSeqs.has(r.seq))
      throw Error("invalid resolution");
    resolvedSeqs.add(r.seq);
    cited.add(r.seq);
  }
  const firedIds = new Set(payload.frontiers.map((f) => f.id));
  const consumed = new Set<string>();
  for (const fid of d.consumeFrontiers ?? []) {
    if (!firedIds.has(fid) || consumed.has(fid))
      throw Error("invalid frontier");
    consumed.add(fid);
  }
  for (const t of d.triage)
    if (t.status === "resolved" && !cited.has(t.seq))
      throw Error("unsupported resolution");
  if (
    d.memory &&
    (d.memory.base !== payload.memory.base ||
      d.memory.scope !== payload.memory.scope ||
      d.memory.through > payload.memory.through)
  )
    throw Error("stale review");
}

// Validate structure, ownership, evidence and versions, then commit atomically.
export function applyDecision(
  db: DatabaseSync,
  input: unknown,
  now?: number,
  attempt?: string,
): "applied" | "duplicate" {
  if (!check(input)) throw Error("invalid decision");
  const d = input;
  try {
    return tx(db, () => {
      now ??= Date.now();
      const worker = db.prepare("SELECT * FROM tianli_worker").get()!;
      if (attempt !== undefined || worker.attempt !== null) {
        if (
          !attempt ||
          worker.batch !== d.batch ||
          worker.attempt !== attempt ||
          worker.paused ||
          Number(worker.deadline) <= now
        )
          throw Error("lost execution");
      }
      const row = db
        .prepare("SELECT * FROM tianli_batch WHERE id=? AND digest=?")
        .get(d.batch, d.digest);
      if (!row) throw Error("unknown batch");
      const fingerprint = hash(d);
      if (row.status === "applied") {
        if (row.decision_hash === fingerprint) return "duplicate" as const;
        throw Error("decision conflict");
      }
      if (row.status !== "open" || Number(row.lease_until) < now)
        throw Error("stale batch");
      const payload: Batch = JSON.parse(String(row.payload));
      if (cursor(db) !== payload.from) throw Error("stale batch");
      ensureKinds(db);
      validate(d, payload);
      if (enabled() && payload.frontiers.some((f) => f.kind === "desk")) {
        if (
          !d.expansions?.some(
            (g) =>
              g.world.features?.length ||
              g.world.places.length ||
              g.world.roads.length ||
              g.world.people.length ||
              g.world.updates.length,
          )
        )
          throw Error("缺少可接触的世界建设");
        for (const f of payload.frontiers)
          if (
            f.needsRoute &&
            !d.expansions?.some(
              (g) =>
                g.frontier === f.id &&
                (g.world.places.length || g.world.roads.length),
            )
          )
            throw Error("通路请求缺少可达的新增地点或连接");
        if (
          payload.frontiers.some(
            (f) =>
              !d.consumeFrontiers?.includes(f.id) ||
              !d.expansions?.some((g) => g.frontier === f.id),
          )
        )
          throw Error("未覆盖全部上报");
      }
      if (d.working && (!payload.working || !d.expansions?.length))
        throw Error("invalid working memory");
      if (payload.working && d.expansions?.length) {
        if (!d.working) throw Error("missing working memory");
        remember(db, payload, d.working);
      }
      // Keep the submitted decision/hash intact. Replay reads the installed patch.
      const reviewed = reviewEcho(db, d.batch, d.expansions ?? []);
      if (
        reviewed !== d.expansions &&
        reviewed.length &&
        !check({ ...d, expansions: reviewed })
      )
        throw Error("invalid reviewed expansion");
      publish(db, payload, reviewed, d.consumeFrontiers ?? []);
      if (d.memory) applyReview(db, d.memory);
      for (const t of d.triage)
        db.prepare("INSERT OR REPLACE INTO tianli_triage VALUES(?,?,?,?)").run(
          t.seq,
          t.status,
          d.batch,
          t.note,
        );
      for (const f of d.followups)
        db.prepare(
          "INSERT INTO tianli_followup VALUES(?,?,?,?,?,?,'waiting',NULL)",
        ).run(
          d.batch + ":" + f.key,
          ...audience(payload, f.evidence),
          d.batch,
          f.line,
          JSON.stringify(f.evidence),
        );
      for (const p of d.proposals)
        db.prepare(
          "INSERT INTO tianli_proposal VALUES(?,?,?,?,?,'review')",
        ).run(
          d.batch + ":" + p.key,
          d.batch,
          p.kind,
          p.text,
          JSON.stringify(p.evidence),
        );
      const rev = Number(
        db.prepare("SELECT coalesce(max(revision),0) AS n FROM journal").get()
          ?.n ?? 0,
      );
      for (const r of d.resolutions ?? [])
        db.prepare(
          "INSERT OR REPLACE INTO tianli_resolution VALUES(?,?,?,?)",
        ).run(r.seq, d.batch, r.text, rev);
      for (const fid of d.consumeFrontiers ?? [])
        db.prepare(
          "UPDATE tianli_frontier SET status='consumed',batch=? WHERE id=? AND status='fired'",
        ).run(d.batch, fid);
      if (d.expansions?.length) {
        // Re-check queued renewal triggers against the post-publish state:
        // retire stale 80% gray-out triggers only when fresh unvisited branches exist,
        // History arriving after export is never covered by this batch.
        const hasFreshGroup = !!db
          .prepare(
            "SELECT 1 FROM local_branch WHERE frontier!='@base' GROUP BY frontier HAVING count(seen)*5<count(*)*4 LIMIT 1",
          )
          .get();
        if (hasFreshGroup)
          db.prepare(
            "UPDATE tianli_frontier SET status='consumed',superseded_by=? WHERE status='fired' AND kind='depletion'",
          ).run(d.batch);
      }
      if (!d.expansions?.length || d.triage.length)
        db.prepare("UPDATE input_cursor SET reviewed=max(reviewed,?)").run(
          payload.through,
        );
      db.prepare(
        "UPDATE tianli_batch SET status='applied',decision=?,decision_hash=? WHERE id=?",
      ).run(JSON.stringify(d), fingerprint, d.batch);
      db.prepare(
        "UPDATE tianli_worker SET batch=NULL,attempt=NULL,deadline=0,last=max(coalesce(last,0),?)",
      ).run(Math.max(0, ...payload.frontiers.map((f) => f.revision)));
      return "applied" as const;
    });
  } catch (e) {
    // Conflicting versions retire the batch so the next export rebuilds it.
    if (
      e instanceof Error &&
      ["stale review", "stale batch"].includes(e.message)
    )
      tx(db, () =>
        db
          .prepare(
            "UPDATE tianli_batch SET status=CASE WHEN lease_until<? THEN 'expired' ELSE 'stale' END WHERE id=? AND digest=? AND status='open'",
          )
          .run(now ?? Date.now(), d.batch, d.digest),
      );
    throw e;
  }
}

// Present speech queued by Tianli at an action boundary, once, only face to face.
export function deliver(
  db: DatabaseSync,
  state: State,
  actor: string,
  revision: number,
) {
  for (const { speaker } of presentAll(state, actor))
    db.prepare(
      "UPDATE tianli_followup SET status='delivered',revision=? WHERE status='waiting' AND speaker=? AND listener=?",
    ).run(revision, speaker.speaker, actor);
}
export function delivered(db: DatabaseSync) {
  return db
    .prepare(
      "SELECT revision,line FROM tianli_followup WHERE status='delivered' ORDER BY revision,rowid",
    )
    .all()
    .map((r) => ({ revision: Number(r.revision), line: String(r.line) }));
}
export function resolutions(db: DatabaseSync) {
  return db
    .prepare(
      "SELECT r.seq,r.revision,r.text,json_extract(i.input,'$.line') AS line FROM tianli_resolution r JOIN interaction i ON i.seq=r.seq ORDER BY r.revision,r.seq",
    )
    .all()
    .map((r) => ({
      seq: Number(r.seq),
      revision: Number(r.revision),
      action: String(r.line),
      text: String(r.text),
    }));
}

export function overview(db: DatabaseSync, now = Date.now()) {
  const modern = typed(db);
  const open = db
    .prepare(
      "SELECT id,from_seq,through_seq,lease_until FROM tianli_batch WHERE status='open'",
    )
    .get();
  const count = (sql: string) => Number(db.prepare(sql).get()!.n);
  return {
    readingReview: reviewQueue(db),
    repairRates: db
      .prepare(
        `WITH events AS (
        SELECT batch,stage,sum(stage<>'天理纠错') OVER(PARTITION BY batch ORDER BY seq) attempt
        FROM build_log WHERE stage IN ('差分建设','完整建设','天理纠错')
      ), attempts AS (
        SELECT max(CASE WHEN stage<>'天理纠错' THEN stage END) stage,
          max(stage='天理纠错') repaired FROM events WHERE attempt>0 GROUP BY batch,attempt
      )
      SELECT stage,count(*) total,sum(repaired) repaired FROM attempts GROUP BY stage`,
      )
      .all(),
    timeline: db
      .prepare(
        "SELECT at,batch,mode,stage,detail FROM build_log ORDER BY seq DESC LIMIT 50",
      )
      .all(),
    working: { capacity, versions: versions(db) },
    triggers: db
      .prepare(
        "SELECT * FROM tianli_frontier ORDER BY revision DESC,rowid DESC LIMIT 30",
      )
      .all(),
    branches: progress(db),
    releases: db
      .prepare(
        "SELECT serial,revision,batch,data FROM world_release ORDER BY serial DESC LIMIT 10",
      )
      .all()
      .map((r) => ({ ...r, data: JSON.parse(String(r.data)) })),
    worker: db.prepare("SELECT batch,deadline,paused FROM tianli_worker").get(),
    pending: items(db, OPEN),
    batch: open
      ? {
          id: String(open.id),
          from: Number(open.from_seq),
          through: Number(open.through_seq),
          expired: Number(open.lease_until) < now,
        }
      : null,
    retired: count(
      "SELECT count(*) AS n FROM tianli_batch WHERE status IN ('expired','stale')",
    ),
    applied: count(
      "SELECT count(*) AS n FROM tianli_batch WHERE status='applied'",
    ),
    followups: {
      waiting: count(
        "SELECT count(*) AS n FROM tianli_followup WHERE status='waiting'",
      ),
      delivered: count(
        "SELECT count(*) AS n FROM tianli_followup WHERE status='delivered'",
      ),
    },
    resolutions: count("SELECT count(*) AS n FROM tianli_resolution"),
    frontiers: {
      fired: count(
        "SELECT count(*) AS n FROM tianli_frontier WHERE status='fired'",
      ),
      consumed: count(
        "SELECT count(*) AS n FROM tianli_frontier WHERE status='consumed'" +
          (modern ? " AND superseded_by IS NULL" : ""),
      ),
      superseded: modern
        ? count(
            "SELECT count(*) AS n FROM tianli_frontier WHERE superseded_by IS NOT NULL",
          )
        : 0,
      active: db
        .prepare(
          "SELECT id,target,note,revision FROM tianli_frontier WHERE status='fired' ORDER BY revision,rowid",
        )
        .all()
        .map((r) => ({
          id: String(r.id),
          target: String(r.target),
          note: String(r.note),
          revision: Number(r.revision),
        })),
    },
    proposals: db
      .prepare(
        "SELECT id,kind,text,evidence FROM tianli_proposal ORDER BY rowid",
      )
      .all()
      .map((r) => ({
        id: String(r.id),
        kind: String(r.kind),
        text: String(r.text),
        evidence: JSON.parse(String(r.evidence)) as number[],
      })),
  };
}
