import { test, expect } from "vitest";
import { desk, replies, type DeskInput } from "../src/tianli/desk.ts";
const x: DeskInput = { op: "act", scene: "菜地", line: "找人清沟" };
test("desk caches only within the same scene, limits calls per build and never returns arbitrary model text", async () => {
  let count = 0;
  const d = desk(
    async () => (++count === 1 ? "coordinate" : ("hidden" as never)),
    () => {},
  );
  expect(await d.respond(x)).toBe(replies.coordinate);
  expect(await d.respond({ ...x, line: x.line + "？" })).toBe(
    replies.coordinate,
  );
  expect(await d.respond({ ...x, scene: "院落" })).not.toContain("hidden");
  await d.respond({ ...x, line: "去河边" });
  expect(count).toBe(2);
});
test("desk discards late feedback on publish and limits wait time", async () => {
  const d = desk(
    () => new Promise(() => {}),
    () => {},
    10,
  );
  expect(await d.respond(x)).toContain("稍后");
  const wait = d.respond({ ...x, line: "去河边" });
  d.close();
  expect(await wait).toBeUndefined();
  expect(await d.respond(x)).toBeUndefined();
});
