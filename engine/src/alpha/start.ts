import { builder } from "../tianli/build.ts";
import { metered } from "../npc/dialogue.ts";
import { execFile, execFileSync } from "node:child_process";
import { randomUUID, createHash } from "node:crypto";
import { mkdirSync, readFileSync, readdirSync } from "node:fs";
import { homedir } from "node:os";
import { join, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { once } from "node:events";
import { atomic, service } from "./service.ts";

process.umask(0o077);
const base = fileURLToPath(new URL("../../", import.meta.url));
const root = resolve(process.env.LOCUS_HOME ?? join(homedir(), ".locus-alpha"));
if ((root + sep).startsWith(resolve(base, "..") + sep))
  throw Error("请在代码目录之外设置 LOCUS_HOME");
mkdirSync(root, { recursive: true, mode: 0o700 });
function build() {
  const hash = createHash("sha256");
  for (const file of readdirSync(join(base, "src"), {
    recursive: true,
    encoding: "utf8",
  })
    .filter((x) => x.endsWith(".ts"))
    .sort()) {
    hash.update(file).update(readFileSync(join(base, "src", file)));
  }
  hash.update(readFileSync(join(base, "package-lock.json")));
  const digest = hash.digest("hex");
  try {
    const git = (...args: string[]) =>
      execFileSync("git", args, {
        cwd: base,
        encoding: "utf8",
        stdio: ["ignore", "pipe", "ignore"],
      }).trim();
    const commit = git("rev-parse", "HEAD");
    return git("status", "--porcelain", "--", "src", "package-lock.json")
      ? commit + "-local-" + digest
      : commit;
  } catch {
    return "source-" + digest;
  }
}
const port = Number(process.env.LOCUS_PORT ?? 4317);
const tokens = { web: randomUUID(), cli: randomUUID(), observer: randomUUID() };
const commit = build();
const online =
  !process.argv.includes("--demo") && process.env.LOCUS_NPC === "deepseek";
const mode = process.argv.includes("--demo") ? "demo" : process.env.LOCUS_BUILD;
if (mode && !["demo", "deepseek", "codex", "antigravity", "off"].includes(mode))
  throw Error("invalid build mode");
if ((online || mode === "deepseek") && !process.env.DEEPSEEK_API_KEY?.trim())
  throw Error(
    "Missing DEEPSEEK_API_KEY. Refusing to start paid mode or fall back to other providers. Use `npm run zhedu` for offline demo mode.",
  );
if (
  mode === "codex" &&
  (!process.env.LOCUS_HOME || process.env.LOCUS_TIANLI !== "codex")
)
  throw Error("请显式指定独立目录并授权 Codex");
if (
  mode === "antigravity" &&
  (!process.env.LOCUS_HOME || process.env.LOCUS_TIANLI !== "antigravity")
)
  throw Error("请显式指定独立目录并授权 Antigravity");
const maxBuildCalls = Number(process.env.LOCUS_MAX_BUILD_CALLS ?? 6);
if (!Number.isSafeInteger(maxBuildCalls) || maxBuildCalls < 1)
  throw Error("LOCUS_MAX_BUILD_CALLS must be a positive integer");
let buildCalls = 0;
const autoBuild =
  mode === "demo" ||
  mode === "deepseek" ||
  mode === "codex" ||
  mode === "antigravity"
    ? builder(
        mode,
        mode === "antigravity"
          ? process.env.LOCUS_AGY_BIN
          : mode === "codex"
            ? process.env.LOCUS_CODEX_BIN
            : "",
        mode === "deepseek"
          ? {
              deepseekKey: process.env.DEEPSEEK_API_KEY!,
              model:
                process.env.LOCUS_DEEPSEEK_BUILD_MODEL?.trim() ||
                "deepseek-v4-flash",
              gateModel:
                process.env.LOCUS_DEEPSEEK_GATE_MODEL?.trim() ||
                "deepseek-v4-flash",
            }
          : mode === "antigravity"
            ? {
                model: process.env.LOCUS_AGY_MODEL,
                gateModel: process.env.LOCUS_AGY_GATE_MODEL,
                effort: process.env.LOCUS_AGY_EFFORT,
              }
            : undefined,
        mode === "deepseek" ? () => ++buildCalls <= maxBuildCalls : undefined,
      )
    : undefined;
const dailyNpcCny = Number(process.env.LOCUS_DAILY_CNY ?? 1);
const server = service({
  ...(mode === "demo" ||
  mode === "deepseek" ||
  mode === "codex" ||
  mode === "antigravity"
    ? {
        buildMode: mode,
        build: autoBuild!,
      }
    : {}),
  ...(online
    ? {
        voice: metered(root, process.env.DEEPSEEK_API_KEY!, dailyNpcCny),
      }
    : {}),
  root,
  worlds: join(base, "worlds"),
  tokens,
  commit,
});
server.listen(port, "127.0.0.1");
await once(server, "listening");
const address = server.address();
if (!address || typeof address === "string") throw Error();
const url = "http://127.0.0.1:" + address.port;
atomic(
  join(root, "connection.json"),
  JSON.stringify({ url, token: tokens.cli }),
);
export const webUrl =
  url +
  (mode === "demo" ||
  mode === "deepseek" ||
  mode === "codex" ||
  mode === "antigravity"
    ? "/?zhedu#web="
    : "/#web=") +
  tokens.web;
export const observerUrl = url + "/#observer=" + tokens.observer;
if (process.env.LOCUS_MANUAL !== "1")
  console.log(
    (online ? "【付费 NPC 已开启】" : "【NPC 离线】") +
      "Locus 0.1 Preview · " +
      (mode === "deepseek"
        ? `DeepSeek 自动续建（上限 ${maxBuildCalls} 批）`
        : mode === "codex"
          ? "Codex 自动续建"
          : mode === "antigravity"
            ? "Antigravity 自动续建"
            : mode === "demo"
              ? "离线续建"
              : "续建关闭") +
      " · " +
      commit +
      (online || mode === "deepseek"
        ? `\n[费用保护说明] LOCUS_DAILY_CNY（当前 ¥${dailyNpcCny}）仅限制 NPC 调用估算额度，不是整局总费用硬上限；天理建设另受 LOCUS_MAX_BUILD_CALLS（当前 ${maxBuildCalls} 次）限制。`
        : "") +
      "\n存档目录 " +
      root +
      "\n玩家 " +
      webUrl +
      "\n只读观察 " +
      observerUrl +
      "\n入口含本次密钥，请勿转发。按 Ctrl+C 停服。",
  );
if (
  process.platform === "darwin" &&
  (process.env.LOCUS_OPEN === "1" ||
    (process.env.LOCUS_OPEN !== "0" && Boolean(process.stdout.isTTY)))
) {
  execFile("open", [webUrl, observerUrl], () => {});
}
for (const signal of ["SIGINT", "SIGTERM"])
  process.once(signal, () => {
    autoBuild?.close?.();
    server.close();
  });
