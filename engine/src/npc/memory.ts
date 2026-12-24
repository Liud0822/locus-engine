import { hasVisits, noteTurn, personal } from "./visits.ts";
import { isNearDuplicateDemand } from "../tianli/diff.ts";
import type { DatabaseSync } from "node:sqlite";
import { randomUUID } from "node:crypto";
import { Type as T, type Static } from "@sinclair/typebox";
import { Ajv2020 } from "ajv/dist/2020.js";
import { obj, num, tag } from "../contracts/world.ts";
import type { Contracts as C } from "../contracts/index.ts";
import type { State } from "../core/rules.ts";
import { present, speakers } from "../core/story.ts";

const categories = [
  "person",
  "past",
  "shared",
  "knowledge",
  "affairs",
  "nearby",
] as const;
export type Category = (typeof categories)[number];
const short = (maxLength: number) => T.String({ maxLength, pattern: "\\S" });
// Only trusted background editors can supply a reviewed summary.
const page = obj({
  scope: short(64),
  base: num,
  through: num,
  summary: T.String({ maxLength: 150 }),
  entries: T.Array(
    obj({
      category: tag("person", "past", "shared", "knowledge"),
      topic: short(40),
      text: short(300),
      evidence: T.Array(num, { minItems: 1, maxItems: 16 }),
    }),
    { maxItems: 32 },
  ),
});
export const ReviewSchema = page;
export type Review = Static<typeof page>;
const check = new Ajv2020({ strict: true }).compile<Review>(page);

export function initialize(
  db: DatabaseSync,
  story: NonNullable<State["story"]>,
) {
  db.exec(`CREATE TABLE IF NOT EXISTS npc_memory(speaker TEXT,listener TEXT,scope TEXT UNIQUE NOT NULL,cursor INTEGER NOT NULL,summary TEXT NOT NULL,PRIMARY KEY(speaker,listener));
 CREATE TABLE IF NOT EXISTS npc_evidence(seq INTEGER PRIMARY KEY,scope TEXT NOT NULL,topic TEXT NOT NULL,detail TEXT NOT NULL);
 CREATE INDEX IF NOT EXISTS evidence_owner ON npc_evidence(scope,seq);
 CREATE TABLE IF NOT EXISTS npc_recall(scope TEXT NOT NULL,category TEXT NOT NULL,topic TEXT NOT NULL,detail TEXT NOT NULL,sources TEXT NOT NULL,PRIMARY KEY(scope,category,topic));`);
  for (const person of speakers(story))
    db.prepare("INSERT OR IGNORE INTO npc_memory VALUES(?,?,?,0,'')").run(
      person.speaker,
      story.listener,
      randomUUID(),
    );
}
function owner(db: DatabaseSync, speaker: string, listener: string) {
  const row = db
    .prepare("SELECT scope FROM npc_memory WHERE speaker=? AND listener=?")
    .get(speaker, listener);
  if (!row) throw Error("unknown memory owner");
  return String(row.scope);
}

// Only firsthand facts that the speaker may disclose to this listener.
export function remember(
  db: DatabaseSync,
  s: State,
  actor: string,
  r: C["Receipt"],
  speakerId?: string,
) {
  const story = s.story,
    q = r.request;
  if (!story || actor !== story.listener || r.result.status !== "SUCCESS")
    return;
  let person = present(
    s,
    actor,
    q.mode === "STRUCTURED" && q.action === "TALK"
      ? q.parameters.target
      : speakerId,
  )?.speaker.speaker;
  let topic: string, detail: string;
  if (q.mode === "FREE") {
    topic = "交谈";
    detail =
      "对方曾说：" + q.text + "。当时的回应：" + r.result.perception[0]!.text;
  } else
    switch (q.action) {
      case "TALK": {
        const reply = r.result.perception.find((p) => p.type === "AUDITORY");
        if (!reply) return;
        topic = q.parameters.topic === "WORK" ? "工作" : "附近";
        detail = "对方问及" + topic + "，你当时的回答是：" + reply.text;
        break;
      }
      case "BUY":
      case "PICKUP": {
        const { label, quantity } = q.parameters;
        const offer = s.economy?.offers.find(
          (o) => o.recipient === actor && o.label === label,
        );
        if (!offer) return;
        person = offer.holder;
        topic = label;
        detail =
          q.action === "BUY"
            ? "你卖给对方" +
              label +
              "，数量" +
              quantity +
              "，收款" +
              quantity * offer.price +
              "文。"
            : "你归还了对方寄存的" + label + "，数量" + quantity + "。";
        break;
      }
      case "DELIVER": {
        const { label, quantity } = q.parameters;
        const offer = s.economy?.offers.find(
          (o) => o.holder === actor && o.label === label,
        );
        if (!offer) return;
        person = offer.recipient;
        topic = label;
        detail =
          "对方将" +
          label +
          "交给了你，数量" +
          quantity +
          (offer.price ? "，你付了" + quantity * offer.price + "文。" : "。");
        break;
      }
      case "WORK": {
        const job = s.work;
        if (
          job?.employer !== story.speaker ||
          job.worker !== actor ||
          !job.settlement
        )
          return;
        person = job.employer;
        topic = "工作";
        detail =
          "对方为你工作了" +
          job.months +
          "个月，" +
          (job.settlement.paid
            ? "你已支付净工钱" + job.settlement.credited + "文。"
            : "清点不符，尚未结算。");
        break;
      }
      default:
        return;
    }
  if (!person || !speakers(story).some((x) => x.speaker === person)) return;
  const scope = owner(db, person, actor);
  const trade = q.mode === "STRUCTURED" && q.action !== "TALK";
  const factId =
    q.mode === "STRUCTURED" && q.action === "TALK"
      ? q.parameters.factId
      : undefined;
  noteTurn(
    db,
    r.after,
    scope,
    q.mode === "FREE"
      ? q.text
      : trade
        ? topic
        : factId
          ? (speakers(story)
              .find((p) => p.speaker === person)
              ?.facts.find((f) => f.id === factId)?.question ?? "")
          : "",
    trade
      ? detail
      : (r.result.perception.find((p) => p.type === "AUDITORY")?.text ??
          r.result.perception[0]?.text ??
          ""),
    trade,
    q.mode === "STRUCTURED",
  );
  db.prepare("INSERT INTO npc_evidence VALUES(?,?,?,?)").run(
    r.after,
    scope,
    topic,
    detail,
  );
}
function head(db: DatabaseSync, scope?: string) {
  const row = scope
    ? db.prepare("SELECT * FROM npc_memory WHERE scope=?").get(scope)
    : db
        .prepare(
          `SELECT m.* FROM npc_memory m LEFT JOIN npc_evidence e ON e.scope=m.scope AND e.seq>m.cursor ORDER BY e.seq IS NULL,e.seq,m.rowid LIMIT 1`,
        )
        .get();
  if (!row) throw Error("missing memory");
  return {
    speaker: String(row.speaker),
    listener: String(row.listener),
    scope: String(row.scope),
    base: Number(row.cursor),
    summary: String(row.summary),
  };
}
export function batch(db: DatabaseSync, scope?: string) {
  const h = head(db, scope);
  const evidence = db
    .prepare(
      "SELECT seq,topic,detail FROM npc_evidence WHERE scope=? AND seq>? ORDER BY seq LIMIT 32",
    )
    .all(h.scope, h.base);
  return { ...h, through: Number(evidence.at(-1)?.seq ?? h.base), evidence };
}
export function applyReview(db: DatabaseSync, p: Review) {
  if (hasVisits(db)) throw Error("此局人物记忆由交往整理独立维护");
  if (!check(p)) throw Error("invalid review");
  const h = head(db, p.scope);
  if (h.scope !== p.scope || h.base !== p.base || p.through <= p.base)
    throw Error("stale review");
  const allowed = new Set(
    batch(db, p.scope)
      .evidence.map((row) => Number(row.seq))
      .filter((seq) => seq <= p.through),
  );
  if (!allowed.has(p.through)) throw Error("invalid range");
  for (const item of p.entries) {
    if (item.evidence.some((n) => !allowed.has(n)))
      throw Error("invalid evidence");
    db.prepare("INSERT OR REPLACE INTO npc_recall VALUES(?,?,?,?,?)").run(
      p.scope,
      item.category,
      item.topic,
      item.text,
      JSON.stringify(item.evidence),
    );
  }
  db.prepare("UPDATE npc_memory SET cursor=?,summary=? WHERE scope=?").run(
    p.through,
    p.summary,
    p.scope,
  );
}
function bounded(lines: string[], limit = 300) {
  const chosen: string[] = [];
  for (const line of lines)
    if (Array.from([...chosen, line].join("\n")).length <= limit)
      chosen.push(line);
  return chosen.join("\n");
}
export function context(
  db: DatabaseSync,
  state: State,
  actor: string,
  speech: string,
  speakerId?: string,
) {
  const visible = present(state, actor, speakerId);
  if (!visible) throw Error("speaker unavailable");
  const { story, speaker, stocked } = visible;
  const h = head(db, owner(db, speaker.speaker, actor));
  if (!speech.trim() || Array.from(speech).length > 300)
    throw Error("speech outside budget");
  const npc = state.entities.find(
    (e) => e.kind === "Actor" && e.id === speaker.speaker,
  );
  const place =
    npc?.kind === "Actor"
      ? state.cues?.places.find((p) => p.location === npc.location)?.text
      : "";
  const nearby = bounded(
    [
      place ?? "",
      speaker.intro,
      stocked ? (speaker.stockText ?? "") : "",
    ].filter(Boolean),
    300,
  );
  const last = db
    .prepare(
      "SELECT detail FROM npc_evidence WHERE scope=? ORDER BY seq DESC LIMIT 1",
    )
    .get(h.scope);
  const previous = String(last?.detail ?? "")
    .replace(/<tool_call>[\s\S]*?<\/tool_call>/gi, "")
    .slice(-160);
  const summary =
    h.summary ||
    (db.prepare("SELECT 1 FROM npc_evidence WHERE scope=? LIMIT 1").get(h.scope)
      ? "你们交谈过。"
      : "");
  const jobStatus =
    state.work?.employer === speaker.speaker &&
    state.work.worker === actor &&
    state.work.settlement &&
    !state.work.settlement.paid
      ? "这次交接还没有结清。"
      : "";
  const delivered = speaker.facts
    .filter(
      (f) => f.delivered && story.completedDeliveries?.includes(f.delivered),
    )
    .map((f) => f.line);
  const affairs = bounded(
    [visible.deliveryContext ?? "", jobStatus, ...delivered].filter(Boolean),
    150,
  );
  const resident = state.entities.find(
    (e) => e.kind === "Actor" && e.id === speaker.speaker,
  );
  const identity = resident?.kind === "Actor" ? resident.name : undefined;
  const persona = speaker.persona ?? "你是眼前的交谈者，简短自然地说话。";
  const profile =
    identity && story.matters && !persona.startsWith("你叫" + identity)
      ? "你叫" + identity + "，以这个姓名为准，不另取姓名。" + persona
      : persona;
  const affordances = story.matters
    ? (() => {
        const offers = state.economy?.offers ?? [];
        const canSell = offers
          .filter((o) => {
            if (o.holder !== speaker.speaker || o.recipient !== actor)
              return false;
            const item = state.entities.find(
              (e) => e.kind === "Item" && e.id === o.item,
            );
            return (
              item?.kind === "Item" &&
              item.holder === speaker.speaker &&
              item.quantity > 0
            );
          })
          .map((o) => o.label + "(" + o.price + "文)");
        const canReceive = offers
          .filter(
            (o) =>
              o.holder === actor &&
              o.recipient === speaker.speaker &&
              !story.completedDeliveries?.includes(o.item),
          )
          .map((o) => o.label);
        const localFeatures =
          npc?.kind === "Actor"
            ? (state.cues?.features ?? [])
                .filter((f) => f.at === npc.location)
                .map((f) => f.name)
            : [];
        return { canSell, canReceive, localFeatures };
      })()
    : undefined;
  const stallDirective = story.matters
    ? (() => {
        const recentTalks = db
          .prepare(
            "SELECT detail FROM npc_evidence WHERE scope=? AND topic='交谈' ORDER BY seq DESC LIMIT 3",
          )
          .all(h.scope) as { detail: string }[];
        const playerLines: string[] = [];
        const npcReplies: string[] = [];
        for (const row of recentTalks) {
          const m = String(row.detail).match(
            /^对方曾说：([\s\S]*?)。当时的回应：([\s\S]*)$/,
          );
          if (m) {
            playerLines.push(m[1]!);
            npcReplies.push(m[2]!);
          }
        }
        const inputStall =
          playerLines.length >= 1 &&
          isNearDuplicateDemand(speech, playerLines.slice(0, 2));
        const replyStall =
          npcReplies.length >= 2 &&
          isNearDuplicateDemand(npcReplies[0]!, [npcReplies[1]!]);
        return inputStall || replyStall
          ? "【本轮单次指令】双方已在此话题原地打转：严禁复读“我这就念/当面点清/先看再说”等空话，也不要编造具体数字。请直接诚实说明手头没有具体数字或此刻确实办不了，给出唯一可行的去处/转介人，或礼貌收束这段对话。"
          : undefined;
      })()
    : undefined;
  const prompt = {
    profile,
    ...(story.matters
      ? {
          ...personal(db, h.scope, speech),
          previous,
          affordances,
          known: speaker.facts
            .filter((f) => !f.requiresStock || stocked)
            .filter(
              (f) =>
                !f.delivered ||
                story.completedDeliveries?.includes(f.delivered),
            )
            .map((f) => f.line),
        }
      : {}),
    summary,
    scene: bounded([affairs, nearby].filter(Boolean), 460),
    speech,
  };
  // Bind lookups to this run and revision. Never expose SQL, IDs or other actors' records.
  function recall(kind: Category, query: string) {
    if (
      !categories.includes(kind) ||
      !query.trim() ||
      Array.from(query).length > 40
    )
      throw Error("invalid recall");
    if (
      (!hasVisits(db) && head(db, h.scope).base !== h.base) ||
      Number(
        db.prepare("SELECT coalesce(max(revision),0) AS n FROM journal").get()
          ?.n,
      ) !== state.revision
    )
      throw Error("context expired");
    if (kind === "affairs") return affairs;
    if (kind === "nearby")
      return bounded([nearby, previous].filter(Boolean), 460);
    const entries = db
      .prepare(
        "SELECT detail FROM npc_recall WHERE scope=? AND category=? AND (instr(topic,?) OR instr(detail,?)) ORDER BY rowid DESC LIMIT 6",
      )
      .all(h.scope, kind, query, query);
    const fresh =
      kind === "shared" || kind === "past"
        ? db
            .prepare(
              "SELECT detail FROM npc_evidence WHERE scope=? AND seq>? AND (instr(topic,?) OR instr(detail,?)) ORDER BY seq DESC LIMIT 6",
            )
            .all(h.scope, hasVisits(db) ? 0 : h.base, query, query)
        : [];
    return bounded([...fresh, ...entries].map((row) => String(row.detail)));
  }
  return {
    prompt,
    recall,
    ...(stallDirective ? { directive: stallDirective } : {}),
  };
}
