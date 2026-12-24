import { existsSync } from "node:fs";
import { join } from "node:path";
import { structuredCodex } from "../tianli/codex.ts";
import { structuredAgy } from "../tianli/antigravity.ts";
import { randomUUID } from "node:crypto";
import { browse, directory, maintain, searchAtlas } from "../tianli/atlas.ts";
const [run, op = "dir", arg = "", page = "0"] = process.argv.slice(2);
if (!process.env.LOCUS_HOME || !run || !/^[-a-f0-9]{36}$/.test(run))
  throw Error("请设置 LOCUS_HOME 并指定存档编号");
const file = join(process.env.LOCUS_HOME, "runs", run, "game.sqlite");
if (!existsSync(file)) throw Error("未找到存档");
if (op === "dir")
  console.log(directory(file, arg, Math.max(0, parseInt(page) || 0)));
else if (["read", "region", "timeline", "links", "gaps", "search"].includes(op))
  console.log(searchAtlas(file, op, arg));
else if (op === "list")
  console.log(
    browse(file, arg).articles.map((a) => [a.id, a.title, a.version]),
  );
else if (op === "study" || op === "retry") {
  const topic = op === "study" ? arg.trim() : undefined;
  if (op === "study" && !topic) throw Error("缺少专题");
  if (op === "retry" && !/^[a-f0-9-]{36}$/.test(arg))
    throw Error("请指定游戏批次编号");
  const mode = process.env.LOCUS_TIANLI;
  if (mode !== "codex" && mode !== "antigravity")
    throw Error("专题写入需显式指定 LOCUS_TIANLI");
  const cli =
    (mode === "codex"
      ? process.env.LOCUS_CODEX_BIN
      : process.env.LOCUS_AGY_BIN) ?? "";
  await maintain(
    file,
    op === "study" ? randomUUID() : arg,
    cli,
    { model: process.env.LOCUS_AGY_MODEL },
    mode === "codex"
      ? structuredCodex(cli)
      : structuredAgy(cli, {
          model: process.env.LOCUS_AGY_MODEL,
          effort: process.env.LOCUS_AGY_EFFORT,
        }),
    topic,
  );
  console.log(browse(file).coverage);
} else throw Error("未知操作");
