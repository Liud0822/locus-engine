import { randomUUID } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { expect, test } from "vitest";
import { game } from "../src/alpha/service.ts";
import { loadScene, openLedger } from "../src/alpha/scene.ts";

const worlds = fileURLToPath(new URL("../worlds", import.meta.url));
function tempDir() {
  return mkdtempSync(join(tmpdir(), "locus-loop-"));
}

test("v3 dual-line closed loop: inspect parcel, talk across locations, deliver shipment, fire and consume frontiers", () => {
  const dir = tempDir();
  try {
    const db = openLedger(
      join(dir, "game.sqlite"),
      loadScene(worlds, "v3"),
      "visitor",
    );
    try {
      const act = (line: string) =>
        db.interact("visitor", {
          op: "act",
          line,
          revision: db.read().revision,
          requestId: randomUUID(),
        });
      const pick = (label: string) => {
        const menu = db.menu("visitor");
        const ordinal = menu.options.findIndex((o) => o.includes(label)) + 1;
        expect(ordinal).toBeGreaterThan(0);
        return db.interact("visitor", {
          op: "pick",
          ordinal,
          generation: menu.generation,
          revision: db.read().revision,
          requestId: randomUUID(),
        });
      };

      // Inspect parcel via scene option
      expect(db.menu("visitor").options).toContain("查看代送的小包");
      expect(pick("查看代送的小包")).toBe("SUCCESS");
      expect(
        db
          .history()
          .at(-1)!
          .result.perception.map((p) => p.text)
          .join(),
      ).toContain("周记染坊周掌柜");

      // Move to market (interrupted by bell, then complete)
      expect(act("前往 街左集场")).toBe("INTERRUPTED");
      expect(act("前往 街左集场")).toBe("SUCCESS");
      expect(
        db
          .history()
          .at(-1)!
          .result.perception.map((p) => p.text)
          .join(),
      ).toContain("靛青的掌柜");

      // Talk to second NPC (Zhou) at market & trigger dock rumor frontier
      expect(pick("与染坊掌柜交谈")).toBe("NAV");
      expect(db.npcContext("visitor", "你好").prompt.profile).toContain(
        "周记染坊",
      );
      expect(pick("请问怎么称呼")).toBe("SUCCESS");
      expect(pick("打听短工")).toBe("SUCCESS");
      expect(pick("打听短工")).toBe("SUCCESS");
      expect(db.tianliStatus().frontiers.active.map((f) => f.id)).toEqual([
        "frontier-dock-rumor",
      ]);

      // Deliver 3 parcels to Zhou -> coins 12 -> 18, shipment removed, delivery frontier fired
      expect(db.menu("visitor").options).toContain("交付代送的小包 × 3");
      expect(pick("交付代送的小包")).toBe("SUCCESS");
      const after = db.read();
      expect(
        after.economy!.accounts.find((a) => a.actor === "visitor")!.coins,
      ).toBe(18);
      expect(
        after.entities
          .filter((e) => e.kind === "Item")
          .find((e) => e.id === "shipment")!.holder,
      ).toBe("zhou");
      expect(db.tianliStatus().frontiers.active.map((f) => f.id)).toEqual([
        "frontier-dock-rumor",
        "frontier-shipment-delivered",
      ]);

      // Export batch contains both fired frontiers; consuming them marks them consumed
      const batch = db.tianliBatch()!;
      expect(batch.frontiers.map((f) => f.id)).toEqual([
        "frontier-dock-rumor",
        "frontier-shipment-delivered",
      ]);
      expect(
        db.tianliApply({
          batch: batch.batch,
          digest: batch.digest,
          triage: [],
          followups: [],
          proposals: [],
          consumeFrontiers: [
            "frontier-dock-rumor",
            "frontier-shipment-delivered",
          ],
        }),
      ).toBe("applied");
      expect(db.tianliStatus().frontiers).toEqual({
        fired: 0,
        consumed: 2,
        superseded: 0,
        active: [],
      });
      expect(() => db.replay()).not.toThrow();
    } finally {
      db.close();
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("player-facing errors omit Tianli wording and Tianli resolutions appear immediately without advancing revision", () => {
  const dir = tempDir();
  try {
    const dispatch = game({
      root: dir,
      worlds,
      commit: "test-commit",
      tokens: { web: randomUUID(), cli: randomUUID(), observer: randomUUID() },
    });
    const created = dispatch("web", {
      op: "new",
      version: "v3",
      profile: "阿青",
    }) as { run: string; revision: number };

    // Unsupported free action returns in-world message without "天理"
    let errorMessage = "";
    try {
      dispatch("web", {
        op: "act",
        run: created.run,
        revision: created.revision,
        requestId: randomUUID(),
        line: "顺着墙根闻一闻染缸的味道",
      });
    } catch (e) {
      errorMessage = (e as Error).message;
    }
    expect(errorMessage).toBeTruthy();
    expect(errorMessage).not.toContain("天理");

    // Apply Tianli resolution directly to the run
    const db = openLedger(
      join(dir, "runs", created.run, "game.sqlite"),
      loadScene(worlds, "v3"),
      "visitor",
      "resume",
    );
    try {
      const revBefore = db.read().revision;
      const batch = db.tianliBatch()!;
      const pending = batch.items.find((i) => i.kind === "act")!;
      expect(
        db.tianliApply({
          batch: batch.batch,
          digest: batch.digest,
          triage: [
            { seq: pending.seq, status: "resolved", note: "已补全客观细节。" },
          ],
          followups: [],
          proposals: [],
          resolutions: [
            {
              seq: pending.seq,
              text: "墙根下隐约飘着一股青黛和草木灰混合的微涩气味。",
            },
          ],
        }),
      ).toBe("applied");
      expect(db.read().revision).toBe(revBefore);
      expect(db.tianliStatus().pending).toEqual([]);
      expect(db.tianliStatus().resolutions).toBe(1);
      expect(() => db.replay()).not.toThrow();
    } finally {
      db.close();
    }

    // Player immediately sees the resolved result on read without needing NPC present
    const read = dispatch("web", { op: "read", run: created.run }) as {
      view: { history: { action: string; lines: string[] }[] };
    };
    expect(
      read.view.history.some(
        (h) =>
          h.action.includes("闻一闻染缸的味道") &&
          h.lines.some((l) => l.includes("青黛和草木灰")),
      ),
    ).toBe(true);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

import { adjudicate } from "../fixtures/tianli.ts";
function scenario() {
  const db = openLedger(":memory:", loadScene(worlds, "v3"), "visitor");
  const act = (line: string) =>
    db.interact("visitor", {
      op: "act",
      line,
      requestId: randomUUID(),
      revision: db.read().revision,
    });
  function market() {
    expect(act("前往 街左集场")).toBe("INTERRUPTED");
    expect(act("前往 街左集场")).toBe("SUCCESS");
  }
  return { db, act, market };
}
test("first meeting, recall and compacted history stay with each speaker", () => {
  const { db, act, market } = scenario();
  try {
    act("交谈 大叔 附近");
    market();
    const z = () => db.npcContext("visitor", "你好");
    expect(z().prompt.summary).toBe("");
    expect(z().recall("shared", "何叔")).toBe("");
    act("交付 代送的小包 1");
    const first = db.tianliBatch()!;
    expect(first.memory.speaker).toBe("he");
    expect(first.memory.evidence).toHaveLength(1);
    db.tianliApply(adjudicate(first));
    expect(z().recall("shared", "何叔")).toBe("");
    const second = db.tianliBatch()!;
    expect(second.memory.speaker).toBe("zhou");
    expect(second.memory.evidence).toHaveLength(1);
    db.tianliApply(adjudicate(second));
    expect(z().recall("shared", "小包")).toContain("数量1");
    act("前往 收布院");
    expect(z().recall("shared", "何叔")).toContain("何叔");
    expect(z().recall("shared", "小包")).toBe("");
  } finally {
    db.close();
  }
});
test("a pending reply waits for its original speaker, even when another is present", () => {
  const { db, act, market } = scenario();
  try {
    db.interact("visitor", {
      op: "pick",
      ordinal: 1,
      generation: db.menu("visitor").generation,
      revision: 0,
      requestId: randomUUID(),
    });
    db.interact("visitor", {
      op: "say",
      line: "你觉得明天如何",
      generation: db.menu("visitor").generation,
      revision: 0,
      requestId: randomUUID(),
    });
    market();
    const decision = adjudicate(db.tianliBatch()!);
    db.tianliApply(decision);
    act("观察");
    expect(db.followups()).toHaveLength(0);
    act("前往 收布院");
    act("观察");
    act("观察");
    expect(db.followups()).toHaveLength(1);
    expect(db.replay()).toEqual(db.read());
  } finally {
    db.close();
  }
});
test("first partial delivery requests construction once with actual progress", () => {
  const { db, act, market } = scenario();
  try {
    market();
    expect(act("交付 代送的小包 1")).toBe("SUCCESS");
    const f = db.tianliStatus().frontiers.active;
    expect(f).toHaveLength(1);
    expect(f[0]?.note).toContain("本次交付1，原批次尚余2");
    expect(f[0]?.note).not.toContain("三个代送小包已交付");
    expect(act("交付 代送的小包 2")).toBe("SUCCESS");
    expect(db.tianliStatus().frontiers.active).toEqual(f);
    expect(db.replay()).toEqual(db.read());
  } finally {
    db.close();
  }
});

test.each([0, 1, 3])(
  "dialogue and model agree before first introduction after delivering %i",
  (n) => {
    const { db, act, market } = scenario();
    try {
      market();
      if (n) expect(act("交付 代送的小包 " + n)).toBe("SUCCESS");
      expect(db.npcContext("visitor", "你好").prompt.scene).toContain(
        n === 3 ? "全部收齐" : "还没收齐",
      );
      expect(act("交谈 染坊掌柜 附近")).toBe("SUCCESS");
      const line = db
        .history()
        .at(-1)!
        .result.perception.map((x) => x.text)
        .join();
      expect(line).toContain(n === 3 ? "小包都收齐" : "手里的油纸小包");
      expect(db.replay()).toEqual(db.read());
    } finally {
      db.close();
    }
  },
);
