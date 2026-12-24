import { DatabaseSync } from "node:sqlite";
import { join } from "node:path";
import { homedir } from "node:os";
import { inbox, acknowledge } from "../npc/inbox.ts";
const [run, token, ...extra] = process.argv.slice(2);
if (
  !run ||
  !/^([a-f0-9]{8}-([a-f0-9]{4}-){3}[a-f0-9]{12})$/.test(run) ||
  extra.length
)
  throw Error("请提供本局目录名，可选已读批次凭据");
const file = join(
  process.env.LOCUS_HOME ?? join(homedir(), ".locus-alpha"),
  "runs",
  run,
  "game.sqlite",
);
import { statSync } from "node:fs";
if (!statSync(file).isFile()) throw Error("missing ledger");
const db = new DatabaseSync(file, { readOnly: !token });
try {
  if (token) {
    acknowledge(db, token);
    console.log("已标记为读过，未执行行动。");
  } else console.log(JSON.stringify(inbox(db), null, 2));
} finally {
  db.close();
}
