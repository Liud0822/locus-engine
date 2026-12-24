import { deepseekExecutor, structuredDeepSeek } from "./deepseek.ts";
import { connectPlaces } from "./construction.ts";
import { screenReview } from "./reading-review.ts";
import { feedback } from "./repair.ts";
import { gameShelf, shelfCache } from "../../studio/catalog.ts";
import { setTimeout as delay } from "node:timers/promises";
import { enabled, requireGrowth } from "./construction.ts";
import { deskQueue, gate, instruction, shape } from "./gate.ts";
import { desk, type DeskInput } from "./desk.ts";
import { resident } from "./resident.ts";
import { enqueue } from "./atlas.ts";
import { BUILD_MS } from "./executor.ts";
import type { ExpansionData } from "./branches.ts";
import { DatabaseSync } from "node:sqlite";
import { readFileSync } from "node:fs";
import { runOnce } from "./worker.ts";
import { speakers } from "../core/story.ts";

import type { State } from "../core/rules.ts";
import type { Batch, Decision } from "./batch.ts";
import { sample, renewal } from "../../fixtures/zhedu.ts";
import { codexExecutor, structuredCodex } from "./codex.ts";
import {
  structuredAgy,
  antigravityExecutor,
  type AntigravityOptions,
} from "./antigravity.ts";
const authority = JSON.parse(
  readFileSync(
    new URL("../../knowledge/authority.json", import.meta.url),
    "utf8",
  ),
);
// Keep conflicting durations for the atomic validator to reject.
export function singleRoads(roads: ExpansionData["world"]["roads"]) {
  return roads.filter(
    (r, i) =>
      !roads
        .slice(0, i)
        .some(
          (a) =>
            a.from !== a.to &&
            a.from === r.to &&
            a.to === r.from &&
            a.seconds === r.seconds &&
            Object.keys(r).length === 3 &&
            Object.keys(a).length === 3,
        ),
  );
}
export function material(db: DatabaseSync, b: Batch) {
  const s = JSON.parse(
    String(db.prepare("SELECT current FROM snapshot").get()!.current),
  ) as State;
  const story = s.story!,
    cast = speakers(story),
    player = story.listener;
  const actors = s.entities.filter((e) => e.kind === "Actor");
  const items = s.entities.filter((e) => e.kind === "Item");
  const roads = s.entities.filter((e) => e.kind === "Route");
  const offers = s.economy?.offers ?? [];
  const done = new Set(story.completedDeliveries);
  const focus = new Set(b.frontiers.map((f) => f.target));
  const matters = story.matters?.filter((m) =>
    b.frontiers.some(
      (f) =>
        m.evidence.includes(f.target) ||
        m.item === f.target ||
        m.people.includes(f.target),
    ),
  );
  for (const m of matters ?? []) for (const id of m.people) focus.add(id);
  if (!story.matters && b.memory.evidence.length) focus.add(b.memory.speaker);
  for (const i of b.items) if (i.speaker) focus.add(i.speaker);
  const lines = b.items.map((i) => i.line);
  const named = (name: string) =>
    name.length >= 2 && lines.some((l) => l.includes(name));
  for (const e of s.entities)
    if ((e.kind === "Actor" || e.kind === "Location") && named(e.name))
      focus.add(e.id);
  for (const p of cast)
    if (named(p.alias) || p.facts.some((f) => focus.has(f.id)))
      focus.add(p.speaker);
  const goods = new Set<string>();
  for (const o of offers)
    if (focus.has(o.item) || named(o.label)) {
      goods.add(o.item);
      focus.add(o.holder);
      focus.add(o.recipient);
    }
  focus.add(player);
  const centers = new Set(
    actors.filter((a) => focus.has(a.id)).map((a) => a.location),
  );
  for (const e of s.entities)
    if (e.kind === "Location" && focus.has(e.id)) centers.add(e.id);
  const selected = new Set(focus);
  for (const a of actors) if (centers.has(a.location)) selected.add(a.id);
  // Follow only immediate social links, never the transitive world graph.
  const roots = new Set(selected);
  for (const e of s.entities.toReversed())
    if (
      selected.size < roots.size + 8 &&
      e.kind === "Relationship" &&
      (roots.has(e.from) || roots.has(e.to))
    ) {
      selected.add(e.from);
      selected.add(e.to);
    }
  const places = new Set(centers);
  const localRoads = roads
    .filter((r) => centers.has(r.from) || centers.has(r.to))
    .slice(0, 16);
  for (const r of localRoads) {
    places.add(r.from);
    places.add(r.to);
  }
  // Keep nearby contacts available for cross-location leads without all their testimony.
  let nearby = 0;
  for (const a of actors) {
    if (story.matters || nearby >= 4) break;
    if (!selected.has(a.id) && places.has(a.location)) {
      selected.add(a.id);
      nearby++;
    }
  }
  const reserved = new Map<string, number>();
  const relatedGoods = new Set<string>();
  for (const o of offers.toReversed()) {
    if (o.holder === player && !done.has(o.item))
      reserved.set(o.recipient, (reserved.get(o.recipient) ?? 0) + o.price);
    if (
      relatedGoods.size < 12 &&
      ((o.holder !== player && selected.has(o.holder)) ||
        (o.recipient !== player && selected.has(o.recipient)))
    )
      relatedGoods.add(o.item);
  }
  for (const id of relatedGoods) goods.add(id);
  for (const p of cast)
    if (selected.has(p.speaker) && p.stock) goods.add(p.stock);
  for (const i of items)
    if (player === i.holder || focus.has(i.id)) goods.add(i.id);
  const trades = offers.filter((o) => goods.has(o.item));
  for (const o of trades) {
    selected.add(o.holder);
    selected.add(o.recipient);
  }
  const inventory = items.filter((i) => goods.has(i.id));
  const types = new Set(inventory.map((i) => i.type));
  for (const a of actors) if (selected.has(a.id)) places.add(a.location);
  const people = cast.filter((p) => selected.has(p.speaker));
  const ids = JSON.stringify(people.map((p) => p.speaker));
  return {
    ...(story.matters
      ? {
          matters: matters?.map((m) => ({
            title: m.title,
            people: m.people,
            status: m.item && done.has(m.item) ? m.delivered : m.status,
          })),
          ...(enabled()
            ? {
                // Include remote edges too: the local geography window is incomplete.
                existingLinks: [
                  ...new Map(
                    roads.map((r) => [
                      JSON.stringify([r.from, r.to].sort()),
                      [r.from, r.to],
                    ]),
                  ).values(),
                ],
                reservedNames: [
                  ...new Set([
                    ...s.entities.flatMap((e) =>
                      "name" in e && e.kind !== "Location" ? [e.name] : [],
                    ),
                    ...story.labels.map((l) => l.label),
                    ...cast.map((p) => p.alias),
                  ]),
                ],
              }
            : {}),
          index: cast.map((p) => [p.speaker, p.alias]),
          sites: s.entities
            .filter((e) => e.kind === "Location")
            .map((e) => [e.id, e.name]),
        }
      : {}),
    version: story.matters ? "zhedu-2" : authority.version,
    initial: !db.prepare("SELECT 1 FROM world_release LIMIT 1").get(),
    accounts: s.economy?.accounts
      .filter((a) => selected.has(a.actor))
      .map((a) => ({ ...a, reserved: reserved.get(a.actor) ?? 0 })),
    inventory,
    geography: [
      ...s.entities
        .filter((e) => e.kind === "Location")
        .filter((e) => places.has(e.id))
        .map(({ id, name }) => ({ kind: "Location", id, name })),
      ...actors
        .filter((a) => selected.has(a.id))
        .map(({ id, name, location }) => ({
          kind: "Actor",
          id,
          name,
          location,
        })),
      ...localRoads.map(({ id, from, to, condition, discovery }) => ({
        kind: "Route",
        id,
        from,
        to,
        condition,
        discovery,
      })),
    ],
    features: s.cues?.features?.filter((f) => places.has(f.at)),
    places: s.cues?.places.filter((p) => places.has(p.location)),
    goods: story.labels.filter((l) => types.has(l.type)),
    trades,
    done: story.completedDeliveries?.filter((id) => goods.has(id)),
    relations: db
      .prepare(
        `SELECT json_extract(p.value,'$.id') AS person,json_extract(p.value,'$.related') AS related,json_extract(p.value,'$.relation') AS relation
      FROM world_release w,json_each(w.data,'$.people') p
      WHERE person IN (SELECT value FROM json_each(?)) AND related IN (SELECT value FROM json_each(?))
      ORDER BY w.serial DESC LIMIT 24`,
      )
      .all(ids, ids)
      .map((r) => [r.person, r.related, r.relation]),
    recent: db
      .prepare(
        "SELECT receipt FROM journal WHERE revision>? and revision<=? ORDER BY revision DESC LIMIT ?",
      )
      .all(
        b.working?.previousRevision ?? -1,
        b.working?.revision ?? Number.MAX_SAFE_INTEGER,
        b.working ? 12 : 30,
      )
      .reverse()
      .map((r) => {
        const x = JSON.parse(String(r.receipt));
        return [x.request, x.result.perception];
      }),

    core:
      authority.core +
      (story.matters
        ? enabled()
          ? " 具体通行诉求如缺少可达地点且无明确封锁，本批就建一处可达落脚点。战争384至397年，405至408修路，约410年桥接北岸，旧渡阶另址。道路只写单向，引擎补反向。先核对 prior 中同一人物已发布问答，已答部分不再重造近义分支，仅补未覆盖的新条件、新线索或新对象。"
          : " 当玩家明确反复询问如何实际离开现有地图，且没有已知可达目的地时，将行程需求与当地人是否知情分开处理。符合地理且无封锁证据时，只补一处相邻且可步行到达的落脚点，用 places 和 roads 接入已有边界地点，并给一条可信的寻路线索。不要替玩家移动，不改变既有证词，不强迫加任务。单纯问地名、历史或传闻不扩图。每条路只写一个方向，反向由引擎自动添加，禁止重复。 战争384至397年，405至408修路，约410年桥接北岸，旧渡阶另址。亲历、传言、账册分别看待。不得替居民做决定或因交谈宣称工程完成。"
        : ""),
    topics: story.matters
      ? []
      : b.frontiers.map((f) => authority.topics[f.id]).filter(Boolean),
    people: people.map((p) => ({
      speaker: p.speaker,
      profile: p.persona,
      alias: p.alias,
      stock: p.stock,
      facts: roots.has(p.speaker)
        ? p.facts
        : p.facts.filter((f) => story.said.includes(f.id)),
      heard: p.facts
        .filter((f) => s.story!.said.includes(f.id))
        .map((f) => f.id),
    })),
    prior: db
      .prepare(
        "SELECT speaker,question,answer,seen FROM local_branch WHERE speaker IN (SELECT value FROM json_each(?)) ORDER BY seen DESC,rowid DESC LIMIT 30",
      )
      .all(ids),
    ...(story.matters && b.frontiers.length
      ? (() => {
          const targets = JSON.stringify([
            ...new Set(b.frontiers.map((f) => f.target)),
          ]);
          const published = db
            .prepare(
              "SELECT speaker,question,substr(answer,1,120) AS answer,seen FROM local_branch WHERE frontier!='@base' AND speaker IN (SELECT value FROM json_each(?)) ORDER BY rowid DESC LIMIT 12",
            )
            .all(targets);
          const extra: Record<string, unknown> = {};
          if (published.length) extra.recentlyPublished = published;
          if (enabled()) {
            const featureCounts = new Map<string, number>();
            for (const f of s.cues?.features ?? [])
              featureCounts.set(f.at, (featureCounts.get(f.at) ?? 0) + 1);
            const saturatedLocations = [...centers].filter(
              (loc) => (featureCounts.get(loc) ?? 0) >= 2,
            );
            const recentReleases = db
              .prepare(
                "SELECT data FROM world_release ORDER BY serial DESC LIMIT 4",
              )
              .all() as { data: string }[];
            let batchesSinceExpansion = 0;
            for (const row of recentReleases) {
              try {
                const d = JSON.parse(String(row.data));
                if (
                  (Array.isArray(d.places) && d.places.length > 0) ||
                  (Array.isArray(d.people) && d.people.length > 0)
                )
                  break;
                batchesSinceExpansion++;
              } catch {
                batchesSinceExpansion++;
              }
            }
            if (saturatedLocations.length || batchesSinceExpansion >= 2)
              extra.growthPace = {
                batchesSinceExpansion,
                saturatedLocations,
              };
          }
          return extra;
        })()
      : {}),
  };
}
export function offline(b: Batch): Decision {
  const expansions = sample.filter((g) =>
    b.frontiers.some((f) => f.id === g.frontier),
  );
  for (const f of b.frontiers)
    if (f.kind === "history" || f.kind === "depletion")
      expansions.push(renewal(f.id, f.target));
  return {
    batch: b.batch,
    digest: b.digest,
    triage: [],
    expansions,
    consumeFrontiers: expansions.map((g) => g.frontier),
    proposals: [],
    followups: [],
  };
}
export function builder(
  mode: "demo" | "codex" | "antigravity" | "deepseek",
  bin = "",
  options?: AntigravityOptions & { deepseekKey?: string },
  canClaim?: () => boolean,
): ((file: string) => Promise<void>) & {
  latestDesk?: (file: string) => { seq: number; text: string } | undefined;
  checking?: (file: string) => boolean;
  respond?: (
    file: string,
    x: DeskInput,
  ) => Promise<string | undefined> | undefined;
  close?: () => void;
} {
  const model =
    mode === "deepseek"
      ? deepseekExecutor(options?.deepseekKey ?? "", options?.model)
      : mode === "codex"
        ? codexExecutor(bin, true)
        : mode === "antigravity"
          ? antigravityExecutor(bin, true, { ...options, role: "build" })
          : null;
  const pool =
    mode === "codex" && process.env.LOCUS_LUNA === "1" ? resident(bin) : null;
  const gateModel =
    options?.gateModel?.trim() ||
    process.env.LOCUS_AGY_GATE_MODEL?.trim() ||
    "gemini-4-hydrogen-low";
  const send =
    mode === "deepseek"
      ? structuredDeepSeek(
          options?.deepseekKey ?? "",
          "gate",
          options?.gateModel,
        )
      : mode === "antigravity"
        ? structuredAgy(bin, {
            ...options,
            role: "gate",
            model: gateModel,
          })
        : mode === "codex"
          ? structuredCodex(bin)
          : undefined;
  const reads = shelfCache();
  const desks = new Map<string, ReturnType<typeof desk>>();
  function finish(file: string) {
    desks.get(file)?.close();
    desks.delete(file);
    pool?.drop("desk:" + file);
  }
  let stopping = false;
  const stop = new AbortController();
  const active = new Map<string, Promise<void>>();
  const dispatch = (file: string) => {
    if (stopping) return Promise.resolve();
    if (active.has(file)) return active.get(file)!;
    const job = (async () => {
      const db = new DatabaseSync(file, { timeout: 5000 });
      let batch = "";
      const log = (stage: string, detail = "") =>
        db
          .prepare(
            "INSERT INTO build_log(at,batch,mode,stage,detail) VALUES(?,?,?,?,?)",
          )
          .run(Date.now(), batch, mode, stage, detail);
      try {
        // One pass per actual trigger. Include triggers that arrived during generation.
        while (
          (!canClaim || canClaim()) &&
          db
            .prepare(
              "SELECT 1 FROM tianli_frontier WHERE status='fired' LIMIT 1",
            )
            .get()
        ) {
          if (enabled()) {
            if (stopping) break;
            log(
              "合并窗口",
              "五秒内同一人物合并，最多领取三组。生成中新到的需求留至下一批。",
            );
            await delay(5000, undefined, { signal: stop.signal }).catch(
              () => {},
            );
            if (stopping) break;
          }
          let reading: Awaited<ReturnType<typeof gameShelf>> | undefined;
          const suggestions = new Map<string, unknown>();
          let correction: string | undefined;
          let snapshot: ReturnType<typeof material> | undefined;
          const result = await runOnce(
            db,
            async (b, signal) => {
              batch = b.batch;
              if (!correction)
                log(
                  "领取任务",
                  b.frontiers
                    .map((f) => "第" + f.revision + "步 · " + f.note)
                    .join(" / "),
                );
              const context = (snapshot ??= material(db, b));
              const book = process.env.LOCUS_STUDIO_BOOK?.trim();
              if (!correction && book && send)
                Object.assign(context, {
                  studio: (reading = await gameShelf(
                    book,
                    b.frontiers.map((f) => f.note).join("\n"),
                    mode === "deepseek"
                      ? structuredDeepSeek(
                          options?.deepseekKey ?? "",
                          "studio",
                          options?.gateModel,
                        )
                      : mode === "antigravity"
                        ? structuredAgy(bin, {
                            ...options,
                            role: "studio",
                            model: gateModel,
                          })
                        : send,
                    signal,
                    log,
                    undefined,
                    reads,
                    JSON.stringify([
                      file,
                      b.frontiers.map((f) => [f.target, !!f.needsRoute]),
                    ]),
                  )),
                });
              if (
                process.env.LOCUS_GATE !== "1" &&
                pool &&
                process.env.LOCUS_DESK === "1" &&
                b.working
              ) {
                const focus =
                  b.working.prior?.focus ??
                  "初次来到折渡，依靠当地人核实线索。";
                desks.set(
                  file,
                  desk(
                    (x, signal) =>
                      pool.front("desk:" + file, { ...x, focus }, signal),
                    (msg) => log("前台接应", msg),
                  ),
                );
              }
              const initial =
                model &&
                context.version !== "zhedu-2" &&
                !db.prepare("SELECT 1 FROM world_release LIMIT 1").get();
              const d = model
                ? pool
                  ? await pool.run(
                      file,
                      { ...b, context } as Batch,
                      signal,
                      log,
                      correction,
                    )
                  : await model(
                      { ...b, context } as Batch,
                      signal,
                      log,
                      correction,
                    )
                : offline(b);
              finish(file);
              log("校验内容");
              if (
                !Array.isArray(d.expansions) ||
                !d.expansions.length ||
                (context.version === "zhedu-2" &&
                  d.expansions.some(
                    (g: ExpansionData) =>
                      (!enabled() && g.world.updates.length) ||
                      g.steps.some((t) => t.afterIntro),
                  )) ||
                (initial &&
                  !d.expansions.some(
                    (g: ExpansionData) =>
                      g.world.places.length &&
                      g.world.roads.length &&
                      g.world.people.length &&
                      g.world.jobs.length,
                  )) ||
                d.proposals?.length ||
                d.followups?.length ||
                (model &&
                  b.items.some(
                    (i) =>
                      !d.triage.some((t: { seq: number }) => t.seq === i.seq),
                  )) ||
                d.resolutions?.length
              )
                throw Error("invalid construction");
              suggestions.clear();
              if (reading)
                for (const g of d.expansions) {
                  suggestions.set(g.frontier, g.review);
                  delete g.review;
                }
              const ids = d.expansions.map(
                (g: { frontier: string }) => g.frontier,
              );
              if (
                ids.length !== b.frontiers.length ||
                b.frontiers.some((f) => !ids.includes(f.id))
              )
                throw Error("missing expansion");
              if (model && enabled() && context.version === "zhedu-2")
                for (const g of d.expansions as ExpansionData[])
                  connectPlaces(g.world);
              if (model && context.version === "zhedu-2") {
                for (const g of d.expansions as ExpansionData[])
                  g.world.roads = singleRoads(g.world.roads);
              }
              if (enabled() && context.version === "zhedu-2")
                d.expansions = requireGrowth(db, d.expansions);
              // The name menu marks the name as learned. Persist a matching reply
              // in the decision so replay uses exactly the same dialogue.
              if (model)
                for (const group of d.expansions as ExpansionData[]) {
                  for (const person of group.world.people) {
                    if (!person.greeting.includes(person.name)) {
                      const intro = "我叫" + person.name + "。";
                      person.greeting =
                        Array.from(intro + person.greeting).length <= 160
                          ? intro + person.greeting
                          : intro;
                    }
                  }
                }
              // The ledger checks the evidence and applies the entire result atomically.
              return {
                batch: b.batch,
                digest: b.digest,
                triage: d.triage,
                ...(d.working ? { working: d.working } : {}),
                ...(d.memory ? { memory: d.memory } : {}),
                proposals: [],
                followups: [],
                expansions: d.expansions,
                consumeFrontiers: ids,
              };
            },
            BUILD_MS,
            "apply",
            (pool || mode === "antigravity" || mode === "deepseek") && enabled()
              ? (error, round) => {
                  correction = feedback(error);
                  if (!correction || (canClaim && !canClaim())) return false;
                  log(
                    "天理纠错",
                    "第 " + round + " 次 · " + (error as Error).message,
                  );
                  return true;
                }
              : undefined,
          );
          if (result !== "applied") {
            if (batch) pool?.drop(file);
            break;
          }
          const decision = JSON.parse(
            String(
              db
                .prepare("SELECT decision FROM tianli_batch WHERE id=?")
                .get(batch)!.decision,
            ),
          ) as Decision;
          log(
            "已发布",
            decision
              .expansions!.map((g) =>
                [
                  ...g.world.places.map((p) => "地点 " + p.name),
                  ...g.world.people.map((p) => "人物 " + p.name),
                  ...g.world.jobs.map((j) => "物品 " + j.label),
                  g.world.roads.length + " 条路",
                  g.steps.length + " 个互动",
                  g.world.updates.length + " 处描述更新",
                ].join(" · "),
              )
              .join(" / ") + (decision.memory ? " · 已整理人物记忆" : ""),
          );
          if (reading)
            for (const group of decision.expansions!) {
              const item = screenReview(
                group,
                suggestions.get(group.frontier),
                reading,
              );
              log("书房筛选", JSON.stringify(item));
            }
          if (send && process.env.LOCUS_KNOWLEDGE === "1")
            void enqueue(file, batch, bin, options, send);
          batch = "";
        }
      } catch (e) {
        pool?.drop(file);
        const reason = e instanceof Error ? e.message : "";
        if (batch)
          log(
            "执行中止",
            /^[a-zA-Z\u4e00-\u9fff ，、]{1,80}$/.test(reason)
              ? reason
              : "请检查输出格式、引用和重复项",
          );
        throw e;
      } finally {
        finish(file);
        db.close();
      }
    })()
      .catch((error) => {
        const reason = error instanceof Error ? error.message : "";
        console.error(
          "本局续建未完成，已保留待办，请检查后台 status。",
          /^[a-zA-Z\u4e00-\u9fff ，、]{1,80}$/.test(reason)
            ? reason
            : "请检查发布格式与重复字段",
        );
      })
      .finally(() => active.delete(file));
    active.set(file, job);
    return job;
  };
  const gateSend = mode === "codex" ? structuredCodex(bin, "front") : send;
  const review =
    gateSend && process.env.LOCUS_GATE === "1"
      ? gate(
          pool?.front ??
            (async (_key, data, signal) =>
              (
                await gateSend(
                  instruction +
                    (mode === "deepseek"
                      ? " 若选route，destination填原话所指最终目的地，已有地点按reachable中的全名填写。不要把途中经过的地点当目的地。"
                      : "") +
                    "\n" +
                    JSON.stringify(data),
                  mode === "deepseek"
                    ? {
                        ...shape,
                        properties: {
                          ...shape.properties,
                          destination: { type: "string", maxLength: 80 },
                        },
                        if: { properties: { kind: { const: "route" } } },
                        then: { required: ["destination"] },
                      }
                    : shape,
                  AbortSignal.any([signal, stop.signal]),
                )
              ).result),
          pool?.drop ?? (() => {}),
          dispatch,
          mode,
          !!pool,
        )
      : undefined;
  const front = review
    ? deskQueue((file, x) =>
        stopping ? Promise.resolve(undefined) : review(file, x),
      )
    : undefined;
  return Object.assign(dispatch, {
    latestDesk: (file: string) => front?.latest(file),
    checking: (file: string) => front?.checking(file) ?? false,
    respond: (file: string, x: DeskInput) =>
      front ? front.respond(file, x) : desks.get(file)?.respond(x),
    close: () => {
      stopping = true;
      stop.abort();
      pool?.close();
    },
  });
}
