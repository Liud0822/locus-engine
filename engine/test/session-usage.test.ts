import { test, expect } from "vitest";
import { sessionUsage } from "../src/alpha/usage.ts";
test("persistent agy counters telescope per session and retain raw evidence", () => {
  const measure = sessionUsage();
  const rows = [
    [11584, 0],
    [14350, 9116],
    [16721, 18925],
  ].map(([total_tokens, cache_read_tokens]) =>
    measure({ total_tokens, cache_read_tokens }),
  );
  expect(rows.map((r) => r.tokens)).toEqual([11584, 2766, 2371]);
  expect(rows.map((r) => r.cached)).toEqual([0, 9116, 9809]);
  expect(rows[2]?.cumulative.tokens).toBe(16721);
  expect(measure({}).missing).toBe(true);
  expect(measure({ total_tokens: 80 })).toMatchObject({
    reset: true,
    tokens: 80,
  });
  expect(sessionUsage()({ total_tokens: 80 })).toMatchObject({
    reset: false,
    tokens: 80,
  });
});
