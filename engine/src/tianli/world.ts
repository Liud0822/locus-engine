import { ConstructionFault } from "./repair.ts";
import { initialize } from "../npc/memory.ts";
import { Type as T, type Static } from "@sinclair/typebox";
import { obj, id } from "../contracts/world.ts";
import { index, type State } from "../core/rules.ts";
import { speakers } from "../core/story.ts";
import type { DatabaseSync } from "node:sqlite";

const title = T.String({ pattern: "^[^\\s]{1,20}$" });
const line = T.String({ pattern: "\\S", maxLength: 160 });
const amount = T.Integer({ minimum: 1, maximum: 20 });
export const WorldPatch = obj({
  features: T.Optional(
    T.Array(obj({ at: id, name: title, detail: line }), { maxItems: 8 }),
  ),
  places: T.Array(
    obj({
      id,
      name: title,
      description: line,
      trail: T.Optional(T.String({ maxLength: 24 })),
    }),
    { maxItems: 8 },
  ),
  roads: T.Array(
    obj({ from: id, to: id, seconds: T.Integer({ minimum: 1, maximum: 30 }) }),
    { maxItems: 16 },
  ),
  people: T.Array(
    obj({
      id,
      name: title,
      alias: title,
      at: id,
      intro: line,
      background: line,
      related: id,
      relation: line,
      greeting: line,
    }),
    { maxItems: 8 },
  ),
  jobs: T.Array(
    obj({
      id,
      label: title,
      detail: line,
      seller: id,
      recipient: id,
      price: amount,
      reward: amount,
      pitch: line,
      done: line,
    }),
    { maxItems: 8 },
  ),
  updates: T.Array(
    obj({
      target: id,
      description: T.String({ pattern: "\\S", maxLength: 480 }),
    }),
    { maxItems: 12 },
  ),
});
export type Patch = Static<typeof WorldPatch>;
export function extend(
  s: State,
  p: Patch & { openedTrail?: string; prioritizeExit?: boolean },
  serial: number,
) {
  const story = s.story!,
    econ = s.economy!,
    cues = s.cues!;
  const originalNPCs = new Set(speakers(story).map((a) => a.speaker));
  const linked = new Set(originalNPCs);
  for (let i = 0; i < p.people.length; i++)
    for (const a of p.people) if (linked.has(a.related)) linked.add(a.id);
  if (p.people.some((a) => !linked.has(a.id)))
    throw Error("isolated social graph");
  const common = { schemaVersion: "1.1" as const };
  let n = 0;
  const uid = () => "built-" + serial + "-" + ++n;
  const cast = (who: string) =>
    [story, ...(story.cast ?? [])].find((a) => a.speaker === who);
  const names = new Set([
    ...s.entities.flatMap((e) => ("name" in e ? [e.name] : [])),
    ...speakers(story).map((a) => a.alias),
    ...story.labels.map((l) => l.label),
  ]);
  function unique(name: string) {
    if (names.has(name)) throw new ConstructionFault("ambiguous name", name);
    names.add(name);
  }
  const reachable = new Set(
    s.entities.flatMap((e) => (e.kind === "Location" ? [e.id] : [])),
  );
  for (const u of p.updates) {
    const place = cues.places.find((c) => c.location === u.target),
      a = cast(u.target);
    if (place) place.text = u.description;
    else if (a) a.intro = u.description;
    else throw Error("invalid update");
  }
  if (p.openedTrail) {
    const old = cues.places.find((a) => a.location === p.openedTrail);
    if (
      !old?.trail ||
      !p.roads.some(
        (r) => r.from === p.openedTrail && p.places.some((l) => l.id === r.to),
      )
    )
      throw new ConstructionFault(
        "探路必须从指定地点接到新地点",
        p.openedTrail,
      );
    if (p.prioritizeExit)
      old.openedExit = p.roads.find(
        (r) => r.from === p.openedTrail && p.places.some((l) => l.id === r.to),
      )!.to;
    delete old.trail;
  }
  for (const l of p.places) {
    unique(l.name);
    s.entities.push({
      ...common,
      kind: "Location",
      id: l.id,
      name: l.name,
      environment: { state: "UNKNOWN" },
    });
    cues.places.push({
      location: l.id,
      text: l.description,
      ...(l.trail?.trim() ? { trail: l.trail.trim() } : {}),
    });
  }
  for (const r of p.roads) {
    if (
      r.from === r.to ||
      s.entities.some(
        (e) =>
          e.kind === "Route" &&
          ((e.from === r.from && e.to === r.to) ||
            (e.from === r.to && e.to === r.from)),
      )
    )
      throw new ConstructionFault(
        "duplicate road",
        JSON.stringify({
          from: r.from,
          to: r.to,
          seconds: r.seconds,
          reason: r.from === r.to ? "首尾相同" : "已有双向道路或本批重复",
        }),
      );
    for (const [from, to] of [
      [r.from, r.to],
      [r.to, r.from],
    ] as const)
      s.entities.push({
        ...common,
        kind: "Route",
        id: uid(),
        from,
        to,
        seconds: r.seconds,
        distanceCm: r.seconds * 100,
        condition: "clear",
        cost: 0,
        discovery: "visible",
      });
  }
  for (let i = 0; i < p.places.length; i++)
    for (const r of p.roads) {
      if (reachable.has(r.from)) reachable.add(r.to);
      if (reachable.has(r.to)) reachable.add(r.from);
    }
  if (p.places.some((l) => !reachable.has(l.id)))
    throw Error("unreachable place");
  for (const feature of p.features ?? []) {
    if (!reachable.has(feature.at))
      throw new ConstructionFault("物件所在地点不存在", feature.at);
    if (
      story.labels.some((l) => l.label === feature.name) ||
      p.jobs.some((j) => j.label === feature.name) ||
      cues.features?.some((f) => f.at === feature.at && f.name === feature.name)
    )
      throw new ConstructionFault("同地物件或随身物品重名", feature.name);
    (cues.features ??= []).push(feature);
  }
  for (const a of p.people) {
    if (!reachable.has(a.at))
      throw new ConstructionFault(
        "新居民地点不存在",
        JSON.stringify({ id: a.id, at: a.at, related: a.related }),
      );
    if (a.related === a.id)
      throw new ConstructionFault(
        "新居民关系不能指向自身",
        JSON.stringify({ id: a.id, at: a.at, related: a.related }),
      );
    if (!cast(a.related) && !p.people.some((b) => b.id === a.related))
      throw new ConstructionFault(
        "新居民关联人物不存在",
        JSON.stringify({ id: a.id, at: a.at, related: a.related }),
      );
    unique(a.alias);
    if (a.alias !== a.name) unique(a.name);
    s.entities.push(
      {
        ...common,
        kind: "Actor",
        id: a.id,
        name: a.name,
        location: a.at,
        body: { state: "UNKNOWN" },
        skills: [],
        goals: [],
        schedule: [],
      },
      {
        ...common,
        kind: "Relationship",
        id: uid(),
        from: a.id,
        to: a.related,
        relation: "social",
        familiarity: 50,
        affinity: 50,
        trust: 50,
        suspicion: 0,
        debt: 0,
        history: [],
      },
    );
    econ.accounts.push({ actor: a.id, coins: 20, capacityGrams: 5000 });
    (story.cast ??= []).push({
      speaker: a.id,
      alias: a.alias,
      intro: a.intro,
      persona: (a.background + " " + a.relation).slice(0, 200),
      facts: [
        {
          id: uid(),
          topic: "LOCAL_AREA",
          question: "请问怎么称呼？",
          introducesName: true,
          line: a.greeting,
        },
      ],
    });
  }
  const reserved = new Map<string, number>();
  for (const o of econ.offers)
    if (
      o.holder === story.listener &&
      !story.completedDeliveries?.includes(o.item)
    )
      reserved.set(o.recipient, (reserved.get(o.recipient) ?? 0) + o.price);
  for (const j of p.jobs) {
    reserved.set(j.recipient, (reserved.get(j.recipient) ?? 0) + j.reward);
    const seller = cast(j.seller),
      receiver = cast(j.recipient);
    if (
      !seller ||
      seller.stock ||
      !receiver ||
      seller === receiver ||
      econ.accounts.find((a) => a.actor === j.recipient)!.coins <
        reserved.get(j.recipient)!
    )
      throw Error("invalid exchange");
    if (cues.features?.some((f) => f.name === j.label))
      throw new ConstructionFault("物品与场景物件重名", j.label);
    unique(j.label);
    seller.stock = j.id;
    seller.stockText = "旁边放着" + j.label + "。";
    seller.facts.push({
      id: uid(),
      topic: "WORK",
      requiresStock: true,
      question: j.label + "怎么卖？",
      line: j.pitch,
    });
    receiver.facts.unshift({
      id: uid(),
      topic: "WORK",
      question: j.label + "交到后如何处理？",
      line: j.done,
      delivered: j.id,
    });
    story.labels.push({ type: j.id, label: j.label, detail: j.detail });
    s.entities.push({
      ...common,
      kind: "Item",
      id: j.id,
      type: j.id,
      owner: j.seller,
      holder: j.seller,
      quantity: 1,
      grams: 50,
      quality: 70,
    });
    econ.offers.push(
      {
        holder: j.seller,
        recipient: story.listener,
        item: j.id,
        label: j.label,
        price: j.price,
        seconds: 2,
      },
      {
        holder: story.listener,
        recipient: j.recipient,
        item: j.id,
        label: j.label,
        price: j.reward,
        seconds: 2,
      },
    );
  }
  index(s);
}
export function restore(db: DatabaseSync, s: State) {
  for (const row of db
    .prepare(
      "SELECT serial,data FROM world_release WHERE revision=? ORDER BY serial",
    )
    .all(s.revision))
    extend(s, JSON.parse(String(row.data)), Number(row.serial));
}
export function install(
  db: DatabaseSync,
  s: State,
  p: Patch & { openedTrail?: string; prioritizeExit?: boolean },
  batch: string,
) {
  if (!db.isTransaction) throw Error("no transaction");
  if (p.openedTrail) p = { ...p, prioritizeExit: true };
  const row = db
    .prepare("INSERT INTO world_release(revision,data,batch) VALUES(?,?,?)")
    .run(s.revision, JSON.stringify(p), batch);
  extend(s, p, Number(row.lastInsertRowid));
  initialize(db, s.story!);
  db.prepare("UPDATE snapshot SET current=?").run(JSON.stringify(s));
}
