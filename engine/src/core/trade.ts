import { Type as T, type Static } from "@sinclair/typebox";
import { Ajv2020 } from "ajv/dist/2020.js";
import { id, num, obj, text } from "../contracts/world.ts";
import type { Contracts as C } from "../contracts/index.ts";
import type { State } from "./rules.ts";

const positive = T.Integer({ minimum: 1, maximum: Number.MAX_SAFE_INTEGER });
export const EconomySchema = obj({
  accounts: T.Array(obj({ actor: id, coins: num, capacityGrams: num })),
  offers: T.Array(
    obj({
      recipient: id,
      holder: id,
      item: id,
      label: text,
      price: num,
      seconds: positive,
    }),
  ),
});
export type Economy = Static<typeof EconomySchema>;
const validate = new Ajv2020({ strict: true }).compile(EconomySchema);
type Entity = C["Entity"];
type Item = Extract<Entity, { kind: "Item" }>;
type Order = Extract<C["Request"], { action: "BUY" | "PICKUP" | "DELIVER" }>;
function safe(n: number) {
  if (!Number.isSafeInteger(n) || n < 0) throw Error("invalid asset amount");
  return n;
}
export function checkEconomy(e: Economy, table: Map<string, Entity>) {
  if (!validate(e)) throw Error("invalid economy");
  const actors = new Set(e.accounts.map((a) => a.actor));
  if (actors.size !== e.accounts.length) throw Error("duplicate account");
  for (const actor of actors)
    if (table.get(actor)?.kind !== "Actor") throw Error("invalid account");
  for (const offer of e.offers) {
    if (
      !actors.has(offer.holder) ||
      !actors.has(offer.recipient) ||
      offer.recipient === offer.holder ||
      table.get(offer.item)?.kind !== "Item"
    )
      throw Error("invalid offer");
  }
}
function transfer(state: State, item: Item, quantity: number, buyer: string) {
  const moved = { ...item, quantity, owner: buyer, holder: buyer };
  if (quantity === item.quantity) {
    Object.assign(item, moved);
    return;
  }
  const id = "split-" + state.revision;
  if (state.entities.some((e) => e.id === id)) throw Error("split collision");
  item.quantity -= quantity;
  state.entities.push({ ...moved, id });
}

// Only previously authorized, recipient-specific offers can be matched.
export function prepare(state: State, actor: string, order: Order) {
  const economy = state.economy;
  const fail = (text = "这次没能办成。") => ({ ok: false as const, text });
  if (!economy) return fail();
  const { quantity, label } = order.parameters;
  const people = state.entities.filter((e) => e.kind === "Actor");
  const items = state.entities.filter((e) => e.kind === "Item");
  if (order.action === "DELIVER") {
    const me = people.find((p) => p.id === actor);
    if (!me || state.transit?.some((t) => t.actor === actor)) return fail();
    const matches = economy.offers.filter((o) => {
      if (o.holder !== actor || o.label !== label) return false;
      const receiver = people.find((p) => p.id === o.recipient);
      return (
        receiver?.location === me.location &&
        !state.transit?.some((t) => t.actor === o.recipient)
      );
    });
    const offer = matches[0];
    if (!offer || matches.length !== 1) return fail();
    const carrier = economy.accounts.find((a) => a.actor === actor)!;
    const receiver = economy.accounts.find((a) => a.actor === offer.recipient)!;
    const item = items.find((e) => e.id === offer.item)!;
    if (item.holder !== actor || quantity > item.quantity) return fail();
    const reward = safe(quantity * offer.price);
    if (reward > receiver.coins) return fail("对方手头一时凑不出这笔跑腿费。");
    const receiverLoad = items
      .filter((i) => i.holder === offer.recipient)
      .reduce((n, i) => safe(n + safe(i.grams * i.quantity)), 0);
    if (
      safe(receiverLoad + safe(item.grams * quantity)) > receiver.capacityGrams
    )
      return fail("对方腾不出地方收下这批东西。");
    const balance = safe(carrier.coins + reward);
    return {
      ok: true as const,
      seconds: offer.seconds,
      item: item.id,
      finish() {
        const complete = quantity === item.quantity;
        transfer(state, item, quantity, offer.recipient);
        if (complete && state.story && actor === state.story.listener) {
          const done = (state.story.completedDeliveries ??= []);
          if (!done.includes(item.id)) done.push(item.id);
        }
        receiver.coins -= reward;
        carrier.coins = balance;
        return (
          "你把" +
          label +
          "交给了对方。" +
          (reward ? "对方点清后付了你 " + reward + " 文。" : "")
        );
      },
    };
  }
  const matches = economy.offers.filter(
    (o) => o.recipient === actor && o.label === label,
  );
  const offer = matches[0];
  if (!offer || matches.length !== 1) return fail();
  const buyer = economy.accounts.find((a) => a.actor === actor)!;
  const seller = economy.accounts.find((a) => a.actor === offer.holder)!;
  const item = items.find((e) => e.id === offer.item)!;
  if (
    state.transit?.some((t) => t.actor === actor || t.actor === seller.actor) ||
    people.find((p) => p.id === actor)!.location !==
      people.find((p) => p.id === seller.actor)!.location ||
    item.holder !== seller.actor ||
    quantity > item.quantity
  )
    return fail();
  let total = 0;
  if (order.action === "BUY") {
    if (item.owner !== seller.actor || offer.price === 0) return fail();
    total = safe(quantity * offer.price);
    if (total > order.parameters.budget) return fail("你没有按这个价钱成交。");
    if (total > buyer.coins) return fail("你摸了摸钱袋，钱不够。");
  } else if (item.owner !== actor || offer.price !== 0) return fail();
  const balance = safe(seller.coins + total);
  const load = items
    .filter((i) => i.holder === actor)
    .reduce((n, i) => safe(n + safe(i.grams * i.quantity)), 0);
  if (safe(load + safe(item.grams * quantity)) > buyer.capacityGrams)
    return fail("你试着抬了抬，没能拿动。");
  return {
    ok: true as const,
    seconds: offer.seconds,
    finish() {
      transfer(state, item, quantity, actor);
      buyer.coins -= total;
      seller.coins = balance;
      return order.action === "BUY"
        ? "你付了钱，把货接到手里。"
        : "你接过了寄放的东西。";
    },
  };
}
