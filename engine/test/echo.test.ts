import { it, expect, vi, afterEach } from "vitest";
import { DatabaseSync } from "node:sqlite";
import { randomUUID } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { loadScene, openLedger } from "../src/alpha/scene.ts";
import { enqueueDesk } from "../src/tianli/construction.ts";
import {
  exportBatch,
  applyDecision,
  type Decision,
} from "../src/tianli/batch.ts";
afterEach(() => vi.unstubAllEnvs());
it.each([false, true])(
  "isolated publication, inspection and replay, echo=%s",
  (on) => {
    vi.stubEnv("LOCUS_ECHO", on ? "1" : "0");
    vi.stubEnv("LOCUS_WORKING_MEMORY", "0");
    const dir = mkdtempSync(join(tmpdir(), "locus-echo-")),
      path = join(dir, "game.sqlite");
    const scene = loadScene("worlds", "zhedu-v2"),
      actor = "traveler";
    const ledger = openLedger(path, scene, actor),
      db = new DatabaseSync(path);
    vi.stubEnv("LOCUS_ECHO", on ? "0" : "1");
    const pick = (label: string) => {
      const m = ledger.menu(actor, true);
      const ordinal = m.options.indexOf(label) + 1;
      expect(ordinal, label).toBeGreaterThan(0);
      expect(
        ledger.interact(
          actor,
          {
            op: "pick",
            ordinal,
            revision: ledger.read().revision,
            generation: m.generation,
            requestId: randomUUID(),
          },
          undefined,
          true,
        ),
      ).toBe("SUCCESS");
      return ledger.history().at(-1)!.result.perception[0]!.text;
    };
    let n = 0;
    function release(at: string, name: string, detail: string) {
      enqueueDesk(db, "kerui", "地方记录");
      const b = exportBatch(db)!;
      const frontier = b.frontiers[0]!.id;
      const d: Decision = {
        batch: b.batch,
        digest: b.digest,
        triage: [],
        proposals: [],
        followups: [],
        consumeFrontiers: [frontier],
        expansions: [
          {
            frontier,
            world: {
              places: [],
              people: [],
              roads: [],
              jobs: [],
              updates: [],
              features: [{ at, name, detail }],
            },
            steps: [
              {
                key: "q",
                speaker: "kerui",
                after: [],
                question: "第" + ++n + "件记录呢？",
                answer: "你可以自己看。",
                afterIntro: "",
              },
            ],
          },
        ],
      };
      if (n === 1) {
        const bad = structuredClone(d);
        bad.expansions![0]!.steps[0]!.speaker = "missing";
        expect(() => applyDecision(db, bad)).toThrow();
        if (on)
          expect(db.prepare("select * from echo_review").all()).toEqual([]);
      }
      expect(applyDecision(db, d)).toBe("applied");
      expect(applyDecision(db, d)).toBe("duplicate");
      expect(d.expansions![0]!.world.features![0]!.detail).toBe(detail);
    }
    try {
      release("rest-yard", "脚夫名册", "册子按入行先后列着脚夫的姓名。");
      release("road-shelter", "轮值牌", "木牌上有几排人名。");
      release("west-road", "旧路碑", "碑上刻着里程。");
      release("stone-shed", "计工板", "板边沾着石粉。");
      release("rest-yard", "领粮册", "册边卷起。");
      release("bench", "分粮簿", "纸页分成姓名、日期和斗数三栏。");
      const read: string[] = [];
      for (const move of [
        "前往西口歇脚院",
        "查看脚夫名册",
        "前往石作棚",
        "查看计工板",
        "前往棚外料桌",
        "查看分粮簿",
      ]) {
        const line = pick(move);
        if (move.startsWith("查看")) read.push(line);
      }
      console.log(on ? "干预组" : "对照组", read);
      expect(read.map((t) => /墨点|凿痕|人未归/.test(t))).toEqual([on, on, on]);
      expect(JSON.stringify(ledger.read())).not.toMatch(
        /echo_review|遗留意识|保留缺席者的位置/,
      );
      expect(
        ledger.read().cues!.features!.find((f) => f.name === "轮值牌")!.detail,
      ).toBe("木牌上有几排人名。");
      if (on)
        expect(
          db
            .prepare("select kind from echo_review order by rowid")
            .all()
            .map((x) => x.kind),
        ).toEqual(["register", null, null, "tally", null, "ration"]);
      expect(ledger.replay()).toEqual(ledger.read());
    } finally {
      db.close();
      ledger.close();
      rmSync(dir, { recursive: true, force: true });
    }
  },
);
