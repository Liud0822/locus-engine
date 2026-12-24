import { test, expect, afterEach } from "vitest";
import { once } from "node:events";
import { Ledger } from "../src/storage/ledger.ts";
import { index } from "../src/core/rules.ts";
import { travel, cues } from "../fixtures/travel.ts";
import { examples } from "../fixtures/examples.ts";
import { command, localServer, send } from "../src/local/http.ts";
const open: Ledger[] = [];
function start(data = travel()) {
  const db = new Ledger(":memory:", data, cues);
  open.push(db);
  return db;
}
afterEach(() => {
  while (open.length) open.pop()!.close();
});
const move = "前往 街左集场";
test("partial travel, retry, observation, resume and reverse", () => {
  const db = start(),
    req = command(move, 0);
  const first = db.commit("visitor", req);
  expect(first.result).toMatchObject({
    status: "INTERRUPTED",
    elapsedSeconds: 4,
  });
  expect(db.commit("visitor", req)).toEqual(first);
  expect(db.read().transit?.[0]?.remaining).toBe(6);
  expect(
    db.commit("visitor", command("观察", 1)).result.perception[0]?.text,
  ).toBe("你还在路上。");
  expect(db.commit("visitor", command(move, 2)).result.elapsedSeconds).toBe(6);
  expect(db.commit("visitor", command("前往 收布院", 3)).result.status).toBe(
    "FAILED",
  );
  expect(index(db.replay()).world.clock).toBe(0);
});
test.each(["hidden", "blocked", "absent"])(
  "no leak or parent shortcut %s",
  (mode) => {
    const data = travel();
    for (const e of data) {
      if (e.kind === "Location" && e.id === "market") e.parentId = "yard";
      if (e.kind === "Route") {
        if (mode === "hidden") e.discovery = "secret";
        if (mode === "blocked") e.condition = "locked";
      }
    }
    const db = start(
      data.filter((e) => mode !== "absent" || e.kind !== "Route"),
    );
    const result = db.commit("visitor", command(move, 0)).result;
    expect(result.perception).toEqual([
      { type: "VISUAL", text: "你没找到能这样走过去的路。" },
    ]);
    expect(result.elapsedSeconds).toBe(0);
  },
);
test("same-time priority, then stable id, silent events never leak", () => {
  const data = travel(),
    bell = data.find((e) => e.kind === "Event")!;
  data.push(
    { ...bell, id: "z", priority: 3 },
    { ...bell, id: "a", actors: ["he"] },
  );
  const db = start(data);
  const first = db.commit("visitor", command("等待 20", 0));
  expect(first.events).toEqual(["z", "a", "bell"]);
  expect(first.result.perception).toEqual([
    { type: "AUDITORY", text: "你听见一声铃响。" },
  ]);
  expect(first.result.elapsedSeconds).toBe(4);
  expect(db.commit("visitor", command("等待 20", 1)).events).toEqual([]);
  expect(index(db.replay()).world.clock).toBe(0);
});
test("unseen event does not stop movement", () => {
  const data = travel();
  data.find((e) => e.kind === "Event")!.actors = ["he"];
  const result = start(data).commit("visitor", command(move, 0)).result;
  expect(result.elapsedSeconds).toBe(10);
  expect(JSON.stringify(result.perception)).not.toContain("铃");
});
test("threshold view does not reveal person or fields", () => {
  const world = travel().find((e) => e.kind === "World")!;
  const db = start([
    { ...world, root: "farm" },
    ...examples.Scenario[1]!.testOnly,
  ]);
  expect(db.commit("visitor", command("观察", 0)).result.perception).toEqual([
    { type: "VISUAL", text: "你站在门槛外。" },
  ]);
});
test("loopback only returns sensory text and rejects forged actor", async () => {
  const db = start(),
    server = localServer(db, "visitor", "test");
  server.listen(0, "127.0.0.1");
  try {
    await once(server, "listening");
    const a = server.address();
    if (!a || typeof a === "string") throw Error();
    const url = "http://127.0.0.1:" + a.port + "/action";
    const req = command("观察", 0);
    await expect(send(url, "bad", req)).rejects.toThrow();
    const post = (body: unknown) =>
      fetch(url, {
        method: "POST",
        headers: {
          authorization: "Bearer test",
          "content-type": "application/json",
        },
        body: JSON.stringify(body),
      });
    expect((await post({ ...req, actor: "he" })).status).toBe(400);
    expect((await post(command("我想问问何叔", 0))).status).toBe(400);
    expect(db.read().revision).toBe(0);
    expect(await (await post(req)).json()).toEqual({
      perception: [{ type: "VISUAL", text: "院里堆着布捆。" }],
    });
    expect(await send(url, "test", req)).toBe("院里堆着布捆。");
  } finally {
    server.close();
  }
});
test("unsupported instructions never partially commit", () => {
  const db = start();
  const req = command(move, 0);
  expect(() =>
    db.commit("visitor", {
      ...req,
      stopOn: ["ENCOUNTER"],
    } as import("../src/contracts/index.ts").Contracts["Request"]),
  ).toThrow();
  expect(db.read().revision).toBe(0);
  expect(index(db.read()).world.clock).toBe(0);
});
