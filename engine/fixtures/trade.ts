import { travel } from "./travel.ts";
import type { Economy } from "../src/core/trade.ts";

// Entirely fictional overlay. Neither a sale nor a deposit is a world fact.
export function goods() {
  const data = travel();
  data.push({
    kind: "Item",
    id: "parcel",
    schemaVersion: "1.1",
    type: "parcel",
    quantity: 1,
    owner: "visitor",
    holder: "he",
    grams: 50,
    quality: 50,
  });
  return data;
}
export function shop(): Economy {
  return {
    accounts: [
      { actor: "visitor", coins: 12, capacityGrams: 250 },
      { actor: "he", coins: 0, capacityGrams: 500 },
    ],
    offers: [
      {
        recipient: "visitor",
        holder: "he",
        item: "cloth",
        label: "布",
        price: 5,
        seconds: 5,
      },
      {
        recipient: "visitor",
        holder: "he",
        item: "parcel",
        label: "包袱",
        price: 0,
        seconds: 1,
      },
    ],
  };
}
