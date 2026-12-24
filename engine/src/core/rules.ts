import { checkEconomy, type Economy } from "./trade.ts";
import { Type as T, type Static } from "@sinclair/typebox";
import { Ajv2020 } from "ajv/dist/2020.js";
import { obj, id, tag, num, Change, Entity } from "../contracts/world.ts";
import type { Contracts as C } from "../contracts/index.ts";

const token = T.Union([
  T.Integer({
    minimum: -Number.MAX_SAFE_INTEGER,
    maximum: Number.MAX_SAFE_INTEGER,
  }),
  tag(
    "clock",
    "roll",
    "add",
    "sub",
    "mul",
    "div",
    "min",
    "max",
    "eq",
    "gt",
    "gte",
    "lt",
    "lte",
    "ne",
    "and",
    "or",
    "not",
  ),
  obj({ trust: id }),
]);
const PlanSchema = obj({
  rule: id,
  guard: T.Array(token, { minItems: 1, maxItems: 64 }),
  changes: T.Array(Change, { minItems: 1, maxItems: 64 }),
});
export type Plan = Static<typeof PlanSchema>;
const ajv = new Ajv2020({ strict: true });
const checkPlan = ajv.compile(PlanSchema);
const checkEntities = ajv.compile(T.Array(Entity));
export type Cues = {
  features?: { at: string; name: string; detail: string }[];
  places: {
    location: string;
    text: string;
    trail?: string;
    openedExit?: string;
  }[];
  sounds: { event: string; text: string }[];
};
export type State = {
  story?: import("./story.ts").StoryState;
  work?: import("./work.ts").Work;
  economy?: Economy;
  cues?: Cues;
  transit?: { actor: string; route: string; remaining: number }[];
  revision: number;
  entities: C["Entity"][];
  contacts: { actor: string; knowledge: string }[];
};

function integer(n: number) {
  if (!Number.isSafeInteger(n)) throw Error("unsafe integer");
  return n;
}

export function index(state: State) {
  if (!checkEntities(state.entities)) throw Error("invalid entity");
  const table = new Map(state.entities.map((e) => [e.id, e]));
  if (table.size !== state.entities.length) throw Error("duplicate id");
  if (state.economy) checkEconomy(state.economy, table);
  const worlds = state.entities.filter((e) => e.kind === "World");
  const world = worlds[0];
  if (!world || worlds.length !== 1) throw Error("world count");
  function ref<K extends C["Entity"]["kind"]>(id: string, kind: K) {
    const e = table.get(id);
    if (!e || e.kind !== kind) throw Error("invalid reference");
    return e as Extract<C["Entity"], { kind: K }>;
  }
  const finished = new Set<string>();
  for (const e of state.entities) {
    switch (e.kind) {
      case "World":
        ref(e.root, "Location");
        break;
      case "Location": {
        let node = e;
        const path = new Set<string>();
        while (node.parentId && !finished.has(node.id)) {
          if (path.has(node.id)) throw Error("parent cycle");
          path.add(node.id);
          node = ref(node.parentId, "Location");
        }
        for (const key of path) finished.add(key);
        break;
      }
      case "Skill":
        break;
      case "Faction":
        ref(e.region, "Location");
        for (const key of e.members) ref(key, "Actor");
        for (const key of e.sources) ref(key, "Knowledge");
        break;
      case "Authority":
        if (!table.has(e.source)) throw Error("invalid source");
        for (const key of e.effects) ref(key, "Effect");
        if (e.requires.length) throw Error("unsupported prerequisites");
        break;
      case "Actor":
        ref(e.location, "Location");
        for (const key of e.skills) ref(key, "Skill");
        for (const key of e.schedule) ref(key, "Event");
        if (e.goals.length) throw Error("unsupported actor links");
        break;
      case "Relationship":
        ref(e.from, "Actor");
        ref(e.to, "Actor");
        if (e.history.length) throw Error("unsupported history");
        break;
      case "Knowledge":
        for (const key of e.related) ref(key, "Knowledge");
        break;
      case "Route":
        ref(e.from, "Location");
        ref(e.to, "Location");
        break;
      case "Item":
        ref(e.owner, "Actor");
        ref(e.holder, "Actor");
        break;
      case "Facility":
        ref(e.location, "Location");
        if (e.actions.length) throw Error("unsupported actions");
        break;
      case "Event":
        if ((e.due === undefined) === !e.local)
          throw Error("ambiguous event timing");
        if (e.local) {
          ref(e.local.actor, "Actor");
          ref(e.local.location, "Location");
        }
        for (const key of e.actors) ref(key, "Actor");
        for (const key of e.effects) ref(key, "Effect");
        break;
      case "Effect":
        checkChange(e.change);
        break;
      case "Dialogue": {
        const g = e.graph,
          nodes = new Set(g.nodes.map((n) => n.nodeId));
        if (nodes.size !== g.nodes.length || !nodes.has(g.fallback))
          throw Error("invalid graph");
        for (const entry of g.entries)
          if (!nodes.has(entry.target)) throw Error("invalid entry");
        for (const n of g.nodes) {
          for (const edge of n.edges)
            if (!nodes.has(edge)) throw Error("invalid edge");
          for (const key of n.effects) ref(key, "Effect");
        }
        break;
      }
      default:
        throw Error("unsupported entity");
    }
  }
  function checkChange(c: C["Change"]) {
    if (c.op === "ADVANCE") return;
    ref(c.actor, "Actor");
    if (c.op === "MOVE") ref(c.to, "Location");
    else ref(c.knowledge, "Knowledge");
  }
  for (const c of state.contacts) checkChange({ ...c, op: "CONTACT" });
  return { world, ref, checkChange };
}

// Internal, already adjudicated rule plans only. This never accepts player-supplied effects.
export function evaluate(input: State, plan: Plan) {
  if (!checkPlan(plan)) throw Error("invalid plan");
  const state = structuredClone(input);
  const { world, ref, checkChange } = index(state);
  const stack: (number | boolean)[] = [];
  const number = () => {
    const v = stack.pop();
    if (typeof v !== "number") throw Error("number required");
    return v;
  };
  const bool = () => {
    const v = stack.pop();
    if (typeof v !== "boolean") throw Error("boolean required");
    return v;
  };
  for (const token of plan.guard) {
    if (typeof token === "number") {
      stack.push(token);
      continue;
    }
    if (typeof token === "object") {
      stack.push(ref(token.trust, "Relationship").trust);
      continue;
    }
    if (token === "clock") {
      if (world.clock === undefined) throw Error("legacy clock required");
      stack.push(world.clock);
      continue;
    }
    if (token === "roll") {
      world.seed = (Math.imul(world.seed, 1664525) + 1013904223) >>> 0;
      stack.push(world.seed % 100);
      continue;
    }
    if (token === "not") {
      stack.push(!bool());
      continue;
    }
    if (token === "and" || token === "or") {
      const b = bool(),
        a = bool();
      stack.push(token === "and" ? a && b : a || b);
      continue;
    }
    const b = number(),
      a = number();
    switch (token) {
      case "add":
        stack.push(integer(a + b));
        break;
      case "sub":
        stack.push(integer(a - b));
        break;
      case "mul":
        stack.push(integer(a * b));
        break;
      case "div":
        if (!b) throw Error("division by zero");
        stack.push(Number(BigInt(a) / BigInt(b)));
        break;
      case "min":
        stack.push(Math.min(a, b));
        break;
      case "max":
        stack.push(Math.max(a, b));
        break;
      case "eq":
        stack.push(a === b);
        break;
      case "ne":
        stack.push(a !== b);
        break;
      case "lt":
        stack.push(a < b);
        break;
      case "lte":
        stack.push(a <= b);
        break;
      case "gt":
        stack.push(a > b);
        break;
      case "gte":
        stack.push(a >= b);
        break;
    }
  }
  if (stack.length !== 1) throw Error("invalid expression");
  const passed = bool();
  for (const c of plan.changes) {
    checkChange(c);
    if (!passed) continue;
    switch (c.op) {
      case "ADVANCE":
        if (world.clock === undefined) throw Error("legacy clock required");
        world.clock = integer(world.clock + c.seconds);
        break;
      case "MOVE":
        ref(c.actor, "Actor").location = c.to;
        break;
      case "CONTACT":
        if (
          !state.contacts.some(
            (x) => x.actor === c.actor && x.knowledge === c.knowledge,
          )
        )
          state.contacts.push({ actor: c.actor, knowledge: c.knowledge });
        break;
    }
  }
  state.revision = integer(state.revision + 1);
  return { state, passed };
}
