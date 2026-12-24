import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { setTimeout as delay } from "node:timers/promises";

const file = (root, n) => join(root, "decision-" + n + ".txt");
export function decide(root, n, decision) {
  const s = JSON.parse(readFileSync(join(root, "summary.json"), "utf8"));
  if (
    !s.long ||
    s.reason !== "checkpoint" ||
    s.target !== n ||
    s.batches !== n ||
    !Number.isSafeInteger(n) ||
    !["continue", "stop"].includes(decision)
  )
    throw Error("只可在当前检查点选择 continue 或 stop");
  writeFileSync(file(root, n), decision, { flag: "wx", mode: 0o600 });
}
export async function waitForDecision(root, n) {
  for (;;) {
    try {
      const action = readFileSync(file(root, n), "utf8");
      if (action === "continue" || action === "stop") return action;
    } catch (e) {
      if (e.code !== "ENOENT") throw e;
    }
    await delay(500);
  }
}
if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(process.argv[1]).href
) {
  const [root, n, decision] = process.argv.slice(2);
  if (!root || !n || !decision)
    throw Error("node mac/checkpoint.mjs 局目录 批次 continue|stop");
  decide(root, Number(n), decision);
}
