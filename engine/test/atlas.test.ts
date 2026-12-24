import { test, expect } from "vitest";
import { game } from "../src/alpha/service.ts";
import {
  browse,
  maintain,
  directory,
  searchAtlas,
} from "../src/tianli/atlas.ts";
import { mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
const path = "制度/公地、水道与资源归属";
const mock = (title: string, edit = "new", bad = false) => {
  const msgs: string[] = [];
  const entries = [
    {
      path,
      title,
      edit,
      area: "折渡",
      era: "战后",
      category: "制度",
      layer: "存疑",
      summary: "共用的水道",
      body: "仅为水沟维护个案。",
      sources: ["提案19"],
      links: [],
      gaps: ["谁承担清沟费用"],
      uncertain: "地区边界待核",
    },
  ];
  const calls = [
    { paths: [path] },
    {
      calls: [
        { tool: "read", query: "提案19" },
        ...(edit === "new" ? [] : [{ tool: "read", query: edit }]),
      ],
      missing: [],
    },
    {
      entries: bad
        ? [...entries, { ...entries[0], title: "坏引用", sources: ["未读"] }]
        : entries,
      missing: [],
    },
  ];
  return {
    msgs,
    send: async (s: string) => {
      msgs.push(s);
      return { result: calls.shift(), tokens: 1 };
    },
  };
};
function setup() {
  const root = mkdtempSync(join(tmpdir(), "atlas-"));
  const play = game({
    root,
    worlds: "worlds",
    tokens: { web: "x", cli: "y", observer: "z" },
    commit: "test",
  });
  const run = play("web", {
    op: "new",
    version: "zhedu-v2",
    profile: "阿禾",
  }).run!;
  const file = join(root, "runs", run, "game.sqlite");
  return {
    file,
    play,
    run,
    clean: () => rmSync(root, { recursive: true, force: true }),
  };
}
test("directory to cards to selected text, no knowledge on player API", async () => {
  const { file, play, run, clean } = setup();
  try {
    const m = mock("清沟约定");
    await maintain(file, "a", "/fake", {}, m.send, "水道");
    expect(m.msgs).toHaveLength(3);
    expect(m.msgs[0]).not.toContain("提案19");
    expect(m.msgs[1]).toContain("提案19");
    expect(m.msgs[2]).not.toContain("大纲16");
    expect(JSON.stringify(play("web", { op: "read", run }))).not.toContain(
      "清沟约定",
    );
    const q = { op: "atlas", run, query: "@制度", offset: 0 };
    expect(() => play("web", q)).toThrow();
    expect(() => play("cli", q)).toThrow();
    expect(JSON.stringify(play("observer", q))).toContain("清沟约定");
    expect(searchAtlas(file, "search", "灌溉").map((d) => d.id)).toContain(
      "提案19",
    );
    expect(searchAtlas(file, "gaps", "征粮")).toHaveLength(0);
    for (const top of directory(file) as string[])
      for (const sub of directory(file, top) as string[])
        expect(directory(file, top + "/" + sub).length).toBeGreaterThan(0);
  } finally {
    clean();
  }
});
test("duplicate batch is idempotent, versions retained and invalid citations roll back", async () => {
  const { file, clean } = setup();
  try {
    const m = mock("水道");
    await maintain(file, "a", "/fake", {}, m.send, "共用");
    await maintain(file, "a", "/fake", {}, m.send, "共用");
    expect(m.msgs.length).toBe(3);
    const id = browse(file).articles[0].id;
    await maintain(file, "b", "/fake", {}, mock("旧水道", id).send, "修订");
    const d = browse(file).articles[0];
    expect(d.version).toBe(2);
    expect(d.versions[0].title).toBe("水道");
    await expect(
      maintain(
        file,
        "c",
        "/fake",
        {},
        mock("新水道", "new", true).send,
        "核查",
      ),
    ).rejects.toThrow("引用无效");
    expect(browse(file).total).toBe(1);
    expect(browse(file).tasks[0]?.status).toBe("待重试");
  } finally {
    clean();
  }
});
