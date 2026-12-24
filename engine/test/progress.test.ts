import { test, expect } from "vitest";
import { progress } from "../src/alpha/progress.ts";
test("progress counts distinct facts and released nodes, not repeats", () => {
  const state = {
    entities: [
      { kind: "Location", id: "a", name: "甲" },
      { kind: "Location", id: "b", name: "乙" },
      { kind: "Actor", id: "player", location: "b" },
      { kind: "Actor", name: "人", id: "npc", location: "a" },
    ],
    story: {
      speaker: "npc",
      facts: ["one", "two", "three", "four"].map((id) => ({ id })),
      said: ["one", "one"],
    },
  };
  const move = {
    request: {
      mode: "STRUCTURED",
      action: "MOVE",
      parameters: { destination: "乙" },
    },
    result: { status: "SUCCESS" },
  };
  const g = progress(state as never, "player", "a", [move] as never, [
    { speaker: "npc", seen: true },
    { speaker: "npc", seen: false },
  ]);
  expect(g.trail).toEqual(["a", "b"]);
  expect(g.people).toEqual([
    { name: "人", at: "a", met: true, done: 2, total: 6 },
  ]);
  expect(g.places.map((p) => p.current)).toEqual([false, true]);
});
