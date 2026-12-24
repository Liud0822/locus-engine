import { test, expect, vi } from "vitest";
import { service } from "../src/alpha/service.ts";
import { metered, gap } from "../src/npc/dialogue.ts";
import { gate } from "../src/tianli/gate.ts";
import { once } from "node:events";
import { randomUUID } from "node:crypto";
import { DatabaseSync } from "node:sqlite";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
test("NPC recovery, personal ignorance, failed answers and gaps have distinct audit trails", async () => {
  vi.stubEnv("LOCUS_GATE", "1");
  const root = mkdtempSync(join(tmpdir(), "trace-")),
    web = randomUUID();
  const answers = [
    "长".repeat(151),
    "看断面。",
    "我也不知道。",
    "<tool_call>{bad}</tool_call>",
    "",
    gap,
  ];
  const cases: any[] = [];
  const respond = gate(
    async (_, data) => {
      cases.push(data);
      return { kind: "evidence", decision: "wake", reason: "线索" };
    },
    () => {},
    async () => {},
  );
  const srv = service({
    root,
    worlds: "worlds",
    commit: "test",
    tokens: { web, observer: randomUUID(), cli: randomUUID() },
    voice: metered(root, "fake", 1, () => async (msgs) => ({
      content: JSON.parse(
        (msgs[1] as any).content.startsWith("{")
          ? (msgs[1] as any).content
          : "{}",
      ).kind
        ? "YES"
        : answers.shift()!,
    })),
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
    const a = srv.address();
    if (!a || typeof a === "string") throw Error();
    const port = a.port;
    let s: any;
    async function send(action: object) {
      const res = await fetch("http://127.0.0.1:" + port + "/alpha/2", {
        method: "POST",
        headers: {
          authorization: "Bearer " + web,
          "content-type": "application/json",
        },
        body: JSON.stringify(
          s
            ? {
                run: s.run,
                generation: s.menu.generation,
                revision: s.revision,
                requestId: randomUUID(),
                ...action,
              }
            : action,
        ),
      });
      expect(res.status).toBe(200);
      s = await res.json();
    }
    await send({ op: "new", profile: "阿禾", version: "zhedu-v2" });
    for (const choice of ["歇脚院", "交谈"])
      await send({
        op: "pick",
        ordinal:
          s.menu.options.findIndex((t: string) => t.includes(choice)) + 1,
      });
    for (const line of [
      "怎么判断纹路？",
      "你知道吗？",
      "旧料簿哪年记的？",
      "哪有修缮记录？",
    ])
      await send({ op: "say", line });
    expect(cases.map((x) => [x.cause, x.line])).toEqual([
      ["failure", "旧料簿哪年记的？"],
      ["gap", "哪有修缮记录？"],
    ]);
    expect(s.view.exploration).toHaveLength(2);
    const db = new DatabaseSync(join(root, "usage.sqlite"));
    try {
      expect(
        db
          .prepare(
            "select result from npc_trace where stage!='相关性' order by rowid",
          )
          .all()
          .map((x) => x.result),
      ).toEqual([
        "over 150",
        "正常",
        "正常",
        "JSON 解析失败",
        "empty reply",
        "资料缺口",
      ]);
    } finally {
      db.close();
    }
  } finally {
    srv.close();
    vi.unstubAllEnvs();
    rmSync(root, { recursive: true, force: true });
  }
});
