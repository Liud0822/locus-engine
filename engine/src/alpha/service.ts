import {
  flushVisits,
  scheduleVisits,
  type loopEvidence,
} from "../npc/visits.ts";
import { suggestions, invitation } from "./offers.ts";
import { progress } from "./progress.ts";
import { browse } from "../tianli/atlas.ts";
import {
  type Voice,
  localAnswer,
  familiar,
  neutral,
  gap,
} from "../npc/dialogue.ts";
import { createServer } from "node:http";
import { randomUUID } from "node:crypto";
import { join } from "node:path";
import {
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  renameSync,
  writeFileSync,
  statSync,
} from "node:fs";
import { Type as T, type Static } from "@sinclair/typebox";
import { Ajv2020 } from "ajv/dist/2020.js";
import { obj, num, id } from "../contracts/world.ts";
import { valid } from "../contracts/index.ts";
import { command } from "../local/http.ts";
import { describe, present, available } from "../core/story.ts";
import { index } from "../core/rules.ts";
import { type SceneData, loadScene, openLedger } from "./scene.ts";
import type { Ledger } from "../storage/ledger.ts";

const run = T.String({ pattern: "^[a-f0-9-]{36}$" });
const wire = (maximum: number) =>
  T.Union([
    obj({
      op: T.Literal("say"),
      run,
      generation: run,
      requestId: id,
      revision: num,
      line: T.String({ maxLength: 300, pattern: "\\S" }),
    }),
    obj({
      op: T.Literal("pick"),
      run,
      requestId: id,
      revision: num,
      generation: run,
      ordinal: T.Integer({ minimum: 1, maximum }),
    }),
    obj({ op: T.Literal("list") }),
    obj({
      op: T.Literal("atlas"),
      run,
      query: T.String({ maxLength: 80 }),
      offset: T.Integer({ minimum: 0, maximum: 1000000 }),
    }),
    obj({
      op: T.Literal("new"),
      version: id,
      profile: T.String({ minLength: 1, maxLength: 80 }),
    }),
    obj({ op: T.Literal("read"), run }),
    obj({ op: T.Literal("note"), run, note: T.String({ maxLength: 4000 }) }),
    obj({
      op: T.Literal("act"),
      generation: T.Optional(run),
      run,
      requestId: id,
      revision: num,
      line: T.String({ maxLength: 500, pattern: "\\S" }),
    }),
  ]);
const Wire = wire(6);
export type WireRequest = Static<typeof Wire>;
const check = new Ajv2020({ strict: true }).compile<WireRequest>(Wire);
const checkFull = new Ajv2020({ strict: true }).compile<WireRequest>(
  wire(Number.MAX_SAFE_INTEGER),
);
export const release = "alpha-0.5-dev.5";
type Role = "web" | "cli" | "observer";
type Meta = {
  release: string;
  commit: string;
  owner: Role;
  actor: string;
  scene: SceneData;
  created: string;
};
export type Settings = {
  fullMenu?: boolean;
  buildMode?: "demo" | "codex" | "antigravity" | "deepseek";
  build?: ReturnType<typeof import("../tianli/build.ts").builder>;
  voice?: Voice;
  root: string;
  worlds: string;
  commit: string;
  tokens: Record<Role, string>;
};
export function atomic(path: string, data: string) {
  const tmp = path + "." + randomUUID();
  writeFileSync(tmp, data, { flag: "wx", mode: 0o600, flush: true });
  renameSync(tmp, path);
}
class Problem extends Error {
  code: number;
  constructor(code: number, message: string) {
    super(message);
    this.code = code;
  }
}
class UnhandledAction extends Problem {
  scene = "";
}
function view(db: Ledger, actor: string) {
  const state = db.read(),
    story = state.story!;
  const person = index(state).ref(actor, "Actor");
  const place = state.cues!.places.find((p) => p.location === person.location);
  const account = state.economy!.accounts.find((a) => a.actor === actor)!;
  const bag = state.entities
    .filter((e) => e.kind === "Item")
    .filter((e) => e.holder === actor)
    .map((e) => ({
      name: story.labels.find((l) => l.type === e.type)?.label ?? "物件",
      quantity: e.quantity,
      borrowed: e.owner !== actor,
    }));
  const scene = state.transit?.some((t) => t.actor === actor)
    ? "你还在路上。"
    : describe(state, actor, place?.text ?? "你环顾四周。");
  const later = db.followups();
  const resolved = db.resolutions();
  const questions = new Map(
    [story, ...(story.cast ?? [])].flatMap((p) =>
      p.facts.map((f) => [f.id, f.question] as const),
    ),
  );
  const history = db.history().flatMap((r) => [
    {
      action:
        r.request.mode === "STRUCTURED" &&
        r.request.action === "TALK" &&
        r.request.parameters.factId
          ? (questions.get(r.request.parameters.factId) ?? summary(r.request))
          : summary(r.request),
      lines: [
        ...r.result.perception.map((p) => p.text),
        ...later.filter((f) => f.revision === r.after).map((f) => f.line),
      ],
    },
    ...resolved
      .filter((x) => x.revision === r.after)
      .map((x) => ({ action: x.action, lines: [x.text] })),
  ]);
  for (const x of resolved.filter((x) => x.revision === 0))
    history.unshift({ action: x.action, lines: [x.text] });
  return {
    name: person.name,
    scene,
    bag,
    coins: account.coins,
    exploration: db.exploration().map((n) => {
      const entity = state.entities.find((e) => e.id === n.target);
      const who = entity && "name" in entity ? entity.name : "探路";
      return {
        update: Number(n.published),
        text:
          (n.touched ? "已追问" : n.published ? "有新进展" : "待探究") +
          " · " +
          who +
          " · " +
          String(n.line),
      };
    }),
    notebook: db
      .notes()
      .map((n) => n.place + " · " + n.source + "曾提议：" + n.label),
    history,
  };
}
function summary(req: import("../contracts/index.ts").Contracts["Request"]) {
  if (req.mode === "FREE") return "你说：“" + req.text + "”";

  switch (req.action) {
    case "MOVE":
      return "前往 " + req.parameters.destination;
    case "TALK":
      return (
        "交谈 " +
        req.parameters.target +
        (req.parameters.topic === "WORK" ? " · 工作" : " · 附近")
      );
    case "BUY":
    case "PICKUP":
    case "DELIVER":
      return (
        (req.action === "BUY"
          ? "购买 "
          : req.action === "PICKUP"
            ? "取回 "
            : "交付 ") +
        req.parameters.label +
        " × " +
        req.parameters.quantity
      );
    case "WORK":
      return "打工 " + req.parameters.months + " 个月";
    case "WAIT":
      return "等待 " + req.parameters.seconds + " 秒";
    default:
      return req.action === "OBSERVE" && req.parameters.focus
        ? "查看 " + req.parameters.focus
        : "观察";
  }
}
const admitted = Symbol("screened input");
const interactive = (scene: SceneData) =>
  scene.version === "zhedu-v1" || !!scene.story.matters;
export function game(settings: Settings, touched?: Map<string, string>) {
  const { root, worlds, commit } = settings;
  const sessions = join(root, "runs");
  mkdirSync(sessions, { recursive: true, mode: 0o700 });
  const metadata = (key: string): Meta =>
    JSON.parse(readFileSync(join(sessions, key, "session.json"), "utf8"));
  const allowed = (role: Role, m: Meta) =>
    role === "observer" || m.owner === role;
  const compatible = (m: Meta) => m.release === release && m.commit === commit;
  return (
    role: Role,
    input: unknown,
    quote?: string,
    permit?: symbol,
    offer?: string,
  ) => {
    const validate = settings.fullMenu ? checkFull : check;
    if (!validate(input)) throw new Problem(400, "请求格式有误，未执行。");
    const q = input;
    if (q.op === "atlas" && role !== "observer")
      throw new Problem(403, "仅供观察者查阅。");
    if (
      role === "observer" &&
      q.op !== "list" &&
      q.op !== "read" &&
      q.op !== "atlas"
    )
      throw new Problem(403, "只读入口。");
    if (q.op === "list") {
      const runs = readdirSync(sessions)
        .filter((k) => /^[a-f0-9-]{36}$/.test(k))
        .flatMap((run) => {
          const m = metadata(run);
          if (!allowed(role, m)) return [];
          return [
            {
              run,
              created: m.created,
              version: m.scene?.version,
              name: m.scene?.profiles?.find((p) => p.id === m.actor)?.name,
              compatible: compatible(m),
            },
          ];
        })
        .sort((a, b) => b.created.localeCompare(a.created));
      const worldsList =
        role === "observer"
          ? []
          : readdirSync(worlds)
              .filter((f) => /^[a-z0-9-]+\.json$/.test(f))
              .sort()
              .flatMap((f) => {
                try {
                  const { version, profiles } = loadScene(
                    worlds,
                    f.slice(0, -5),
                  );
                  return [
                    {
                      version,
                      profiles: profiles.map((p) => p.name),
                    },
                  ];
                } catch {
                  return [];
                }
              });
      return { runs, worlds: worldsList };
    }
    let key: string;
    if (q.op === "new") {
      const scene = loadScene(worlds, q.version);
      const matches = scene.profiles.filter((p) => p.name === q.profile);
      const profile = matches[0];
      if (!profile || matches.length !== 1)
        throw new Problem(400, "请重新选择降临者。");
      key = randomUUID();
      const tmp = join(sessions, "." + key);
      mkdirSync(tmp, { mode: 0o700 });
      const meta: Meta = {
        release,
        commit,
        actor: profile.id,
        owner: role,
        created: new Date().toISOString(),
        scene,
      };
      const db = openLedger(join(tmp, "game.sqlite"), scene, profile.id);
      if (
        scene.story.matters &&
        settings.voice?.organize &&
        process.env.LOCUS_VISITS === "1"
      )
        db.enableVisits();
      db.close();
      atomic(join(tmp, "session.json"), JSON.stringify(meta));
      renameSync(tmp, join(sessions, key));
    } else key = q.run;
    const dir = join(sessions, key);
    if (!existsSync(join(dir, "session.json")))
      throw new Problem(403, "无权访问。");
    const m = metadata(key);
    if (!allowed(role, m)) throw new Problem(403, "无权访问。");
    if (!compatible(m))
      throw new Problem(412, "版本不兼容。请切回原提交或另开新局。");
    const file = join(dir, "game.sqlite"),
      note = join(dir, "note.txt");
    if (!existsSync(file) || !statSync(file).size)
      throw new Problem(412, "存档不完整，请从备份恢复。");
    if (q.op === "atlas")
      return { run: key, atlas: browse(file, q.query, q.offset) };
    const db = openLedger(
      file,
      m.scene,
      m.actor,
      q.op === "act" || q.op === "pick" || q.op === "say"
        ? "resume"
        : "readonly",
    );
    try {
      const allowBuild =
        interactive(m.scene) &&
        !(m.scene.story.matters && settings.buildMode === "demo");
      if (role === "observer") {
        const s = db.read();
        return {
          release,
          commit,
          version: m.scene.version,
          run: key,
          revision: s.revision,
          progress: progress(
            s,
            m.actor,
            m.scene.entities.find((e) => e.kind === "World")?.root ?? "",
            db.history(),
            db.publishedQuestions(),
          ),
          journey: view(db, m.actor).history,
          actors: s.entities.filter((e) => e.kind === "Actor"),
          accounts: s.economy?.accounts,
          transit: s.transit,
          story: s.story,
          matters: s.story?.matters?.map((m) => ({
            title: m.title,
            status:
              m.item && s.story?.completedDeliveries?.includes(m.item)
                ? m.delivered
                : m.status,
            heard: m.evidence.filter((id) => s.story?.said.includes(id)).length,
          })),
          settlement: s.work?.settlement,
          events: db.history().map((r) => ({
            step: r.after,
            trigger: r.request.mode === "FREE" ? "交谈" : summary(r.request),
            outcome: r.result.status,
            events: r.events,
            elapsed: r.result.elapsedSeconds,
          })),
          tianli: {
            ...db.tianliStatus(),
            mode: !allowBuild
              ? "unsupported"
              : (settings.buildMode ?? (settings.build ? "custom" : "off")),
          },
        };
      }
      if (
        interactive(m.scene) &&
        (q.op === "act" || q.op === "say") &&
        permit !== admitted
      )
        throw new Problem(422, "请先选择交谈对象，并通过玩家入口提交。");
      if (q.op === "note") atomic(note, q.note);
      let outcome = "read";
      if (q.op === "act" || q.op === "pick" || q.op === "say") {
        try {
          outcome = db.interact(m.actor, q, quote, settings.fullMenu, offer);
          if (
            outcome === "UNSUPPORTED" &&
            q.op === "act" &&
            /买|付钱|付.{0,4}文|交易|交.{0,5}文/.test(q.line) &&
            db.menu(m.actor).conversation
          ) {
            const v = present(
              db.read(),
              m.actor,
              db.cursor().speaker ?? undefined,
            );
            if (v?.stocked && v.story.matters) {
              const asked = v.speaker.facts.some(
                (f) => f.requiresStock && v.story.said.includes(f.id),
              );
              const ask = available(v).find((f) => f.requiresStock)?.question;
              if (asked || ask)
                throw new Problem(
                  422,
                  "本次未成交。" +
                    (asked
                      ? "请选择「商量购买」确认交易。"
                      : "请先问「" + ask + "」，再选「商量购买」。"),
                );
            }
          }
          if (outcome === "UNSUPPORTED") {
            const e = new UnhandledAction(
              422,
              "这件事眼下还看不出结果，已记下，本次未执行。",
            );
            if (settings.build?.respond)
              e.scene = view(db, m.actor).scene.slice(0, 300);
            throw e;
          }
        } catch (e) {
          if (e instanceof Error && e.message === "conversation action")
            throw new Problem(
              422,
              "请使用当前人物的选项，或先结束交谈再行动。",
            );
          if (e instanceof Error && e.message === "unsupported input")
            throw new Problem(422, "这件事眼下还做不到，未执行。");
          if (e instanceof Error && e.message === "invalid request")
            throw new Problem(400, "请检查输入，未执行。");
          if (
            e instanceof Error &&
            ["stale", "request conflict"].includes(e.message)
          )
            throw new Problem(409, "进度已变化或请求冲突，请刷新后核对记录。");
          throw e;
        }
      }
      if (
        settings.build &&
        allowBuild &&
        ["act", "say", "pick"].includes(q.op) &&
        outcome === "SUCCESS"
      )
        db.scheduleReview();
      if (
        settings.voice?.organize &&
        process.env.LOCUS_VISITS === "1" &&
        ["pick", "say", "act", "read"].includes(q.op)
      ) {
        const work = db.visitWork();
        if (work?.unsealed) touched?.set(file, key);
        else touched?.delete(file);
        if (work?.pending)
          void scheduleVisits(file, key, settings.voice.organize);
      }
      const expanding = !!settings.build && allowBuild && db.hasFrontier();
      if (expanding && ["act", "say", "pick"].includes(q.op))
        void settings.build!(file);
      return {
        lateDesk: settings.build?.latestDesk?.(file),
        refresh: expanding,
        checking: settings.build?.checking?.(file) ?? false,
        run: key,
        revision: db.read().revision,
        outcome,
        menu: {
          ...db.menu(m.actor, settings.fullMenu),
          ...(interactive(m.scene) ? { targetRequired: true } : {}),
        },
        view: view(db, m.actor),
        note: existsSync(note) ? readFileSync(note, "utf8") : "",
      };
    } finally {
      db.close();
    }
  };
}

// Keep the model outside the transaction. The generation and revision
// are checked again inside interact() after the response arrives.
async function speech(
  settings: Settings,
  role: Role,
  q: Extract<WireRequest, { op: "say" | "act" }>,
  capture: (id: string) => void,
  suggest: (label: string) => void,
  failed: () => void,
  checkLoop: (x: ReturnType<typeof loopEvidence>) => void,
  flagDesk: () => void,
) {
  if (role === "observer") throw new Problem(403, "只读入口。");
  const dir = join(settings.root, "runs", q.run);
  if (!existsSync(join(dir, "session.json")))
    throw new Problem(403, "无权访问。");
  const m: Meta = JSON.parse(readFileSync(join(dir, "session.json"), "utf8"));
  if (m.owner !== role) throw new Problem(403, "无权访问。");
  if (m.release !== release || m.commit !== settings.commit)
    throw new Problem(412, "版本不兼容。");
  const scoped = interactive(m.scene);
  if (!scoped && (q.op === "act" || !settings.voice || familiar(q.line)))
    return;
  const db = openLedger(join(dir, "game.sqlite"), m.scene, m.actor, "readonly");
  try {
    if (scoped && (!q.generation || !db.menu(m.actor).conversation))
      throw new Problem(422, "请先选择眼前的人，再说话或行动。");
    if (!q.line.trim() || Array.from(q.line).length > 300)
      throw new Problem(422, "请输入 1 到 300 个字。");
    const context = db.speech(m.actor, {
      ...q,
      op: "say",
      generation: q.generation!,
    });
    if (!context) return; // duplicate request; ledger verifies identity and original input
    if (q.op === "say" && db.visibleQuestion(m.actor, q, !!settings.fullMenu))
      return;
    if (q.op === "say" && (familiar(q.line) || localAnswer(context))) return;
    const id = q.run + ":" + q.requestId;
    if (scoped) {
      const speaker =
        present(db.read(), m.actor, db.cursor().speaker ?? undefined)?.speaker
          .speaker ?? "";
      capture(speaker);
      if (q.op === "say") checkLoop(db.loop(m.actor, speaker, q.line));
      const candidates = suggestions(db.read(), m.actor, speaker, q.line);
      const vote = await settings.voice?.(
        { ...context, proposals: candidates.map((c) => c.label) },
        id + ":scope",
        q.op,
      );
      if (vote && /^OFFER:[1-9]\d*$/.test(vote)) {
        const c = candidates[Number(vote.slice(6)) - 1];
        if (c) {
          suggest(c.label);
          return invitation(c);
        }
      }
      if (vote === "FAREWELL" && q.op === "say") {
        return await settings.voice?.(
          {
            ...context,
            directive:
              "【本轮单次指令】对方正在礼貌道别或收尾。用第一人称自然简短回应一句告别（20字以内），不要追问新话题或拒答。",
          },
          id,
          undefined,
          failed,
        );
      }
      if (vote === "NO")
        throw new Problem(422, "这和眼前的人没什么关系，先不必在意。");
      if (vote === "YES:DESK" && q.op === "say") {
        flagDesk();
      } else if (vote !== "YES") {
        throw new Problem(422, "暂时无法判断这件事，请使用菜单或稍后再试。");
      }
    }
    if (q.op === "say")
      return await settings.voice?.(context, id, undefined, failed);
  } catch (e) {
    if (e instanceof Problem) throw e;
    if (e instanceof Error && e.message === "stale")
      throw new Problem(409, "交谈已变化，请刷新。");
    if (scoped) throw new Problem(422, "暂时无法处理，请稍后再试。");
    return neutral;
  } finally {
    db.close();
  }
}
export function service(settings: Settings) {
  const busy = new Set<string>();

  const touched = new Map<string, string>();
  const dispatch = game(settings, touched);
  const assets = new Map(
    ["index.html", "app.js", "style.css", "map.js"].map((f) => [
      "/" + f,
      readFileSync(new URL("../../web/" + f, import.meta.url)),
    ]),
  );
  const server = createServer(async (req, res) => {
    res.setHeader("Cache-Control", "no-store");
    res.setHeader("X-Content-Type-Options", "nosniff");
    res.setHeader("Referrer-Policy", "no-referrer");
    res.setHeader(
      "Content-Security-Policy",
      "default-src 'self'; frame-ancestors 'none'; base-uri 'none'; object-src 'none'",
    );
    const host = "127.0.0.1:" + req.socket.localPort;
    if (
      req.headers.host !== host ||
      (req.headers.origin && req.headers.origin !== "http://" + host)
    ) {
      res.writeHead(403).end();
      return;
    }
    const path =
      req.url === "/" || req.url === "/?zhedu" ? "/index.html" : req.url!;
    if (req.method === "GET" && assets.has(path)) {
      res.setHeader(
        "Content-Type",
        (path.endsWith("js")
          ? "text/javascript"
          : path.endsWith("css")
            ? "text/css"
            : "text/html") + ";charset=utf-8",
      );
      res.end(assets.get(path));
      return;
    }
    res.setHeader("Content-Type", "application/json");
    const role = (Object.keys(settings.tokens) as Role[]).find(
      (k) => req.headers.authorization === "Bearer " + settings.tokens[k],
    );
    if (
      !role ||
      req.method !== "POST" ||
      !["/alpha/1", "/alpha/2"].includes(path) ||
      req.headers["content-type"] !== "application/json"
    ) {
      res.writeHead(403).end("{}");
      return;
    }
    try {
      let body = "";
      req.setEncoding("utf8");
      for await (const chunk of req) {
        body += chunk;
        if (body.length > 32768) throw new Problem(413, "请求过长。");
      }
      let input: unknown;
      try {
        input = JSON.parse(body);
      } catch {
        throw new Problem(400, "请求格式错误。");
      }
      if (check(input) && (input.op === "say" || input.op === "act")) {
        if (busy.has(input.run))
          throw new Problem(429, "上次交谈还在处理中，请稍后确认。");
        busy.add(input.run);
        try {
          let target = "",
            offer: string | undefined;
          let technical = false;
          let deskFlag = false;
          let loop: ReturnType<typeof loopEvidence>;
          const voiceResult = await speech(
            settings,
            role,
            input,
            (id) => (target = id),
            (label) => {
              offer = label;
            },
            () => {
              technical = true;
            },
            (x) => {
              loop = x;
            },
            () => {
              deskFlag = true;
            },
          );
          const missing =
            process.env.LOCUS_GATE === "1"
              ? technical || voiceResult === gap
              : voiceResult === neutral;
          const quote = missing ? neutral : voiceResult;
          const file = join(settings.root, "runs", input.run, "game.sqlite");
          try {
            const result = dispatch(role, input, quote, admitted, offer);
            if (
              input.op === "say" &&
              (missing ||
                (deskFlag && !offer && result.outcome === "SUCCESS") ||
                (loop && !offer && result.outcome === "SUCCESS")) &&
              settings.build?.respond
            ) {
              const msg = await settings.build.respond(file, {
                target,
                request: input.requestId,
                line: input.line,
                scene: result.view?.scene?.slice(0, 300) ?? "",
                op: "say",
                cause: technical ? "failure" : loop ? "loop" : "gap",
                loop,
              });
              if (msg)
                return res.end(
                  JSON.stringify({
                    ...dispatch(role, { op: "read", run: input.run }),
                    outcome: result.outcome,
                    desk: msg,
                  }),
                );
            }
            res.end(JSON.stringify(result));
          } catch (e) {
            if (e instanceof UnhandledAction && input.op === "act") {
              const msg = await settings.build?.respond?.(file, {
                target,
                request: input.requestId,
                line: input.line,
                scene: e.scene,
                op: "act",
              });
              if (msg) throw new Problem(422, msg + "（本次未执行）");
            }
            throw e;
          }
        } finally {
          busy.delete(input.run);
        }
      } else res.end(JSON.stringify(dispatch(role, input)));
    } catch (err) {
      const problem =
        err instanceof Problem
          ? err
          : new Problem(500, "无法确认，请保留原请求并核对存档。");
      res
        .writeHead(problem.code)
        .end(JSON.stringify({ message: problem.message }));
    }
  });
  server.once("close", () => {
    if (settings.voice?.organize)
      for (const [file, run] of touched) {
        if (existsSync(file))
          void flushVisits(file, run, settings.voice.organize).catch(() =>
            console.warn("退出时未能完成记忆整理"),
          );
      }
  });
  return server;
}
