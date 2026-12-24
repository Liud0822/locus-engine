import { test, expect } from "vitest";
import { randomUUID } from "node:crypto";
import { Readable } from "node:stream";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { service } from "../src/alpha/service.ts";
import { loadScene, openLedger } from "../src/alpha/scene.ts";
import { matchingOffers, suggestions } from "../src/alpha/offers.ts";
import { metered } from "../src/npc/dialogue.ts";
test("offers bind to the speaker and menu, survive reads and only execute on confirmation", async () => {
  const root = mkdtempSync(join(tmpdir(), "npc-choice-")),
    web = randomUUID();
  let wanted = "";
  const srv = service({
    root,
    commit: "test",
    worlds: "worlds",
    tokens: { web, cli: randomUUID(), observer: randomUUID() },
    fullMenu: true,
    voice: metered(root, "fake", 2, () => async (messages) => {
      const message = (messages[1] as { content: string }).content;
      if (message.includes("房钱") && !message.startsWith("{"))
        return { content: "我得先核一下账。" };
      const body = JSON.parse(message);
      if (body.speech.includes("房钱") && !body.proposals.length)
        return { content: "YES" };
      const n =
        body.proposals?.findIndex((s: string) => s.startsWith(wanted)) ?? -1;
      return { content: n < 0 ? "NO" : "OFFER:" + (n + 1) };
    }),
  });
  try {
    const send = (body: object) =>
      new Promise<any>((resolve, reject) => {
        const req = Object.assign(Readable.from([JSON.stringify(body)]), {
          socket: { localPort: 4317 },
          url: "/alpha/2",
          method: "POST",
          headers: {
            host: "127.0.0.1:4317",
            authorization: "Bearer " + web,
            "content-type": "application/json",
          },
        });
        let status = 200;
        srv.emit("request", req, {
          setHeader() {},
          writeHead(code: number) {
            status = code;
            return this;
          },
          end(data: string) {
            if (status !== 200) reject(Error(String(status)));
            else resolve(JSON.parse(data));
          },
        });
      });
    let s = await send({ op: "new", profile: "阿禾", version: "zhedu-v2" });
    const req = () => ({
      run: s.run,
      requestId: randomUUID(),
      generation: s.menu.generation,
      revision: s.revision,
    });
    const select = (text: string) => {
      const ordinal =
        s.menu.options.findIndex((x: string) => x.includes(text)) + 1;
      expect(ordinal, s.menu.options.join()).toBeGreaterThan(0);
      return { ...req(), op: "pick", ordinal };
    };
    const pick = async (text: string) => {
      s = await send(select(text));
    };
    const ask = async (label: string, line: string, op = "say") => {
      wanted = label;
      const q = { ...req(), op, line };
      s = await send(q);
      expect(s.menu.options[0]).toContain("确认 · " + label);
      expect((await send(q)).revision).toBe(s.revision);
    };
    await pick("歇脚院");
    await pick("交谈");
    wanted = "前往";
    s = await send({ ...req(), op: "say", line: "先住一晚，房钱是多少？" });
    expect(s.menu.options.join()).not.toContain("确认 ·");
    expect(JSON.stringify(s.view)).toContain("我得先核一下账");
    await ask("前往石作棚", "怎样走到石作棚？");
    expect(s.view.notebook[0]).toContain("院主");
    const old = select("确认");
    await pick("暂时不用");
    expect(s.menu.options.join()).not.toContain("确认 ·");
    await expect(send(old)).rejects.toThrow("409");
    await ask("前往石作棚", "请指一指石作棚");
    s = await send({ op: "read", run: s.run });
    await pick("确认");
    expect(s.view.scene).toContain("石料");
    await pick("料桌");
    await pick("交谈");
    await ask("买木楔", "递钱买一包", "act");
    expect(s.view.coins).toBe(8);
    const payment = select("确认");
    s = await send(payment);
    expect(s.view.coins).toBe(4);
    expect((await send(payment)).view.coins).toBe(4);
    await pick("结束");
    await pick("石作棚");
    await pick("歇脚院");
    await pick("交谈");
    await ask("交付木楔", "我把东西带来了");
    await pick("确认");
    expect(s.view.coins).toBe(10);
    expect(s.view.bag).toHaveLength(0);
    const ledger = openLedger(
      join(root, "runs", s.run, "game.sqlite"),
      loadScene("worlds", "zhedu-v2"),
      "traveler",
      "readonly",
    );
    try {
      expect(ledger.replay()).toEqual(ledger.read());
      const state = ledger.read();
      state.cues!.features = [
        { name: "路标", at: "rest-yard", detail: "指向院外" } as never,
      ];
      expect(suggestions(state, "traveler").map((x) => x.label)).toContain(
        "查看路标",
      );
      expect(suggestions(state, "traveler").map((x) => x.label)).not.toContain(
        "前往南边菜地路口",
      );
    } finally {
      ledger.close();
    }
  } finally {
    srv.close();
    rmSync(root, { recursive: true, force: true });
  }
});
import { Ledger } from "../src/storage/ledger.ts";
import { bind } from "../src/alpha/scene.ts";
import { invitation } from "../src/alpha/offers.ts";
test("inspect a local feature only after confirmation, also on paged menus", () => {
  const actor = "traveler",
    s = bind(loadScene("worlds", "zhedu-v2"), actor);
  const d = new Ledger(
    ":memory:",
    s.entities,
    {
      ...s.cues,
      features: [{ name: "路标", at: "rest-yard", detail: "东行可达坡地。" }],
    },
    s.economy,
    s.work,
    { ...s.story, listener: actor, meetings: 0, said: [] },
  );
  try {
    const req = () => ({
      revision: d.read().revision,
      generation: d.menu(actor).generation,
      requestId: randomUUID(),
    });
    const pick = (label: string) => {
      const ordinal =
        d.menu(actor).options.findIndex((x) => x.includes(label)) + 1;
      expect(ordinal).toBeGreaterThan(0);
      return d.interact(actor, { ...req(), op: "pick", ordinal });
    };
    pick("歇脚院");
    pick("交谈");
    const c = suggestions(d.read(), actor).find((x) => x.label === "查看路标")!;
    const q = { ...req(), op: "say" as const, line: "看看路标" };
    expect(() => d.interact(actor, q, "好", false, "前往不存在的地方")).toThrow(
      "stale",
    );
    expect(d.interact(actor, q, invitation(c), false, c.label)).toBe("SUCCESS");
    expect(() =>
      d.interact(actor, { ...req(), op: "act", line: "前往 石作棚" }),
    ).toThrow("conversation action");
    const old = d.menu(actor).options;
    pick("下一页");
    pick("上一页");
    expect(d.menu(actor).options).toEqual(old);
    expect(pick("确认")).toBe("SUCCESS");
    expect(d.history().at(-1)?.result.perception[0]?.text).toBe(
      "东行可达坡地。",
    );
    expect(d.read()).toEqual(d.replay());
  } finally {
    d.close();
  }
});

test("lodging and escort questions cannot solicit travel or purchase offers", () => {
  const ballot = [
    "前往 路边棚",
    "前往 石作棚",
    "购买 西口简图 1 3",
    "购买 西口简图 2 6",
  ].map((line) => ({ line, label: line, panel: "talk" as const }));
  for (const text of [
    "我还不熟这里，能否在院里暂住几晚？有什么规矩或费用？",
    "先住一晚，房钱是多少？",
    "你平时往东送货吗？若有合适的短途，我愿意跟着走一程，看看路况和沿途的人家。",
    "我不想去路边棚",
    "买两张船票",
  ])
    expect(matchingOffers(ballot, text)).toEqual([]);
  expect(matchingOffers(ballot, "我要买两张简图")).toEqual([ballot[3]]);
  expect(matchingOffers(ballot, "我想去石作棚")).toEqual([ballot[1]]);
});

test("clause-level negation scopes exclusion without blocking valid sibling clauses, and disjunctions freeze", () => {
  const ballot = [
    "前往 路边棚",
    "前往 石作棚",
    "购买 木楔 1 4",
    "购买 西口简图 1 3",
    "购买 西口简图 2 6",
    "查看 路标",
  ].map((line) => ({ line, label: line, panel: "talk" as const }));
  // Negating purchase does not block positive travel/inspect clause
  expect(matchingOffers(ballot, "先别急着买木楔了，我想去石作棚")).toEqual([
    ballot[1],
  ]);
  expect(matchingOffers(ballot, "暂不买木楔，先看看路标")).toEqual([
    ballot[5],
  ]);
  // Negating one target still allows explicit positive sibling target
  expect(matchingOffers(ballot, "先别去路边棚，我想去石作棚")).toEqual([
    ballot[1],
  ]);
  expect(matchingOffers(ballot, "不要木楔，我要买两张简图")).toEqual([
    ballot[4],
  ]);
  // Pure negation and explicit disjunctions remain frozen
  for (const text of [
    "先别买木楔，也不要去路边棚",
    "先去石作棚还是先买简图？",
    "帮我看看路标或者去路边棚",
    "要不去石作棚？",
  ])
    expect(matchingOffers(ballot, text)).toEqual([]);
});
