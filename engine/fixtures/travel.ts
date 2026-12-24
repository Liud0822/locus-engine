import { examples } from "./examples.ts";
import type { Contracts as C } from "../src/contracts/index.ts";
// Synthetic overlay: the visitor can hear the bell four seconds after departure.
export function travel(): C["Entity"][] {
  const world = examples.Entity.find((e) => e.kind === "World")!;
  return structuredClone([world, ...examples.Scenario[0]!.testOnly]).map(
    (e) => {
      if (e.kind !== "Event") return e;
      delete e.due;
      return {
        ...e,
        actors: ["visitor"],
        local: {
          actor: "visitor",
          location: "yard",
          actions: ["MOVE", "WAIT", "BUY", "PICKUP"],
          remaining: 4,
        },
      };
    },
  );
}
export const cues = {
  places: [
    { location: "yard", text: "院里堆着布捆。" },
    { location: "market", text: "你到了集场，四周传来人声。" },
    { location: "outside", text: "你站在门槛外。" },
  ],
  sounds: [{ event: "bell", text: "你听见一声铃响。" }],
};
