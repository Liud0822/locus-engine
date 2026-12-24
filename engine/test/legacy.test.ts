import { test, expect } from "vitest";
import { DatabaseSync } from "node:sqlite";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Ledger } from "../src/storage/ledger.ts";
import { travel, cues } from "../fixtures/travel.ts";
import { command } from "../src/local/http.ts";
// Synthetic golden receipt captured with engine/test 0d6258d before migration.
const saved = {
  request: {
    version: "1.1",
    mode: "STRUCTURED",
    requestId: "prior",
    expectedRevision: 0,
    action: "WAIT",
    parameters: { seconds: 7 },
  },
  engine: "phase3-v1",
  canon: "0000000000000000000000000000000000000000",
  seed: 1,
  fingerprint:
    "6936c392a5292fbc9cc77a3fe0a56bcd2e881cfd6503b9b303f76965b55e9c0d",
  before: 0,
  after: 1,
  versions: { content: 1, rules: 1, graph: 0, impression: 0 },
  events: ["bell"],
  decision: { rules: ["wait"] },
  published: false,
  result: {
    version: "1.1",
    requestId: "prior",
    revision: 1,
    status: "INTERRUPTED",
    elapsedSeconds: 4,
    perception: [{ type: "AUDITORY", text: "你听见一声铃响。" }],
  },
} as const;
test("prior engine replays old global timing without accepting new actions", () => {
  const dir = mkdtempSync(join(tmpdir(), "locus-prior-"));
  const path = join(dir, "prior.sqlite");
  const data = travel(),
    bell = data.find((e) => e.kind === "Event")!;
  delete bell.local;
  bell.due = 4;
  const ledger = new Ledger(path, data, cues);
  const raw = new DatabaseSync(path);
  try {
    const current = ledger.read();
    current.revision = 1;
    current.entities.find((e) => e.kind === "World")!.clock = 4;
    current.entities.find((e) => e.kind === "Event")!.phase = "DONE";
    raw.prepare("UPDATE snapshot SET current=?").run(JSON.stringify(current));
    raw
      .prepare("INSERT INTO journal VALUES(1,'visitor','prior','null',?)")
      .run(JSON.stringify(saved));
    expect(ledger.replay()).toEqual(current);
    expect(() => ledger.commit("visitor", command("等待 1", 1))).toThrow(
      "baseline",
    );
    raw.exec(
      "UPDATE journal SET receipt=json_set(receipt,'$.engine','future')",
    );
    expect(() => ledger.replay()).toThrow("unknown replay engine");
  } finally {
    raw.close();
    ledger.close();
    rmSync(dir, { recursive: true, force: true });
  }
});
