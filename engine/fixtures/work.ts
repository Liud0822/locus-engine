import { travel, cues } from "./travel.ts";
import { shop } from "./trade.ts";
import type { Work } from "../src/core/work.ts";
import type { Contracts as C } from "../src/contracts/index.ts";

// Synthetic employment agreement, shipment, wages and remote control scene.
export function employment() {
  const data = travel();
  const world = data.find((e) => e.kind === "World")!;
  delete world.clock;
  const shipment = data.find((e) => e.kind === "Item")!;
  shipment.holder = "visitor";
  shipment.grams = 50;
  const economy = shop();
  economy.offers = [];
  economy.accounts[1]!.coins = 100;
  const job: Work = {
    worker: "visitor",
    employer: "he",
    shipment: shipment.id,
    location: "yard",
    months: 3,
    wage: 10,
    board: 2,
    expected: 3,
  };
  const remote: C["Entity"][] = [
    {
      kind: "Location",
      schemaVersion: "1.1",
      id: "farm",
      name: "田尾农舍",
      environment: { state: "UNKNOWN" },
    },
    {
      kind: "Actor",
      schemaVersion: "1.1",
      id: "lin",
      name: "林婶",
      location: "farm",
      body: { state: "UNKNOWN" },
      skills: [],
      goals: [],
      schedule: ["remote"],
    },
    {
      kind: "Event",
      schemaVersion: "1.1",
      id: "remote",
      actors: ["lin"],
      local: {
        actor: "lin",
        location: "farm",
        actions: ["WAIT"],
        remaining: 1,
      },
      condition: "always",
      priority: 1,
      phase: "PLANNED",
      effects: [],
    },
  ];
  return { data: [...data, ...remote], cues, economy, job };
}
