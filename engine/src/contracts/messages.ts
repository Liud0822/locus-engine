import { Type as T, type Static, type TSchema } from "@sinclair/typebox";
import {
  obj,
  text,
  id,
  ids,
  num,
  tag,
  sha,
  Change,
  Graph,
  score,
} from "./world.ts";
const common = { version: tag("1.1", "1.2", "1.3"), requestId: id },
  base = { ...common, expectedRevision: num };
const order = {
  label: text,
  quantity: T.Integer({ minimum: 1, maximum: Number.MAX_SAFE_INTEGER }),
};
const action = <S extends string, P extends TSchema>(name: S, parameters: P) =>
  obj({
    ...base,
    mode: T.Literal("STRUCTURED"),
    action: T.Literal(name),
    parameters,
    stopOn: T.Optional(T.Array(tag("ENCOUNTER", "OBSTACLE"))),
    fallbackText: T.Optional(text),
  });
const topic = tag("LOCAL_AREA", "WORK");
const original = [
  "MOVE",
  "OBSERVE",
  "WAIT",
  "GATHER_INFORMATION",
  "TALK",
  "DIALOGUE_SELECT",
  "DIALOGUE_END",
] as const;
export const Catalog = T.Union([
  obj({
    version: T.Literal("1.3"),
    actions: T.Array(tag(...original, "WORK")),
    free: T.Literal(true),
  }),
  obj({
    version: T.Literal("1.1"),
    actions: T.Array(tag(...original)),
    free: T.Literal(true),
  }),
  obj({
    version: T.Literal("1.2"),
    actions: T.Array(tag(...original, "BUY", "PICKUP", "DELIVER")),
    free: T.Literal(true),
  }),
]);
export const Request = T.Union([
  obj({
    ...base,
    version: T.Literal("1.3"),
    mode: T.Literal("STRUCTURED"),
    action: T.Literal("WORK"),
    parameters: obj({
      months: T.Integer({ minimum: 1, maximum: Number.MAX_SAFE_INTEGER }),
    }),
  }),
  obj({ ...base, mode: T.Literal("FREE"), text }),
  obj({
    ...base,
    version: T.Literal("1.2"),
    mode: T.Literal("STRUCTURED"),
    action: T.Literal("BUY"),
    parameters: obj({ ...order, budget: num }),
  }),
  obj({
    ...base,
    version: T.Literal("1.2"),
    mode: T.Literal("STRUCTURED"),
    action: T.Literal("PICKUP"),
    parameters: obj(order),
  }),
  obj({
    ...base,
    version: T.Literal("1.2"),
    mode: T.Literal("STRUCTURED"),
    action: T.Literal("DELIVER"),
    parameters: obj(order),
  }),
  action("MOVE", obj({ destination: text })),
  action("OBSERVE", obj({ focus: T.Optional(text) })),
  action("WAIT", obj({ seconds: num })),
  action("GATHER_INFORMATION", obj({ topic, durationLimit: num, budget: num })),
  action("TALK", obj({ target: text, topic, factId: T.Optional(id) })),
  action("DIALOGUE_SELECT", obj({ reply: text })),
  action("DIALOGUE_END", obj({})),
]);
const perception = T.Array(
  obj({ type: tag("VISUAL", "AUDITORY", "TACTILE", "OLFACTORY"), text }),
);
export const View = obj({ perception });
export const Response = obj({
  ...common,
  revision: num,
  status: tag(
    "SUCCESS",
    "FAILED",
    "INTERRUPTED",
    "PENDING",
    "UNSUPPORTED",
    "INVALID",
    "STALE",
  ),
  elapsedSeconds: num,
  perception,
});
const versions = obj({ content: num, rules: num, impression: num, graph: num });
export const Candidate = obj({
  requestId: id,
  revision: num,
  versions,
  steps: T.Array(obj({ seconds: num, changes: T.Array(Change), perception })),
});
export const Receipt = obj({
  request: Request,
  fingerprint: text,
  before: num,
  after: num,
  versions,
  canon: sha,
  engine: text,
  seed: num,
  events: ids,
  decision: T.Union([Candidate, obj({ rules: ids })]),
  result: Response,
  published: T.Boolean(),
});
export const Session = obj({
  sessionId: id,
  speakerId: id,
  listenerId: id,
  graphVersion: num,
  cursor: id,
  status: tag("ACTIVE", "ENDED", "INTERRUPTED"),
  choices: T.Array(obj({ reply: text, target: id })),
  revision: num,
});
export const Progress = obj({
  speaker: id,
  listener: id,
  topic: id,
  said: ids,
  effects: ids,
  lastClock: num,
});
export const Holding = obj({
  actor: id,
  knowledge: id,
  source: id,
  clock: T.Optional(num),
  confidence: score,
  verified: T.Boolean(),
});
export const Impression = obj({
  observer: id,
  subject: id,
  tags: ids,
  evidence: T.Array(id, { minItems: 1 }),
  throughSeq: num,
  version: num,
});
export const Interaction = obj({
  eventId: id,
  seq: num,
  revision: num,
  clock: T.Optional(num),
  requestId: id,
  actors: ids,
  witnesses: ids,
  contacts: T.Array(Holding),
  effects: ids,
});
const scope = obj({ instance: id, speaker: id, listener: id, topic: id });
const range = { jobId: id, scope, throughSeq: num, baseVersions: versions };
export const Job = obj({
  ...range,
  fromSeqExclusive: num,
  status: tag("READY", "LEASED", "DONE", "FAILED"),
  retries: num,
  leaseUntil: T.Optional(num),
});
export const Patch = obj({
  ...range,
  evidence: T.Array(id, { minItems: 1 }),
  addTags: ids,
  future: Graph,
});
export type ActionRequest = Static<typeof Request>;
