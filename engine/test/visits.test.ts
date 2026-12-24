import { expect, test, vi } from "vitest";
import { DatabaseSync } from "node:sqlite";
import { randomUUID } from "node:crypto";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { once } from "node:events";
import { loadScene, openLedger } from "../src/alpha/scene.ts";
import { service } from "../src/alpha/service.ts";
import { gate } from "../src/tianli/gate.ts";
import { metered } from "../src/npc/dialogue.ts";
import {
  seal,
  parseTags,
  noteTurn,
  personal,
  scheduleVisits,
  flushVisits,
  type Organizer,
} from "../src/npc/visits.ts";
function fixture() {
  const root = mkdtempSync(join(tmpdir(), "npc-visit-")),
    file = join(root, "game.sqlite");
  const l = openLedger(file, loadScene("worlds", "zhedu-v2"), "traveler");
  l.enableVisits();
  const db = new DatabaseSync(file);
  const scope = (s: string) =>
    String(
      db.prepare("select scope from npc_memory where speaker=?").get(s)!.scope,
    );
  const close = () => {
    db.close();
    l.close();
    rmSync(root, { recursive: true, force: true });
  };
  return { root, file, l, db, close, scope };
}
test("six turns seal, read-your-writes during delayed review, no stale todo or duplicate charge", async () => {
  const { db, file, scope, close } = fixture(),
    a = scope("saien");
  try {
    for (let i = 1; i <= 6; i++) {
      noteTurn(db, i, a, "能帮我预留简图吗？", "明天问问我。", false);
      seal(db, false);
    }
    expect(db.prepare("select count(*) n from npc_visit").get()?.n).toBe(1);
    let finish!: () => void;
    const wait = {
      promise: new Promise<void>((r) => {
        finish = r;
      }),
      resolve: () => finish(),
    };
    const model = vi.fn<Organizer>(async (rows) => {
      await wait.promise;
      return [{ index: 0, kind: "待办", topic: "简图", refer: "" }];
    });
    const done = scheduleVisits(file, "r", model);
    await Promise.resolve();
    expect(model).toHaveBeenCalledOnce();
    expect(personal(db, a, "简图").recent).toHaveLength(6);
    noteTurn(db, 7, a, "简图", "卖出了简图。", true);
    seal(db, true);
    expect(scheduleVisits(file, "r", model)).toBe(done);
    wait.resolve();
    await done;
    expect(
      db.prepare("select closed from npc_turn where seq=1").get()?.closed,
    ).toBe(7);
    expect(personal(db, a, "简图").reminders?.map((r) => r.类别)).toEqual([
      "凭据",
    ]);
    await flushVisits(file, "r", model);
    expect(model).toHaveBeenCalledOnce();
  } finally {
    close();
  }
});
test("unresolved sources outlive small talk, claims can retire a reminder only for the same pair", async () => {
  const { db, file, scope, close } = fixture(),
    a = scope("saien"),
    b = scope("yanhe");
  try {
    noteTurn(db, 1, a, "帮工的消息呢？", "去账棚打听。", false);
    await flushVisits(file, "r", async () => [
      { index: 0, kind: "建议", topic: "帮工", refer: "账棚" },
    ]);
    for (let i = 2; i <= 12; i++) {
      noteTurn(db, i, a, "谢谢", "不客气", false);
      seal(db, false);
    }
    const skip = vi.fn<Organizer>();
    await flushVisits(file, "r", skip);
    expect(skip).not.toHaveBeenCalled();
    expect(personal(db, a, "帮工").reminders?.[0]?.我的记录).toContain("账棚");
    expect(JSON.stringify(personal(db, b, "帮工"))).not.toContain("账棚");
    noteTurn(db, 13, b, "我找到帮工了", "嗯。", false);
    await flushVisits(file, "r", async () => [
      { index: 0, kind: "回报", topic: "帮工", refer: "" },
    ]);
    expect(personal(db, a, "帮工").reminders?.[0]?.类别).toBe("建议");
    noteTurn(db, 14, a, "我找到帮工了", "嗯。", false);
    await flushVisits(file, "r", async () => [
      { index: 0, kind: "回报", topic: "帮工", refer: "" },
    ]);
    expect(personal(db, a, "帮工").reminders?.map((r) => r.类别)).toEqual([
      "回报",
    ]);
    expect(
      db.prepare("select summary from npc_memory where scope=?").get(a)
        ?.summary,
    ).not.toContain("建议");
  } finally {
    close();
  }
});
test("invalid references fail closed, excerpts remain queryable, usage is reserved once", async () => {
  const { db, file, root, scope, close } = fixture(),
    a = scope("saien");
  try {
    const excerpt = { said: "听说附近停船了", reply: "谁说的？" };
    expect(() =>
      parseTags('[{"index":0,"kind":"转述","topic":"虚构","refer":""}]', [
        excerpt,
      ]),
    ).toThrow();
    const model = metered(root, "fake", 1, (_, measure) => async () => {
      measure?.({ input: 510, output: 48, ms: 986 });
      return {
        content: '[{"index":4,"kind":"建议","topic":"停船","refer":"账棚"}]',
      };
    });
    noteTurn(db, 1, a, excerpt.said, excerpt.reply, false);
    await flushVisits(file, "r", model.organize!);
    expect(db.prepare("select status from npc_visit").get()?.status).toBe(
      "fallback",
    );
    expect(personal(db, a, "停船").recent?.[0]?.对方).toBe(excerpt.said);
    const u = new DatabaseSync(join(root, "usage.sqlite"));
    try {
      expect(u.prepare("select estimated from calls").all()).toEqual([
        { estimated: 1404 },
      ]);
      expect(u.prepare("select stage,result from npc_trace").all()).toEqual([
        { stage: "交往整理", result: "整理引用无效" },
      ]);
    } finally {
      u.close();
    }
  } finally {
    close();
  }
});

test("desk alone sees the referral loop, player cannot leak other conversations through personal recall", async () => {
  vi.stubEnv("LOCUS_VISITS", "1");
  vi.stubEnv("LOCUS_GATE", "1");
  const root = mkdtempSync(join(tmpdir(), "loop-review-")),
    web = randomUUID(),
    cases: any[] = [],
    prompts: string[] = [];
  const answers = [
    "你去账棚打听。",
    "我不介绍帮工，得问莫旬那条线上的人。",
    "上回去问过了吗？",
  ];
  const voice = metered(root, "fake", 1, () => async (ms) => {
    const content = (ms[1] as any).content;
    if (content.startsWith("[")) {
      const data = JSON.parse(content);
      return {
        content: JSON.stringify([
          {
            index: 0,
            kind: "建议",
            topic: "短途捎货",
            refer: data[0].reply.includes("账棚") ? "账棚" : "莫旬",
          },
        ]),
      };
    }
    if (content.startsWith("{")) return { content: "YES" };
    prompts.push(JSON.stringify(ms));
    return { content: answers.shift()! };
  });
  const respond = gate(
    async (_, data) => {
      cases.push(data);
      return { decision: "hold", kind: "coordinate", reason: "核实" };
    },
    () => {},
    async () => {},
  );
  const srv = service({
    root,
    worlds: "worlds",
    commit: "test",
    fullMenu: true,
    tokens: { web, cli: randomUUID(), observer: randomUUID() },
    voice,
    build: Object.assign(async () => {}, {
      respond,
      checking: () => false,
      latestDesk: () => undefined,
      close: () => {},
    }),
  });
  try {
    srv.listen(0, "127.0.0.1");
    await once(srv, "listening");
    const addr = srv.address();
    if (!addr || typeof addr === "string") throw Error();
    const url = "http://127.0.0.1:" + addr.port + "/alpha/2";
    let s: any;
    const send = async (action: object) => {
      const res = await fetch(url, {
        method: "POST",
        headers: {
          authorization: "Bearer " + web,
          "content-type": "application/json",
        },
        body: JSON.stringify(
          s
            ? {
                run: s.run,
                revision: s.revision,
                generation: s.menu.generation,
                requestId: randomUUID(),
                ...action,
              }
            : action,
        ),
      });
      expect(res.status).toBe(200);
      s = await res.json();
    };
    const pick = async (...labels: string[]) => {
      for (const label of labels) {
        const ordinal =
          s.menu.options.findIndex((v: string) => v.includes(label)) + 1;
        expect(ordinal, s.menu.options.join()).toBeGreaterThan(0);
        await send({ op: "pick", ordinal });
      }
    };
    await send({ op: "new", version: "zhedu-v2", profile: "阿禾" });
    const file = join(root, "runs", s.run, "game.sqlite");
    await pick("歇脚院", "石作棚", "北岸石渡", "交谈");
    await send({ op: "say", line: "短途捎货有什么活？" });
    await pick("结束交谈", "采石场账棚", "交谈");
    await send({ op: "say", line: "短途捎货的活计在哪打听？" });
    await pick("结束交谈", "北岸石渡", "交谈");
    await scheduleVisits(file, s.run, voice.organize!);
    const l = openLedger(
      file,
      loadScene("worlds", "zhedu-v2"),
      "traveler",
      "resume",
    );
    try {
      expect(l.loop("traveler", "moxun", "渡口旧事？")).toBeUndefined();
      expect(l.loop("traveler", "moxun", "短途捎货已经解决")).toBeUndefined();
      expect(
        l.npcContext("traveler", "短途捎货").recall("shared", "帮工"),
      ).toBe("");
      expect(l.replay()).toEqual(l.read());
    } finally {
      l.close();
    }
    await send({ op: "say", line: "短途捎货找谁雇人？" });
    expect(prompts[2]).toContain("去账棚打听");
    expect(prompts[2]).not.toContain("我不介绍帮工");
    expect(cases).toMatchObject([
      { cause: "loop", loop: { via: "yanhe", topic: "短途捎货" } },
    ]);
    expect(JSON.stringify(s)).not.toContain("npc_turn");
    await flushVisits(file, s.run, voice.organize!);
    writeFileSync(
      join(root, "summary.json"),
      JSON.stringify({
        commit: "test",
        decisions: 3,
        reason: "decision-limit",
      }),
    );
    const reportModule = "../mac/report.mjs";
    const { analyze, report } = await import(reportModule);
    const analysis = analyze(root);
    expect(analysis.visits.loops).toBe(1);
    expect(analysis.visits.traces).toHaveLength(3);
    expect(report(analysis)).toContain("NPC 交往记忆");
  } finally {
    await new Promise<void>((resolve) => srv.close(() => resolve()));
    vi.unstubAllEnvs();
    rmSync(root, { recursive: true, force: true });
  }
});

test("new conversations do not compete with a frozen Tianli batch, legacy saves are untouched", async () => {
  const { db, file, scope, close, l } = fixture();
  try {
    const actor = "traveler";
    const pick = (label: string) => {
      const menu = l.menu(actor, true);
      const ordinal = menu.options.findIndex((o) => o.includes(label)) + 1;
      expect(ordinal).toBeGreaterThan(0);
      l.interact(
        actor,
        {
          op: "pick",
          generation: menu.generation,
          revision: l.read().revision,
          requestId: randomUUID(),
          ordinal,
        },
        undefined,
        true,
      );
    };
    pick("路边棚");
    pick("交谈");
    const menu = l.menu(actor, true);
    l.interact(
      actor,
      {
        op: "say",
        generation: menu.generation,
        revision: l.read().revision,
        requestId: randomUUID(),
        line: "听说运输要停了？",
      },
      "谁告诉你的？",
      true,
    );
    pick("结束交谈");
    expect(l.visitWork()?.pending).toBe(true);
    const batch = l.tianliBatch()!;
    expect(batch.memory.evidence).toEqual([]);
    const model = vi.fn<Organizer>(async () => [
      { index: 0, kind: "转述", topic: "运输", refer: "" },
    ]);
    await scheduleVisits(file, "r", model);
    expect(l.tianliBatch()?.digest).toBe(batch.digest);
    const speaker = scope("saien");
    expect(personal(db, speaker, "运输").reminders?.[0]?.类别).toBe("转述");
    expect(l.npcContext(actor, "运输").recall("shared", "运输")).toContain(
      "听说运输要停了",
    );
    expect(l.read()).toEqual(l.replay());
    const legacy = openLedger(
      ":memory:",
      loadScene("worlds", "zhedu-v2"),
      actor,
    );
    try {
      expect(legacy.visitWork()).toBeUndefined();
    } finally {
      legacy.close();
    }
  } finally {
    close();
  }
});

test("visits extraction strips code fences, keeps grounded verbatim items, and YES:DESK forwards say to desk while keeping NPC reply", async () => {
  const root = mkdtempSync(join(tmpdir(), "locus-visits-desk-"));
  const prevGate = process.env.LOCUS_GATE;
  process.env.LOCUS_GATE = "1";
  try {
    const deskSeen: any[] = [];
    const voice = metered(root, "k", 1, () => async (ms: any[]) => {
      const content = String(ms.at(-1)?.content ?? "");
      if (content.startsWith("[")) {
        return {
          content:
            '```json\n[{"index":0,"kind":"待办","topic":"原簿干泥","refer":""},{"index":0,"kind":"印象","topic":"完全虚构的概括","refer":""}]\n```',
        };
      }
      if (content.startsWith("{")) return { content: "YES:DESK" };
      return { content: "得先拿湿布润开书角，别硬抠。" };
    });
    const tags = await voice.organize!(
      [{ said: "我能帮您把原簿干泥清干净吗？", reply: "得先拿湿布润开书角，别硬抠。" }],
      "r:memory:1",
    );
    expect(tags).toEqual([
      { index: 0, kind: "待办", topic: "原簿干泥", refer: "" },
    ]);

    const web = randomUUID();
    const srv = service({
      root,
      worlds: "worlds",
      commit: "test",
      fullMenu: true,
      tokens: { web, cli: randomUUID(), observer: randomUUID() },
      voice,
      build: Object.assign(async () => {}, {
        respond: async (_file: string, x: any) => {
          deskSeen.push(x);
          return "这事记下了，稍后再看。";
        },
        checking: () => false,
        latestDesk: () => undefined,
        close: () => {},
      }),
    });
    srv.listen(0, "127.0.0.1");
    await once(srv, "listening");
    try {
      const addr = srv.address();
      if (!addr || typeof addr === "string") throw Error();
      const url = "http://127.0.0.1:" + addr.port + "/alpha/2";
      let s: any;
      const send = async (action: object) => {
        const res = await fetch(url, {
          method: "POST",
          headers: {
            authorization: "Bearer " + web,
            "content-type": "application/json",
          },
          body: JSON.stringify(
            s
              ? {
                  run: s.run,
                  revision: s.revision,
                  generation: s.menu.generation,
                  requestId: randomUUID(),
                  ...action,
                }
              : action,
          ),
        });
        expect(res.status).toBe(200);
        s = await res.json();
      };
      await send({ op: "new", version: "zhedu-v2", profile: "阿禾" });
      for (const label of ["路边棚", "交谈"]) {
        const ordinal =
          s.menu.options.findIndex((v: string) => v.includes(label)) + 1;
        await send({ op: "pick", ordinal });
      }
      await send({ op: "say", line: "我能帮你查查原簿干泥吗？" });
      expect(s.view.history.at(-1)?.lines.join("")).toContain("湿布润开书角");
      expect(deskSeen).toHaveLength(1);
      expect(deskSeen[0].op).toBe("say");
    } finally {
      srv.close();
    }
  } finally {
    if (prevGate === undefined) delete process.env.LOCUS_GATE;
    else process.env.LOCUS_GATE = prevGate;
    rmSync(root, { recursive: true, force: true });
  }
});
