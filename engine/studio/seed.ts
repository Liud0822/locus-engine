import { existsSync, readFileSync } from "node:fs";
import { createHash, randomUUID } from "node:crypto";
import { DatabaseSync } from "node:sqlite";
import { basename, dirname } from "node:path";
import { library } from "./library.ts";
import { materials } from "./materials.ts";
export async function seed(file: string, files: string[], book = "折渡") {
  const lib = library(file, undefined, true);
  const ids: number[] = [];
  const seen = new Set<string>();
  const put = async (
    kind: string,
    title: string,
    body: string,
    source: string,
    note: string,
  ) => {
    const state = lib.state(book),
      prev = state.rows.find((r) => r.source === source && r.kind === kind);
    if (prev?.body === body.trim()) return prev.id;
    const [id] = await lib.submit({
      book,
      kind,
      title,
      source,
      note,
      body,
      entry: prev?.entry ?? "",
      parent: prev?.id ?? 0,
      request: randomUUID(),
      refs: [],
      model: "",
      base: state.head,
    });
    return id!;
  };
  try {
    for (const [name, group, kind] of [
      ["LOCUS_WORLD_FOUNDATION_v0.1.md", "创世", "baseline"],
      ["LOCUS_REGION_ZHEDU_v0.1.md", "折渡", "baseline"],
      ["LOCUS_ZHEDU_PROPOSAL_v0.2.md", "地方故事提案 v0.2", "proposal"],
      ["LOCUS_ZHEDU_CANDIDATES.md", "八批天理生成候选集", "source"],
    ] as const) {
      const target = new URL("../../" + name, import.meta.url);
      if (!existsSync(target)) continue;
      const doc = readFileSync(target, "utf8");
      const sections = kind === "source" ? [doc] : doc.split(/(?=^## )/m);
      for (const [i, part] of sections.entries()) {
        const title =
          kind === "source"
            ? group
            : group +
              " · " +
              (i ? part.split("\n")[0]!.slice(3) : "卷首与版本说明");
        await put(
          kind,
          title,
          part,
          name + "#" + i,
          kind === "baseline"
            ? "作者侧创作基线，保留原文中的待定事项。"
            : "历史候选，未审定。",
        );
      }
    }
    // Bootstrap the reviewed texts only in a new Zhedu library. Never resurrect
    // withdrawn material or replace an author's subsequent guidance.
    if (
      book === "折渡" &&
      existsSync(new URL("../../LOCUS_WORLD_AUTHOR_GUIDE.md", import.meta.url)) &&
      !lib
        .state(book)
        .rows.some((r) =>
          ["accept", "reject", "defer", "guide", "author", "draft"].includes(
            r.kind,
          ),
        )
    ) {
      const guide =
        readFileSync(
          new URL("../../LOCUS_WORLD_AUTHOR_GUIDE.md", import.meta.url),
          "utf8",
        )
          .match(/^以 Locus[^]*/m)?.[0]
          .trim() ?? "";
      if (!guide.startsWith("以 Locus")) throw Error("请检查作者指导");
      const texts = [
        "LOCUS_KNOWLEDGE_ZHEDU_v0.2.md",
        "LOCUS_KNOWLEDGE_ZHEDU_v0.3.md",
      ].map((name) => {
        const doc = readFileSync(
          new URL("../../" + name, import.meta.url),
          "utf8",
        );
        const body = doc
          .match(/^## 折渡[^]*?(?=^(?:---|## 审定))/m)?.[0]
          .trim();
        if (!body) throw Error("请检查审定文本边界 " + name);
        return { name, body };
      });
      for (const { name, body } of texts) {
        const title = body.split("\n")[0]!.slice(3);
        const id = await put("source", title, body, name, "归档的作者审定原文");
        const source = lib.state(book).rows.find((r) => r.id === id)!;
        await lib.submit({
          book,
          kind: "accept",
          title,
          body,
          entry: source.entry,
          parent: id,
          request: randomUUID(),
          base: lib.state(book).head,
          refs: [],
          model: "",
          note: "沿用仓库审定，原书房编号仅用于溯源。",
        });
      }
      await put(
        "guide",
        "作者指导",
        guide,
        "",
        "来自 LOCUS_WORLD_AUTHOR_GUIDE.md",
      );
    }
    for (const f of files) {
      const run = basename(dirname(f)),
        db = new DatabaseSync(f, { readOnly: true });
      try {
        const batches = materials(db, run, book)
          .reverse()
          .filter((r) => {
            const h = createHash("sha256").update(r.body).digest("hex");
            if (seen.has(h)) return false;
            seen.add(h);
            return true;
          });
        if (!batches.length) continue;
        const body = batches
          .map((r) => "【" + r.source + "】\n" + r.body)
          .join("\n\n");
        ids.push(
          await put(
            "source",
            "试玩 · " + run.slice(0, 8) + " · " + batches.length + " 批",
            body,
            "run/" + run,
            "独立试玩局的发布内容，问答只代表可用证词。",
          ),
        );
      } finally {
        db.close();
      }
    }
    return { ids, batches: seen.size, rows: lib.state(book).rows.length };
  } finally {
    lib.close();
  }
}
if (import.meta.main) {
  const [file, ...files] = process.argv.slice(2);
  if (!file) throw Error("需要书房数据库路径");
  console.log(await seed(file, files));
}
