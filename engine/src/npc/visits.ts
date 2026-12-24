import { DatabaseSync } from "node:sqlite";
import type { State } from "../core/rules.ts";

// A visit contains evidence from exactly one speaker/listener pair.
// Only verbatim text and validated tags survive model extraction.
export function initVisits(db: DatabaseSync) {
  db.exec(`CREATE TABLE npc_turn(seq INTEGER PRIMARY KEY,scope TEXT NOT NULL,said TEXT NOT NULL,reply TEXT NOT NULL,
 kind TEXT NOT NULL,topic TEXT NOT NULL DEFAULT '',refer TEXT NOT NULL DEFAULT '',closed INTEGER,visit INTEGER);
 CREATE INDEX turn_owner ON npc_turn(scope,seq);
 CREATE INDEX turn_focus ON npc_turn(scope,topic,closed);
 CREATE INDEX unsealed ON npc_turn(scope,visit) WHERE visit IS NULL;
 CREATE TABLE npc_visit(last INTEGER PRIMARY KEY,scope TEXT NOT NULL,status TEXT NOT NULL);
 CREATE INDEX pending_visits ON npc_visit(last) WHERE status='pending';
 CREATE INDEX turns_for_visit ON npc_turn(visit,scope);
 CREATE INDEX unresolved_referrals ON npc_turn(seq) WHERE kind='建议' AND closed IS NULL AND refer!='';`);
}
export function hasVisits(db: DatabaseSync) {
  return !!db
    .prepare("SELECT 1 FROM sqlite_master WHERE name='npc_visit'")
    .get();
}
export function noteTurn(
  db: DatabaseSync,
  seq: number,
  scope: string,
  said: string,
  reply: string,
  receipt: boolean,
  scripted = false,
) {
  if (!hasVisits(db)) return;
  const casual =
    /^(你好|您好|多谢|谢谢|早上好|请问怎么称呼)[啊！。？!?]*$/.test(
      said.trim(),
    );
  db.prepare(
    "INSERT INTO npc_turn(seq,scope,said,reply,kind) VALUES(?,?,?,?,?)",
  ).run(
    seq,
    scope,
    said,
    reply,
    receipt
      ? "凭据"
      : scripted || casual || !said || reply === "对方想了想，没有细说。"
        ? "日常"
        : "原话",
  );
  if (receipt) {
    db.prepare(
      "UPDATE npc_turn SET closed=? WHERE scope=? AND kind='待办' AND closed IS NULL AND topic=?",
    ).run(seq, scope, said);
    rebuild(db, scope);
  }
}
// Extractive digest only. Rebuild from active sources, never append an old model summary.
function rebuild(db: DatabaseSync, scope: string) {
  const items = db
    .prepare(
      `SELECT kind,topic FROM npc_turn WHERE scope=? AND closed IS NULL AND topic!=''
 GROUP BY kind,topic ORDER BY max(seq) DESC LIMIT 5`,
    )
    .all(scope);
  const digest = items
    .map((r) => String(r.kind) + "涉及「" + String(r.topic) + "」")
    .join("，");
  db.prepare(
    "UPDATE npc_memory SET summary=? WHERE scope=? AND summary!=?",
  ).run(digest, scope, digest);
}
// Called inside the interaction transaction. A crash never loses the source rows.
export function seal(db: DatabaseSync, end: boolean) {
  if (!hasVisits(db)) return;
  for (const row of db
    .prepare(
      "SELECT scope,max(seq) last FROM npc_turn WHERE visit IS NULL GROUP BY scope HAVING count(*)>=6 OR ?",
    )
    .all(Number(end))) {
    db.prepare("INSERT INTO npc_visit VALUES(?,?,'pending')").run(
      row.last!,
      row.scope!,
    );
    db.prepare(
      "UPDATE npc_turn SET visit=? WHERE scope=? AND visit IS NULL",
    ).run(row.last!, row.scope!);
  }
}
type Turn = { seq: number; said: string; reply: string };
export type Excerpt = Pick<Turn, "said" | "reply">;
export type Tag = {
  index: number;
  kind: "建议" | "待办" | "承诺" | "转述" | "回报" | "印象";
  topic: string;
  refer: string;
};
export type Organizer = (rows: Excerpt[], id: string) => Promise<Tag[] | null>;
export function parseTags(raw: string, rows: Excerpt[]): Tag[] {
  const result = JSON.parse(raw);
  if (!Array.isArray(result) || result.length > rows.length)
    throw Error("invalid memory");
  const seen = new Set<number>();
  return result.map(({ index, kind, topic, refer }) => {
    const r = rows[index];
    if (
      !Number.isInteger(index) ||
      !r ||
      seen.has(index) ||
      !["建议", "待办", "承诺", "转述", "回报", "印象"].includes(kind) ||
      typeof topic !== "string" ||
      topic.trim().length < 2 ||
      topic.length > 16 ||
      !(r.said.includes(topic) || r.reply.includes(topic)) ||
      typeof refer !== "string" ||
      refer.length > 16 ||
      !r.reply.includes(refer) ||
      (kind === "回报" && !r.said.includes(topic)) ||
      (kind === "转述" && !r.said.includes(topic)) ||
      (refer && kind !== "建议")
    )
      throw Error("invalid memory");
    seen.add(index);
    return { index, kind, topic, refer };
  });
}

async function organize(file: string, run: string, model: Organizer) {
  const db = new DatabaseSync(file, { timeout: 5000 });
  try {
    if (!hasVisits(db)) return;
    for (;;) {
      const v = db
        .prepare(
          "SELECT last,scope FROM npc_visit WHERE status='pending' ORDER BY last LIMIT 1",
        )
        .get();
      if (!v) return;
      const last = Number(v.last),
        scope = String(v.scope);
      const rows = db
        .prepare(
          "SELECT seq,said,reply FROM npc_turn WHERE scope=? AND visit=? AND kind='原话' ORDER BY seq",
        )
        .all(scope, last) as Turn[];
      const input = rows.map(({ said, reply }) => ({ said, reply }));
      let tags: Tag[] | null = [];
      if (rows.length)
        try {
          const reply = await model(input, run + ":memory:" + last);
          tags = reply && parseTags(JSON.stringify(reply), input);
        } catch {
          tags = null;
        }
      db.exec("BEGIN IMMEDIATE");
      try {
        const changed = db
          .prepare(
            "UPDATE npc_visit SET status=? WHERE last=? AND status='pending'",
          )
          .run(!rows.length ? "local" : tags ? "done" : "fallback", last);
        if (changed.changes) {
          for (const t of (tags ?? []).sort((a, b) => a.index - b.index)) {
            const seq = rows[t.index]!.seq;
            db.prepare(
              "UPDATE npc_turn SET kind=?,topic=?,refer=? WHERE scope=? AND seq=?",
            ).run(t.kind, t.topic, t.refer, scope, seq);
            // A reported outcome can retire a reminder, never prove payment or performance.
            if (t.kind === "回报")
              db.prepare(
                "UPDATE npc_turn SET closed=? WHERE scope=? AND topic=? AND seq<? AND kind IN ('建议','待办') AND closed IS NULL",
              ).run(seq, scope, t.topic, seq);
          }
          // A transaction may have committed while the model was running.
          db.prepare(
            `UPDATE npc_turn AS t SET closed=(SELECT min(r.seq) FROM npc_turn r
          WHERE r.scope=t.scope AND r.seq>t.seq AND r.kind='凭据' AND r.said=t.topic)
          WHERE t.visit=? AND t.kind='待办' AND t.closed IS NULL`,
          ).run(last);
          if (tags?.length) rebuild(db, scope);
          db.prepare(
            "UPDATE npc_memory SET cursor=max(cursor,?) WHERE scope=?",
          ).run(last, scope);
        }
        db.exec("COMMIT");
      } catch (e) {
        db.exec("ROLLBACK");
        throw e;
      }
    }
  } finally {
    db.close();
  }
}
const pending = new Map<string, Promise<void>>();
export function scheduleVisits(file: string, run: string, model: Organizer) {
  const active = pending.get(file);
  if (active) return active;
  const job = Promise.resolve()
    .then(() => organize(file, run, model))
    .catch(() => {
      console.warn("交往记忆整理中断，下次操作恢复");
    })
    .finally(() => pending.delete(file));
  pending.set(file, job);
  return job;
}
export async function flushVisits(file: string, run: string, model: Organizer) {
  const db = new DatabaseSync(file, { timeout: 5000 });
  try {
    db.exec("BEGIN IMMEDIATE");
    seal(db, true);
    db.exec("COMMIT");
  } finally {
    db.close();
  }
  await scheduleVisits(file, run, model);
}

export function personal(db: DatabaseSync, scope: string, line: string) {
  if (!hasVisits(db)) return {};
  const recent = db
    .prepare(
      "SELECT said,reply,kind FROM npc_turn WHERE scope=? ORDER BY seq DESC LIMIT 6",
    )
    .all(scope)
    .reverse();
  const notes = db
    .prepare(
      `SELECT kind,topic,said,reply FROM npc_turn WHERE scope=? AND closed IS NULL
 AND kind IN ('建议','待办','承诺','转述','回报','印象','凭据')
 ORDER BY (topic!='' AND instr(?,topic)>0) DESC,kind IN ('建议','待办','承诺') DESC,seq DESC LIMIT 4`,
    )
    .all(scope, line);
  const clip = (v: unknown, n: number) =>
    Array.from(String(v)).slice(0, n).join("");
  return {
    recent: recent.map((r) => ({
      对方: r.kind === "凭据" ? "" : clip(r.said, 300),
      我: clip(r.reply, 240),
    })),
    reminders: notes.map((r) => ({
      类别: r.kind,
      主题: r.topic,
      对方原话: r.kind === "凭据" ? "" : clip(r.said, 100),
      我的记录: clip(r.reply, 150),
    })),
  };
}

// Only the desk may see a cross-speaker match. Resolve quoted names and
// place suffixes only when they pick a unique resident in this world.
export function loopEvidence(
  db: DatabaseSync,
  s: State,
  actor: string,
  target: string,
  line: string,
) {
  if (!hasVisits(db) || !s.story || !target) return;
  if (/已经解决|不用再|办好了|已经找到|已经办完/.test(line)) return;
  const people = [s.story, ...(s.story.cast ?? [])].map((p) => {
    const a = s.entities.find((e) => e.kind === "Actor" && e.id === p.speaker);
    if (a?.kind !== "Actor") return;
    const loc = s.entities.find(
      (e) => e.kind === "Location" && e.id === a.location,
    );
    return {
      id: p.speaker,
      name: a.name,
      alias: p.alias,
      place: loc?.kind === "Location" ? loc.name : "",
    };
  });
  function resolve(ref: string) {
    if (ref.length < 2) return;
    const matches = people.filter(
      (p) => p && (p.name === ref || p.alias === ref || p.place.endsWith(ref)),
    );
    return matches.length === 1 ? matches[0]?.id : undefined;
  }
  const leads = db
    .prepare(
      `SELECT t.seq,m.speaker,t.refer,t.topic FROM npc_turn t JOIN npc_memory m USING(scope)
 WHERE m.listener=? AND t.kind='建议' AND t.closed IS NULL AND t.refer!='' AND instr(?,t.topic)>0 ORDER BY t.seq DESC LIMIT 24`,
    )
    .all(actor, line);
  for (const b of leads) {
    if (b.speaker === target || resolve(String(b.refer)) !== target) continue;
    const a = leads.find(
      (x) =>
        x.speaker === target &&
        x.topic === b.topic &&
        Number(x.seq) < Number(b.seq) &&
        resolve(String(x.refer)) === b.speaker,
    );
    if (a)
      return {
        topic: String(a.topic),
        via: String(b.speaker),
        first: Number(a.seq),
        second: Number(b.seq),
      };
  }
}
