import { hasVisits, initVisits, seal, loopEvidence } from "../npc/visits.ts";
import { initEcho } from "../tianli/echo.ts";
import { suggestions } from "../alpha/offers.ts";
import { enqueueDesk } from "../tianli/construction.ts";
import { restore } from "../tianli/world.ts";
import { extras, consume, archive } from "../tianli/branches.ts";
import { inbox, acknowledge } from "../npc/inbox.ts";
import {
  initialize as initializeTianli,
  ensureKinds,
  exportBatch,
  applyDecision,
  deliver,
  delivered,
  resolutions,
  fireFrontiers,
  overview,
} from "../tianli/batch.ts";
import {
  familiar,
  neutral,
  localAnswer,
  type Speech,
} from "../npc/dialogue.ts";
import { present } from "../core/story.ts";
import { randomUUID } from "node:crypto";
import { choices, type Cursor } from "../alpha/choices.ts";
import { command } from "../local/http.ts";
import {
  initialize,
  remember,
  batch,
  applyReview,
  context,
  type Review,
} from "../npc/memory.ts";
import { turn as priorTurn } from "../core/legacy-turn.ts";
import { checkWork } from "../core/work.ts";
import { turn } from "../core/turn.ts";
import { DatabaseSync } from "node:sqlite";
import { createHash } from "node:crypto";
import { isDeepStrictEqual } from "node:util";
import { valid, type Contracts as C } from "../contracts/index.ts";
import { type Plan, type State, evaluate, index } from "../core/rules.ts";

const engine = "phase2-v1";
function json(value: unknown) {
  return JSON.stringify(value);
}
function parse<T>(value: unknown): T {
  if (typeof value !== "string") throw Error("missing record");
  return JSON.parse(value);
}
function legacy(state: State, plan: Plan) {
  const next = evaluate(state, plan);
  return {
    state: next.state,
    status: next.passed ? ("SUCCESS" as const) : ("FAILED" as const),
    events: [],
    perception: [],
  };
}
function spoken(input: State, text: string) {
  const state = structuredClone(input);
  state.revision++;
  state.story!.meetings++;
  return {
    state,
    events: [],
    elapsedSeconds: 0,
    status: "SUCCESS" as const,
    perception: [{ type: "AUDITORY" as const, text }],
  };
}
function settle(
  state: State,
  actor: string,
  request: C["Request"],
  plan: Plan | null,
  replayEngine?: string,
  quote?: string,
) {
  const { world, ref } = index(state);
  if (
    plan &&
    (state.work || state.entities.some((e) => e.kind === "Event" && e.local))
  )
    throw Error("legacy plan cannot run on local events");
  ref(actor, "Actor");
  if (
    !valid("Request", request) ||
    (request.mode === "FREE" && (!quote || !present(state, actor)))
  )
    throw Error("invalid request");
  if (
    plan !== null &&
    (request.mode !== "STRUCTURED" ||
      request.action !== "WAIT" ||
      plan.rule !== "test-wait" ||
      plan.changes.length !== 1 ||
      plan.changes[0]?.op !== "ADVANCE" ||
      plan.changes[0].seconds !== request.parameters.seconds)
  )
    throw Error("unsupported");
  if (request.expectedRevision !== state.revision) throw Error("stale");
  const previous = state.economy ? "phase4-v1" : "phase3-v1";
  const version =
    replayEngine ??
    (plan !== null ? engine : state.story ? "alpha-0.2" : "phase45-v1");
  if ((version === "alpha-0.2" || version === "alpha-0.1") !== !!state.story)
    throw Error("incompatible story");
  if (
    version !== "alpha-0.2" &&
    version !== "alpha-0.1" &&
    version !== engine &&
    version !== "phase45-v1" &&
    version !== previous
  )
    throw Error("unknown replay engine");
  if ((version === engine) !== (plan !== null))
    throw Error("missing legacy plan");
  const next =
    request.mode === "FREE"
      ? spoken(state, quote!)
      : plan
        ? legacy(state, plan)
        : version === previous
          ? priorTurn(state, actor, request)
          : turn(state, actor, request);
  const after = index(next.state).world;
  const elapsedSeconds =
    "elapsedSeconds" in next
      ? next.elapsedSeconds
      : after.clock! - world.clock!;
  if (typeof elapsedSeconds !== "number") throw Error("invalid timing");
  const receipt: C["Receipt"] = {
    request,
    engine: version,
    canon: world.canon,
    seed: world.seed,
    fingerprint: createHash("sha256").update(json(request)).digest("hex"),
    before: state.revision,
    after: next.state.revision,
    versions: {
      content: world.contentVersion,
      rules: world.ruleVersion,
      graph: 0,
      impression: 0,
    },
    events: next.events,
    decision: {
      rules: [
        plan?.rule ??
          (request.mode === "FREE" ? "speech" : request.action.toLowerCase()),
      ],
    },
    published: false,
    result: {
      version: request.version,
      requestId: request.requestId,
      revision: next.state.revision,
      status: next.status,
      elapsedSeconds,
      perception: next.perception,
    },
  };
  if (!valid("Receipt", receipt)) throw Error("invalid receipt");
  return { state: next.state, receipt };
}

// One local database per isolated instance. No public action dispatcher.
export class Ledger {
  private db: DatabaseSync;
  constructor(
    path: string,
    initial: C["Entity"][],
    cues?: State["cues"],
    economy?: State["economy"],
    work?: State["work"],
    story?: State["story"],
    mode: "create" | "resume" | "readonly" = "create",
  ) {
    if (work) checkWork(work);
    const state = {
      ...(work ? { work } : {}),
      ...(story ? { story } : {}),
      ...(economy ? { economy } : {}),
      ...(cues ? { cues } : {}),
      revision: 0,
      entities: initial,
      contacts: [],
    };
    index(state);
    this.db = new DatabaseSync(path, {
      readOnly: mode === "readonly",
      timeout: 5000,
    });
    try {
      const data = json(state);
      if (mode === "create") {
        if (story) {
          initialize(this.db, story);
          initializeTianli(this.db);
          if (story.matters && process.env.LOCUS_ECHO === "1")
            initEcho(this.db);
          this.db
            .exec(`CREATE TABLE IF NOT EXISTS panel(singleton INTEGER PRIMARY KEY CHECK(singleton=1),panel TEXT,page INTEGER,generation TEXT,speaker TEXT);
 CREATE TABLE IF NOT EXISTS input_cursor(singleton INTEGER PRIMARY KEY CHECK(singleton=1),reviewed INTEGER NOT NULL); INSERT OR IGNORE INTO input_cursor VALUES(1,0);
 CREATE TABLE IF NOT EXISTS interaction(seq INTEGER PRIMARY KEY AUTOINCREMENT,id TEXT UNIQUE NOT NULL,input TEXT NOT NULL,outcome TEXT NOT NULL);`);
          this.db
            .prepare(
              "INSERT OR IGNORE INTO panel(singleton,panel,page,generation) VALUES(1,'scene',0,?)",
            )
            .run(randomUUID());
        }
        this.db
          .exec(`CREATE TABLE IF NOT EXISTS snapshot(singleton INTEGER PRIMARY KEY CHECK(singleton=1),origin TEXT NOT NULL,current TEXT NOT NULL);
 CREATE TABLE IF NOT EXISTS journal(revision INTEGER PRIMARY KEY, actor TEXT NOT NULL, request_id TEXT NOT NULL, plan TEXT NOT NULL, receipt TEXT NOT NULL, UNIQUE(actor,request_id));`);

        this.db
          .prepare("INSERT OR IGNORE INTO snapshot VALUES(1,?,?)")
          .run(data, data);
      }
      const origin = this.db
        .prepare("SELECT origin FROM snapshot")
        .get()?.origin;
      if (origin !== data) {
        // Experimental saves may have extra trail metadata. Replay their stored seed.
        const legacy = parse<State>(origin);
        for (const place of legacy.cues?.places ?? []) delete place.trail;
        if (mode === "create" || data !== json(legacy))
          throw Error("baseline mismatch");
      }
      const hasSpeaker = () =>
        this.db
          .prepare("PRAGMA table_info(panel)")
          .all()
          .some((c) => c.name === "speaker");
      if (story && mode !== "readonly" && !hasSpeaker())
        this.transaction("BEGIN IMMEDIATE", () => {
          if (hasSpeaker()) return;
          this.db.exec("ALTER TABLE panel ADD COLUMN speaker TEXT");
          // Old saves had one resident per location. Bind before another can move in.
          const target = present(this.read(), story.listener)?.speaker.speaker;
          if (target)
            this.db
              .prepare(
                "UPDATE panel SET speaker=? WHERE panel IN ('talk','trade')",
              )
              .run(target);
        });
      if (story && mode === "resume") ensureKinds(this.db);
    } catch (err) {
      this.close();
      throw err;
    }
  }
  close() {
    this.db.close();
  }
  visitWork() {
    if (!hasVisits(this.db)) return;
    return {
      pending: !!this.db
        .prepare("SELECT 1 FROM npc_visit WHERE status='pending' LIMIT 1")
        .get(),
      unsealed: !!this.db
        .prepare("SELECT 1 FROM npc_turn WHERE visit IS NULL LIMIT 1")
        .get(),
    };
  }
  enableVisits() {
    initVisits(this.db);
  }
  loop(actor: string, target: string, line: string) {
    return loopEvidence(this.db, this.read(), actor, target, line);
  }
  npcContext(actor: string, speech: string) {
    return context(
      this.db,
      this.read(),
      actor,
      speech,
      this.cursor().speaker ?? undefined,
    );
  }
  reviewBatch() {
    return this.transaction("BEGIN", () => batch(this.db));
  }
  saveReview(review: Review) {
    this.transaction("BEGIN IMMEDIATE", () => applyReview(this.db, review));
  }
  publishedQuestions() {
    if (
      !this.db
        .prepare(
          "select 1 from sqlite_master where type='table' and name='local_branch'",
        )
        .get()
    )
      return [];
    return this.db
      .prepare("select speaker,seen from local_branch where frontier!='@base'")
      .all()
      .map((r) => ({ speaker: String(r.speaker), seen: r.seen != null }));
  }
  history() {
    return this.db
      .prepare("SELECT receipt FROM journal ORDER BY revision")
      .all()
      .map((row) => parse<C["Receipt"]>(row.receipt));
  }
  read() {
    return parse<State>(
      this.db.prepare("SELECT current FROM snapshot").get()?.current,
    );
  }
  cursor() {
    const c = this.db.prepare("SELECT * FROM panel").get();
    if (!c) throw Error("no session");
    return c as Cursor;
  }
  exploration() {
    if (
      !this.db
        .prepare("SELECT 1 FROM sqlite_master WHERE name='exploration_note'")
        .get()
    )
      return [];
    return this.db
      .prepare(
        `SELECT f.target,n.line,n.published,
      EXISTS(SELECT 1 FROM local_branch b WHERE b.frontier=n.frontier AND b.seen IS NOT NULL) touched
      FROM exploration_note n JOIN tianli_frontier f ON f.id=n.frontier
      ORDER BY n.published DESC,n.rowid DESC`,
      )
      .all();
  }
  notes() {
    if (
      !this.db
        .prepare("SELECT 1 FROM sqlite_master WHERE name='npc_offer'")
        .get()
    )
      return [];
    return this.db
      .prepare(
        "select revision,source,label,place from npc_offer order by revision desc",
      )
      .all()
      .map((r) => ({
        revision: Number(r.revision),
        source: String(r.source),
        label: String(r.label),
        place: String(r.place),
      }));
  }
  private options(
    state: State,
    actor: string,
    cursor: Cursor,
    fullMenu = false,
  ) {
    const row =
      cursor.panel === "talk" &&
      this.db
        .prepare("select 1 from sqlite_master where name='npc_offer'")
        .get()
        ? this.db
            .prepare(
              "select label from npc_offer where generation=? and revision=?",
            )
            .get(cursor.generation, state.revision)
        : null;
    const proposal = row
      ? suggestions(state, actor, cursor.speaker).find(
          (c) => c.label === row.label,
        )
      : undefined;
    if (row && !proposal) throw Error("stale");
    return choices(
      state,
      actor,
      cursor,
      cursor.panel === "talk"
        ? extras(this.db, state, actor, cursor.speaker)
        : [],
      fullMenu,
      proposal,
    );
  }
  menu(actor: string, fullMenu = false) {
    const cursor = this.cursor();
    const items = this.options(this.read(), actor, cursor, fullMenu);
    return {
      generation: cursor.generation,
      conversation: cursor.panel === "talk",
      options: items.map((o) => o.label),
      reviews: items.map((o) => (o.branch?.seen ? o.branch.answer : null)),
    };
  }
  visibleQuestion(actor: string, input: Speech, fullMenu: boolean) {
    const cursor = this.cursor(),
      state = this.read();
    if (
      cursor.panel !== "talk" ||
      cursor.generation !== input.generation ||
      state.revision !== input.revision
    )
      throw Error("stale");
    const matches = this.options(state, actor, cursor, fullMenu).filter(
      (o) => o.label === input.line.trim(),
    );
    const item = matches[0];
    if (matches.length !== 1 || !item) return;
    if (item.branch && !item.branch.seen && item.label === item.branch.question)
      return item;
    return item.factId && item.line ? item : undefined;
  }
  speech(actor: string, input: Speech) {
    if (
      this.db
        .prepare("SELECT 1 FROM interaction WHERE id=?")
        .get(input.requestId)
    )
      return;
    const cursor = this.cursor();
    if (
      cursor.panel !== "talk" ||
      cursor.generation !== input.generation ||
      this.read().revision !== input.revision
    )
      throw Error("stale");
    return this.npcContext(actor, input.line);
  }
  // Alpha 0.3 asynchronous Tianli. Backend operator only; never part of a View.
  tianliBatch(now?: number, lease?: number) {
    return exportBatch(this.db, now, lease);
  }
  tianliApply(decision: unknown, now?: number) {
    return applyDecision(this.db, decision, now);
  }
  scheduleReview() {
    if (process.env.LOCUS_GATE === "1") return;
    const s = this.read();
    const last = Number(
      this.db.prepare("SELECT max(revision) AS n FROM tianli_frontier").get()
        ?.n ?? 0,
    );
    if (s.revision - last < 12 || this.hasFrontier()) return;
    const r = this.db
      .prepare(
        "SELECT speaker FROM npc_evidence JOIN npc_memory USING(scope) WHERE seq>? ORDER BY seq DESC LIMIT 1",
      )
      .get(last);
    if (r)
      this.db
        .prepare(
          "INSERT OR IGNORE INTO tianli_frontier(id,target,note,revision,status,batch,kind) VALUES(?,?,?,?,'fired',NULL,'history')",
        )
        .run(
          "renew-" + s.revision + "-history",
          String(r.speaker),
          "近期交互整理，依据自由输入和未完成探索补全社会关系与路线。",
          s.revision,
        );
  }
  hasFrontier() {
    return !!this.db
      .prepare("SELECT 1 FROM tianli_frontier WHERE status='fired' LIMIT 1")
      .get();
  }
  tianliStatus(now?: number) {
    return overview(this.db, now);
  }
  followups() {
    return delivered(this.db);
  }
  resolutions() {
    return resolutions(this.db);
  }
  reviewInputs() {
    return inbox(this.db).rows;
  }
  nextReview() {
    return inbox(this.db);
  }
  markReviewed(token: string) {
    acknowledge(this.db, token);
  }
  interact(
    actor: string,
    input:
      | Speech
      | {
          op: "act";
          generation?: string | undefined;
          line: string;
          revision: number;
          requestId: string;
        }
      | {
          op: "pick";
          generation: string;
          ordinal: number;
          revision: number;
          requestId: string;
        },
    quote?: string,
    fullMenu = false,
    offer?: string,
  ) {
    return this.transaction("BEGIN IMMEDIATE", () => {
      const old = this.db
        .prepare("SELECT input,outcome FROM interaction WHERE id=?")
        .get(input.requestId);
      if (old) {
        if (!isDeepStrictEqual(parse(old.input), input))
          throw Error("request conflict");
        return String(old.outcome);
      }
      const state = this.read(),
        cursor = this.cursor();
      if (state.revision !== input.revision || state.story?.listener !== actor)
        throw Error("stale");
      if (
        input.op === "act" &&
        input.generation !== undefined &&
        (input.generation !== cursor.generation || cursor.panel !== "talk")
      )
        throw Error("stale");
      if (
        offer &&
        (input.op === "pick" ||
          cursor.panel !== "talk" ||
          input.generation !== cursor.generation ||
          !suggestions(state, actor, cursor.speaker, input.line).some(
            (o) => o.label === offer,
          ))
      )
        throw Error("stale");
      let speaker = cursor.speaker ?? undefined;
      let paging = false;
      let trailLabel: string | undefined;
      let factId: string | undefined;
      let extension: ReturnType<typeof extras>[number]["branch"] | undefined;
      let line: string | undefined,
        panel: Cursor["panel"] = "scene",
        page = 0;
      if (input.op === "pick") {
        if (cursor.generation !== input.generation) throw Error("stale");
        const selected = this.options(state, actor, cursor, fullMenu)[
          input.ordinal - 1
        ];
        if (!selected) throw Error("stale");
        if (selected.trail) {
          trailLabel = selected.label;
          const pending = this.db
            .prepare(
              "SELECT 1 FROM tianli_frontier WHERE kind='desk' AND target=? AND status='fired'",
            )
            .get(selected.trail);
          if (!pending)
            enqueueDesk(
              this.db,
              selected.trail,
              "待核实需求：" +
                selected.label +
                "。前台判断：沿指定出口探路，从 target 新建通向下一处落脚点的路；不要代替玩家移动。",
              true,
              undefined,
              selected.label,
            );
        }
        factId = selected.factId;
        extension = selected.branch;
        line = extension?.question ?? selected.line;
        speaker = selected.speaker ?? speaker;
        panel = selected.panel;
        paging = selected.page !== undefined;
        page = selected.page ?? 0;
      } else if (input.op === "say") {
        const question = this.visibleQuestion(actor, input, fullMenu);
        factId = question?.factId;
        extension = question?.branch;
        line = extension?.question ?? question?.line ?? input.line;
        panel = "talk";
      } else line = input.line;
      let outcome = "NAV";
      if (line) {
        let request: C["Request"];
        if (extension) {
          if (extension.seen) {
            this.db
              .prepare(
                "INSERT INTO interaction(id,input,outcome) VALUES(?,?,?)",
              )
              .run(input.requestId, json(input), "REVIEW");
            return "REVIEW";
          }
          request = {
            mode: "FREE",
            version: "1.3",
            requestId: input.requestId,
            expectedRevision: state.revision,
            text: extension.question,
          };
          quote = extension.answer;
        } else if (offer) {
          panel = "talk";
          request = {
            mode: "FREE",
            version: "1.3",
            requestId: input.requestId,
            expectedRevision: state.revision,
            text: line,
          };
        } else if (input.op === "say" && !factId) {
          const memory = this.speech(actor, input);
          if (!memory) throw Error("stale");
          panel = "talk";
          const topic = familiar(line);
          const active = present(state, actor, speaker);
          request = topic
            ? command(
                "交谈 " +
                  (active?.speaker.alias ?? state.story.alias) +
                  " " +
                  topic,
                state.revision,
              )
            : {
                mode: "FREE",
                version: "1.3",
                requestId: input.requestId,
                expectedRevision: state.revision,
                text: line,
              };
          quote = localAnswer(memory) ?? quote ?? neutral;
        } else request = command(line, state.revision);
        if (
          trailLabel &&
          request.mode === "STRUCTURED" &&
          request.action === "OBSERVE"
        )
          request.parameters.focus = trailLabel;
        if (
          factId &&
          request.mode === "STRUCTURED" &&
          request.action === "TALK"
        )
          request.parameters.factId = factId;
        request.requestId = input.requestId;
        if (!valid("Request", request)) throw Error("invalid request");
        if (
          state.story?.matters &&
          input.op === "act" &&
          !offer &&
          (cursor.panel === "talk" || cursor.panel === "trade") &&
          request.mode === "STRUCTURED" &&
          ["MOVE", "TALK", "BUY", "DELIVER", "PICKUP"].includes(request.action)
        )
          throw Error("conversation action");
        if (
          request.mode === "FREE" &&
          input.op !== "say" &&
          !extension &&
          !offer
        ) {
          this.db
            .prepare("INSERT INTO interaction(id,input,outcome) VALUES(?,?,?)")
            .run(input.requestId, json(input), "UNSUPPORTED");
          return "UNSUPPORTED";
        }
        outcome = this.commit(actor, request, null, quote, speaker).result
          .status;
        if (extension && outcome === "SUCCESS")
          consume(this.db, extension.n, state.revision + 1);
        if (outcome === "INTERRUPTED") panel = "scene";
      }
      seal(this.db, panel === "scene" || panel === "trade");
      const generation = randomUUID();
      if (
        paging &&
        this.db
          .prepare("select 1 from sqlite_master where name='npc_offer'")
          .get()
      ) {
        this.db
          .prepare("update npc_offer set generation=? where generation=?")
          .run(generation, cursor.generation);
      }
      if (offer && outcome === "SUCCESS") {
        const v = present(state, actor, speaker)!;
        const me = state.entities.find(
          (e) => e.kind === "Actor" && e.id === actor,
        );
        const place = state.entities.find(
          (e) =>
            e.kind === "Location" &&
            me?.kind === "Actor" &&
            e.id === me.location,
        );
        this.db.exec(
          "create table if not exists npc_offer(revision integer primary key,generation text unique,source text,place text,label text)",
        );
        this.db
          .prepare("insert into npc_offer values(?,?,?,?,?)")
          .run(
            state.revision + 1,
            generation,
            v.name ?? v.speaker.alias,
            place?.kind === "Location" ? place.name : "",
            offer,
          );
      }
      this.db
        .prepare("UPDATE panel SET panel=?,page=?,generation=?,speaker=?")
        .run(
          panel,
          page,
          generation,
          panel === "talk" || panel === "trade" ? (speaker ?? null) : null,
        );
      this.db
        .prepare("INSERT INTO interaction(id,input,outcome) VALUES(?,?,?)")
        .run(input.requestId, json(input), outcome);
      return outcome;
    });
  }
  commit(
    actor: string,
    request: C["Request"],
    plan: Plan | null = null,
    quote?: string,
    speaker?: string,
  ) {
    if (!valid("Request", request)) throw Error("invalid request");
    return this.transaction("BEGIN IMMEDIATE", () => {
      const old = this.db
        .prepare("SELECT receipt FROM journal WHERE actor=? AND request_id=?")
        .get(actor, request.requestId);
      if (old) {
        const receipt = parse<C["Receipt"]>(old.receipt);
        if (!isDeepStrictEqual(receipt.request, request))
          throw Error("request conflict");
        return receipt;
      }
      const last = this.db
        .prepare("SELECT receipt FROM journal ORDER BY revision DESC LIMIT 1")
        .get();
      if (
        last &&
        parse<C["Receipt"]>(last.receipt).engine !==
          (plan ? engine : this.read().story ? "alpha-0.2" : "phase45-v1")
      )
        throw Error("new baseline required");
      const before = this.read();
      const { state, receipt } = settle(
        before,
        actor,
        request,
        plan,
        undefined,
        quote,
      );
      this.db
        .prepare("UPDATE snapshot SET current=? WHERE singleton=1")
        .run(json(state));
      this.db
        .prepare("INSERT INTO journal VALUES(?,?,?,?,?)")
        .run(
          state.revision,
          actor,
          request.requestId,
          json(plan),
          json(receipt),
        );
      if (state.story) {
        if (state.story.said.length > (before.story?.said.length ?? 0)) {
          const reply = receipt.result.perception.find(
            (p) => p.type === "AUDITORY",
          );
          if (reply)
            archive(
              this.db,
              state,
              actor,
              state.story.said.at(-1)!,
              reply.text,
            );
        }
        remember(this.db, state, actor, receipt, speaker);
        deliver(this.db, state, actor, state.revision);
        fireFrontiers(this.db, state, actor, receipt);
      }
      return receipt;
    });
  }
  replay() {
    return this.transaction("BEGIN", () => {
      let state = parse<State>(
        this.db.prepare("SELECT origin FROM snapshot").get()?.origin,
      );
      if (state.story) restore(this.db, state);
      for (const row of this.db
        .prepare("SELECT * FROM journal ORDER BY revision")
        .iterate()) {
        const saved = parse<C["Receipt"]>(row.receipt);
        const next = settle(
          state,
          String(row.actor),
          saved.request,
          parse<Plan | null>(row.plan),
          saved.engine,
          saved.request.mode === "FREE"
            ? saved.result.perception[0]?.text
            : undefined,
        );
        if (
          row.revision !== next.state.revision ||
          row.request_id !== saved.request.requestId ||
          !isDeepStrictEqual(saved, next.receipt)
        )
          throw Error("receipt mismatch");
        state = next.state;
        if (state.story) restore(this.db, state);
      }
      if (!isDeepStrictEqual(state, this.read())) throw Error("state mismatch");
      return state;
    });
  }
  private transaction<T>(begin: string, work: () => T) {
    if (this.db.isTransaction) return work();
    this.db.exec(begin);
    try {
      const value = work();
      this.db.exec("COMMIT");
      return value;
    } catch (err) {
      if (this.db.isTransaction) this.db.exec("ROLLBACK");
      throw err;
    }
  }
}
