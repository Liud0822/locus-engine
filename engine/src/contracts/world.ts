import { Type as T, type TProperties, type Static } from "@sinclair/typebox";
export const obj = <P extends TProperties>(p: P) =>
  T.Object(p, { additionalProperties: false });
export const text = T.String({ pattern: "\\S" }),
  id = T.String({ pattern: "^[a-z0-9-]{1,48}$" }),
  ids = T.Array(id);
export const num = T.Integer({ minimum: 0, maximum: Number.MAX_SAFE_INTEGER }),
  score = T.Integer({ minimum: 0, maximum: 100 });
export const tag = <S extends string>(...values: S[]) =>
  T.Union(values.map((v) => T.Literal(v)));
export const Deferred = T.Union([
  obj({ state: tag("UNBUILT", "UNKNOWN", "NOT_APPLICABLE") }),
  obj({ state: T.Literal("KNOWN"), value: T.Union([num, T.Boolean(), ids]) }),
]);
const entity = <S extends string, P extends TProperties>(kind: S, p: P) =>
  obj({ id, kind: T.Literal(kind), schemaVersion: T.Literal("1.1"), ...p });
export const sha = T.String({ pattern: "^[a-f0-9]{40}$" });
export const Graph = obj({
  graphId: id,
  version: num,
  entries: T.Array(obj({ target: id, condition: id, priority: num }), {
    minItems: 1,
  }),
  fallback: id,
  nodes: T.Array(
    obj({
      nodeId: id,
      kind: tag(
        "SPEECH",
        "CHOICE",
        "CONDITION",
        "CHECK",
        "KNOWLEDGE",
        "EFFECT",
        "EVENT",
        "JUMP",
        "END",
        "INTERRUPT",
      ),
      edges: ids,
      condition: id,
      effects: ids,
      line: T.Optional(text),
      once: T.Optional(obj({ key: id, scope: tag("WORLD", "ACTOR", "PAIR") })),
    }),
    { minItems: 1 },
  ),
});
export const Change = T.Union([
  obj({ op: T.Literal("MOVE"), actor: id, to: id }),
  obj({ op: T.Literal("CONTACT"), actor: id, knowledge: id }),
  obj({ op: T.Literal("ADVANCE"), seconds: num }),
]);
export const Entity = T.Union([
  entity("World", {
    clock: T.Optional(num),
    calendar: id,
    root: id,
    contentVersion: num,
    ruleVersion: num,
    canon: sha,
    seed: num,
  }),
  entity("Location", {
    name: text,
    parentId: T.Optional(id),
    environment: Deferred,
  }),
  entity("Route", {
    from: id,
    to: id,
    distanceCm: num,
    seconds: num,
    condition: id,
    cost: num,
    discovery: id,
  }),
  entity("Actor", {
    name: text,
    location: id,
    body: Deferred,
    skills: ids,
    goals: ids,
    schedule: ids,
  }),
  entity("Item", {
    type: id,
    quantity: T.Integer({ minimum: 1, maximum: Number.MAX_SAFE_INTEGER }),
    quality: score,
    grams: num,
    owner: id,
    holder: id,
  }),
  entity("Facility", { location: id, status: id, capacity: num, actions: ids }),
  entity("Faction", { region: id, members: ids, sources: ids }),
  entity("Relationship", {
    from: id,
    to: id,
    relation: id,
    familiarity: score,
    affinity: score,
    trust: score,
    suspicion: score,
    debt: num,
    history: ids,
  }),
  entity("Knowledge", {
    topic: id,
    statement: text,
    verified: Deferred,
    related: ids,
    condition: id,
  }),
  entity("Dialogue", { topic: id, graph: Graph }),
  entity("Skill", { maxLevel: num, growth: id }),
  entity("Authority", { source: id, requires: ids, effects: ids, cost: num }),
  entity("Event", {
    actors: ids,
    condition: id,
    due: T.Optional(num),
    local: T.Optional(
      obj({
        actor: id,
        location: id,
        actions: T.Array(tag("MOVE", "WAIT", "BUY", "PICKUP"), { minItems: 1 }),
        remaining: num,
      }),
    ),
    priority: num,
    phase: tag("PLANNED", "DONE", "CANCELLED"),
    effects: ids,
  }),
  entity("Effect", {
    change: Change,
    expires: num,
    stack: tag("REPLACE", "ADD"),
  }),
]);
export type WorldEntity = Static<typeof Entity>;
