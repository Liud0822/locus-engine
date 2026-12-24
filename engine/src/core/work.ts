import { Type as T, type Static } from "@sinclair/typebox";
import { Ajv2020 } from "ajv/dist/2020.js";
import { obj, id, num } from "../contracts/world.ts";
import type { State } from "./rules.ts";
const positive = T.Integer({ minimum: 1, maximum: Number.MAX_SAFE_INTEGER });
export const schema = obj({
  worker: id,
  employer: id,
  location: id,
  shipment: id,
  expected: positive,
  months: positive,
  wage: num,
  board: num,
  settlement: T.Optional(
    obj({
      requestId: id,
      months: positive,
      received: positive,
      gross: num,
      cost: num,
      credited: num,
      paid: T.Boolean(),
    }),
  ),
});
export type Work = Static<typeof schema>;
const valid = new Ajv2020({ strict: true }).compile(schema);
export function checkWork(job: Work) {
  if (!valid(job) || job.worker === job.employer || job.wage < job.board)
    throw Error("invalid agreement");
}
function amount(value: number) {
  if (!Number.isSafeInteger(value) || value < 0) throw Error("invalid payment");
  return value;
}

// Breadth-first, stable declaration order, one activation per rule per action.
type Signal = "completed" | "received" | "counted" | "paid";
type Rule = { id: string; on: Signal; apply: () => Signal | undefined };
export function cascade(initial: Signal, rules: Rule[]) {
  if (
    rules.length > 64 ||
    new Set(rules.map((r) => r.id)).size !== rules.length
  )
    throw Error("invalid rule set");
  const queue = [initial],
    seen = new Set<string>();
  for (const signal of queue) {
    for (const rule of rules) {
      if (rule.on !== signal || seen.has(rule.id)) continue;
      seen.add(rule.id);
      const next = rule.apply();
      if (next) queue.push(next);
    }
  }
  return [...seen];
}

export function work(
  state: State,
  actor: string,
  months: number,
  requestId: string,
) {
  const job = state.work;
  if (!job || job.settlement || actor !== job.worker || months !== job.months)
    return;
  const present = (who: string) =>
    state.entities.some(
      (e) => e.kind === "Actor" && e.id === who && e.location === job.location,
    ) && !state.transit?.some((t) => t.actor === who);
  if (!present(actor) || !present(job.employer)) return;
  const packageItem = state.entities
    .filter((e) => e.kind === "Item")
    .find((e) => e.id === job.shipment);
  if (
    !packageItem ||
    packageItem.owner !== job.employer ||
    packageItem.holder !== actor
  )
    return;
  const employer = state.economy?.accounts.find(
    (a) => a.actor === job.employer,
  );
  const worker = state.economy?.accounts.find((a) => a.actor === actor);
  if (!employer || !worker) throw Error("missing account");
  const gross = amount(months * job.wage),
    cost = amount(months * job.board);
  const record = {
    requestId,
    months,
    received: packageItem.quantity,
    gross,
    cost,
    credited: 0,
    paid: false,
  };
  const events = cascade("completed", [
    {
      id: "receive",
      on: "completed",
      apply: () => {
        const carried = state.entities.reduce(
          (n, e) =>
            e.kind === "Item" && e.holder === job.employer
              ? amount(n + amount(e.quantity * e.grams))
              : n,
          0,
        );
        if (
          amount(carried + amount(packageItem.grams * packageItem.quantity)) >
          employer.capacityGrams
        )
          throw Error("capacity");
        packageItem.holder = job.employer;
        return "received";
      },
    },
    {
      id: "count",
      on: "received",
      apply: () => (record.received === job.expected ? "counted" : undefined),
    },
    {
      id: "pay",
      on: "counted",
      apply: () => {
        record.credited = amount(gross - cost);
        employer.coins = amount(employer.coins - record.credited);
        worker.coins = amount(worker.coins + record.credited);
        record.paid = true;
        return "paid";
      },
    },
  ]);
  job.settlement = record;
  return { events, paid: record.paid };
}
