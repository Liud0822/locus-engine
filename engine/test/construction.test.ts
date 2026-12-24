import { test, expect, vi, afterEach } from "vitest";
import { DatabaseSync } from "node:sqlite";
import { enqueueDesk, requireGrowth } from "../src/tianli/construction.ts";
import type { ExpansionData } from "../src/tianli/branches.ts";
import { initialize } from "../src/tianli/batch.ts";
afterEach(() => vi.unstubAllEnvs());
test("same speaker coalesces before snapshot and late arrivals cannot change frozen request", () => {
  vi.stubEnv("LOCUS_GATE", "1");
  vi.stubEnv("LOCUS_CONSTRUCT", "1");
  const db = new DatabaseSync(":memory:");
  initialize(db);
  db.exec("create table journal(revision integer)");
  expect(enqueueDesk(db, "a", "road")).toBe(false);
  expect(enqueueDesk(db, "a", "cargo")).toBe(true);
  const first = db.prepare("select id,note from tianli_frontier").get()!;
  db.prepare(
    "insert into tianli_batch(id,payload,status,from_seq,through_seq,digest,lease_until) values('abc',?,'open',0,0,'stub',9999)",
  ).run(JSON.stringify({ frontiers: [first] }));
  expect(enqueueDesk(db, "a", "next")).toBe(false);
  expect(enqueueDesk(db, "a", "other")).toBe(true);
  expect(enqueueDesk(db, "b", "new")).toBe(false);
  expect(
    db
      .prepare("select note from tianli_frontier order by rowid")
      .all()
      .map((r) => r.note),
  ).toEqual(["road\ncargo", "next\nother", "new"]);
  db.close();
});
test("dialogue alone does not count and local evidence preserves existing facts", () => {
  const db = new DatabaseSync(":memory:");
  db.exec("create table snapshot(current text)");
  db.prepare("insert into snapshot values(?)").run(
    JSON.stringify({
      cues: { places: [{ location: "s", text: "西口有一面墙。" }] },
    }),
  );
  const world: ExpansionData["world"] = {
    people: [],
    places: [],
    roads: [],
    jobs: [],
    updates: [],
  };
  const g = [{ world }] as ExpansionData[];
  expect(() => requireGrowth(db, g)).toThrow("缺少");
  world.updates.push({
    target: "s",
    description: "墙脚压着半块带车行印记的木板。",
  });
  const expanded = requireGrowth(db, g);
  expect(world.updates[0]!.description).toBe("墙脚压着半块带车行印记的木板。");
  expect(requireGrowth(db, g)).toEqual(expanded);
  expect(expanded[0]!.world.updates[0]!.description).toBe(
    "西口有一面墙。 墙脚压着半块带车行印记的木板。",
  );
  expect(() => requireGrowth(db, expanded)).toThrow("重复");
  db.prepare("UPDATE snapshot SET current=?").run(
    JSON.stringify({
      cues: { places: [{ location: "s", text: "墙".repeat(160) }] },
    }),
  );
  expect(
    requireGrowth(db, g)[0]!.world.updates[0]!.description.length,
  ).toBeGreaterThan(160);
  db.close();
});

import { material } from "../src/tianli/build.ts";
import { loadScene, openLedger } from "../src/alpha/scene.ts";
test("material surfaces growthPace when a location has >=2 micro props or >=2 batches without new places/people", () => {
  vi.stubEnv("LOCUS_GATE", "1");
  vi.stubEnv("LOCUS_CONSTRUCT", "1");
  const ledger = openLedger(":memory:", loadScene("worlds", "zhedu-v2"), "traveler");
  try {
    const raw = (ledger as any).db as DatabaseSync;
    const state = ledger.read();
    state.cues!.features = [
      { name: "木牌", at: "stone-shed", detail: "一" },
      { name: "纸条", at: "stone-shed", detail: "二" },
    ];
    raw.prepare("UPDATE snapshot SET current=?").run(JSON.stringify(state));
    raw
      .prepare(
        "INSERT INTO world_release(revision,data,batch) VALUES(1,'{\"places\":[],\"people\":[]}','b1'),(2,'{\"places\":[],\"people\":[]}','b2')",
      )
      .run();
    const ctx = material(raw, {
      batch: "b3",
      digest: "d",
      leaseUntil: 0,
      from: 0,
      through: 0,
      items: [],
      memory: { scope: "s", speaker: "luocen", listener: "traveler", base: 0, through: 0, summary: "", evidence: [] },
      frontiers: [{ id: "desk-1", target: "luocen", note: "查石料", revision: 2, kind: "desk" }],
    }) as any;
    expect(ctx.growthPace).toEqual({
      batchesSinceExpansion: 2,
      saturatedLocations: ["stone-shed"],
    });
  } finally {
    ledger.close();
  }
});
