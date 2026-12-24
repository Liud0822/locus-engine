import { Ajv2020 } from "ajv/dist/2020.js";
import { type Static, Type as T } from "@sinclair/typebox";
import * as messages from "./messages.ts";
import { Entity, Deferred, Change, obj, sha, text } from "./world.ts";
const Scenario = obj({
  source: sha,
  round: T.Literal(48),
  conversion: T.Literal(1),
  roadmapFacts: T.Array(text),
  testOnly: T.Array(Entity),
});
export const schemas = { ...messages, Deferred, Change, Entity, Scenario };
export type Contracts = {
  [K in keyof typeof schemas]: Static<(typeof schemas)[K]>;
};
const ajv = new Ajv2020({ strict: true });
const checks = new Map(
  Object.entries(schemas).map(([name, schema]) => [name, ajv.compile(schema)]),
);
export function valid<K extends keyof Contracts>(
  key: K,
  value: unknown,
): value is Contracts[K] {
  return checks.get(key)!(value);
}
