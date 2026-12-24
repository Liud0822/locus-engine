import { Type as T, type Static } from "@sinclair/typebox";
import { Ajv2020 } from "ajv/dist/2020.js";
import { Story, speakers } from "../core/story.ts";
import { EconomySchema } from "../core/trade.ts";
import { schema as Work } from "../core/work.ts";
import { Entity, obj, id, text, num } from "../contracts/world.ts";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { Ledger } from "../storage/ledger.ts";

const Scene = obj({
  version: id,
  testOnly: T.Literal(true),
  slot: id,
  profiles: T.Array(obj({ id, name: text, coins: num }), { minItems: 1 }),
  entities: T.Array(Entity),
  economy: EconomySchema,
  work: T.Optional(Work),
  story: Story,
  cues: obj({
    places: T.Array(obj({ location: id, text, trail: T.Optional(text) })),
    sounds: T.Array(obj({ event: id, text })),
  }),
});
export type SceneData = Static<typeof Scene>;
const valid = new Ajv2020({ strict: true }).compile<SceneData>(Scene);
export function loadScene(dir: string, version: string) {
  if (!/^[a-z0-9-]{1,48}$/.test(version)) throw Error("invalid version");
  const scene: unknown = JSON.parse(
    readFileSync(join(dir, version + ".json"), "utf8"),
  );
  if (!valid(scene) || scene.version !== version) throw Error("invalid scene");
  return scene;
}
export function bind(original: SceneData, actor: string) {
  if (!valid(original)) throw Error("bad definition");
  const scene = structuredClone(original);
  const { entities, economy, story, work, slot } = scene;
  const profile = scene.profiles.find((p) => p.id === actor);
  if (!profile || scene.profiles.filter((p) => p.id === actor).length !== 1)
    throw Error("unknown actor");
  const replace = (value: string) => (value === slot ? actor : value);
  const player = entities.find((e) => e.id === slot);
  if (player?.kind !== "Actor") throw Error("missing actor");
  player.id = actor;
  player.name = profile.name;
  for (const e of entities) {
    switch (e.kind) {
      case "Item":
        e.owner = replace(e.owner);
        e.holder = replace(e.holder);
        break;
      case "Event":
        e.actors = e.actors.map(replace);
        if (!e.local) throw Error("legacy event");
        e.local.actor = replace(e.local.actor);
        break;
      case "Relationship":
        e.from = replace(e.from);
        e.to = replace(e.to);
        break;
      case "Actor":
      case "World":
      case "Location":
      case "Route":
        break;
      default:
        throw Error("unsupported scene entity");
    }
  }
  for (const account of economy.accounts)
    if (account.actor === slot) {
      account.actor = actor;
      account.coins = profile.coins;
    }
  for (const offer of economy.offers) {
    offer.holder = replace(offer.holder);
    offer.recipient = replace(offer.recipient);
  }
  if (work) {
    work.worker = replace(work.worker);
    work.employer = replace(work.employer);
    if (
      work.settlement ||
      work.worker !== actor ||
      !entities.some((e) => e.kind === "Actor" && e.id === work.employer) ||
      !entities.some(
        (e) =>
          e.kind === "Item" &&
          e.id === work.shipment &&
          e.owner === work.employer &&
          e.holder === actor,
      )
    )
      throw Error("invalid job");
  }
  const castIds = new Set<string>();
  const factIds = new Set<string>();
  for (const spec of speakers(story)) {
    if (
      castIds.has(spec.speaker) ||
      !entities.some(
        (e) => e.kind === "Actor" && e.id === spec.speaker && e.id !== actor,
      ) ||
      (spec.stock &&
        !entities.some((e) => e.kind === "Item" && e.id === spec.stock))
    )
      throw Error("invalid speaker");
    const delivery = spec.delivery;
    if (delivery) {
      if (
        !economy.offers.some(
          (o) =>
            o.item === delivery.item &&
            o.holder === actor &&
            o.recipient === spec.speaker,
        ) ||
        !entities.some(
          (e) =>
            e.kind === "Item" &&
            e.id === delivery.item &&
            (e.holder === actor ||
              economy.offers.some(
                (o) =>
                  o.item === e.id &&
                  o.holder === e.holder &&
                  o.recipient === actor,
              )),
        )
      )
        throw Error("invalid delivery binding");
      for (const stage of ["before", "after"] as const) {
        const overrides = new Set<string>();
        for (const line of delivery[stage].lines) {
          const fact = spec.facts.find((f) => f.id === line.fact);
          if (
            !fact ||
            (fact.stage && fact.stage !== stage) ||
            overrides.has(line.fact)
          )
            throw Error("invalid dialogue override");
          overrides.add(line.fact);
        }
      }
    } else if (spec.facts.some((f) => f.stage))
      throw Error("missing delivery binding");
    castIds.add(spec.speaker);
    const seen = new Set<string>();
    const questions = new Set<string>();
    for (const fact of spec.facts) {
      if (
        factIds.has(fact.id) ||
        seen.has(fact.id) ||
        (fact.after && !seen.has(fact.after))
      )
        throw Error("invalid fact dependency");
      if (fact.question) {
        if (questions.has(fact.question)) throw Error("duplicate question");
        questions.add(fact.question);
      }
      seen.add(fact.id);
      factIds.add(fact.id);
    }
  }
  const frontierIds = new Set<string>();
  for (const frontier of story.frontiers ?? []) {
    if (frontierIds.has(frontier.id)) throw Error("duplicate frontier");
    frontierIds.add(frontier.id);
    if (
      frontier.on === "DELIVER" &&
      !entities.some((e) => e.kind === "Item" && e.id === frontier.target)
    )
      throw Error("invalid frontier target");
    if (frontier.on === "TALK_FACT" && !factIds.has(frontier.target))
      throw Error("invalid frontier target");
  }
  const matterIds = new Set<string>();
  for (const m of story.matters ?? []) {
    if (
      matterIds.has(m.id) ||
      m.people.some((k) => !castIds.has(k)) ||
      m.evidence.some((k) => !factIds.has(k)) ||
      Boolean(m.item) !== Boolean(m.delivered) ||
      (m.item && !entities.some((e) => e.kind === "Item" && e.id === m.item))
    )
      throw Error("invalid local matter");
    matterIds.add(m.id);
  }
  return scene;
}
export function openLedger(
  file: string,
  scene: SceneData,
  actor: string,
  mode: "create" | "resume" | "readonly" = "create",
) {
  const s = bind(scene, actor);
  return new Ledger(
    file,
    s.entities,
    s.cues,
    s.economy,
    s.work,
    { ...s.story, listener: actor, meetings: 0, said: [] },
    mode,
  );
}
