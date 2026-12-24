import { expect, it } from "vitest";
import { limits, boundary } from "../src/alpha/observation.ts";
it("keeps default observation boundaries", () => {
  const c = limits({});
  expect(boundary(c, 39, 2)).toBeNull();
  expect(boundary(c, 40, 2)).toBe("step-limit");
  expect(boundary(c, 40, 3)).toBe("batch-limit");
});
it("validates overrides before live calls", () => {
  const c = limits({ LOCUS_BLIND_STEPS: "100", LOCUS_BLIND_BATCHES: "4" });
  expect(boundary(c, 40, 3)).toBeNull();
  expect(boundary(c, 100, 3)).toBe("step-limit");
  expect(boundary(c, 1, 4)).toBe("batch-limit");
  for (const v of ["", "0", "-2", "1.2", "Infinity", "9007199254740992"])
    expect(() => limits({ LOCUS_BLIND_STEPS: v })).toThrow();
});

import { draining } from "../src/alpha/observation.ts";
it("waits for the desk before deciding there is no construction", () => {
  expect(draining(true, 0, false)).toBe(true);
  expect(draining(false, 1, false)).toBe(true);
  expect(draining(false, 1, true)).toBe(false);
  expect(draining(false, 0, false)).toBe(false);
});
import { recordOutcome } from "../src/alpha/observation.ts";
it("counts successful actions separately from navigation and rejected turns", () => {
  const cap = limits({ LOCUS_BLIND_STEPS: "100" });
  const stats = { steps: 0, navigation: 0, unexecuted: 0 };
  for (const outcome of [
    "NAV",
    "REVIEW",
    "SUCCESS",
    "HTTP-422",
    "HTTP-409",
    "INTERRUPTED",
  ])
    recordOutcome(stats, outcome);
  expect(stats).toEqual({ steps: 1, navigation: 2, unexecuted: 3 });
  expect(boundary(cap, 62, 0, 100)).toBeNull();
  expect(boundary(cap, 99, 0, 200)).toBe("decision-limit");
  expect(boundary(cap, 100, 0, 200)).toBe("step-limit");
  expect(boundary(limits({ LOCUS_BLIND_DECISIONS: "5" }), 0, 0, 5)).toBe(
    "decision-limit",
  );
  expect(() => limits({ LOCUS_BLIND_DECISIONS: "0" })).toThrow();
});
import { stages } from "../src/alpha/observation.ts";
it("pauses every three publications without restarting", () => {
  const cap = limits({ LOCUS_BLIND_BATCHES: "7" }, true),
    s = stages(cap, true);
  expect(() => stages(cap, true, 0)).toThrow();
  for (const n of [3, 6]) {
    expect(s.check(n, n, n)).toBe("checkpoint");
    expect(s.canClaim(n)).toBe(false);
    s.advance(n, n, n);
  }
  expect(s.check(7, 7, 7)).toBe("batch-limit");
});
it("holds new claims at 10 and 20, renews only the segment budgets, ends at 30", () => {
  const cap = limits({}, true),
    s = stages(cap, true, 10);
  expect(cap).toEqual({ steps: 100, decisions: 200, batches: 30 });
  expect(s.canClaim(9)).toBe(true);
  expect(s.check(100, 9, 100)).toBe("step-limit");
  expect(s.check(80, 9, 200)).toBe("decision-limit");
  expect(() => s.advance(1, 9, 1)).toThrow();
  for (const n of [10, 20]) {
    expect(s.canClaim(n)).toBe(false);
    expect(s.check(10 * n, n, 20 * n)).toBe("checkpoint");
    s.advance(10 * n, n, 20 * n);
    expect(s.target).toBe(n + 10);
    expect(s.canClaim(n)).toBe(true);
    expect(s.check(10 * n + 1, n, 20 * n + 1)).toBeNull();
  }
  expect(s.check(300, 30, 600)).toBe("batch-limit");
  expect(s.canClaim(30)).toBe(false);
  expect(() => s.advance(300, 30, 600)).toThrow();
});
it("keeps short runs single stage and supports partial final segments", () => {
  const s = stages(limits({ LOCUS_BLIND_BATCHES: "15" }, true), true, 10);
  s.advance(50, 10, 60);
  expect(s.target).toBe(15);
  expect(s.check(60, 15, 75)).toBe("batch-limit");
  expect(stages(limits({}), false).check(10, 3, 14)).toBe("batch-limit");
});
import { idleWindow } from "../src/alpha/observation.ts";
it("resets quiet actions when a request arrives during drain", () => {
  const observe = idleWindow(50);
  expect(observe(49, 0).expired).toBe(false);
  expect(observe(50, 0).expired).toBe(true);
  expect(observe(50, 1).idleSteps).toBe(0);
  expect(observe(99, 1).expired).toBe(false);
  expect(observe(100, 1).expired).toBe(true);
});
