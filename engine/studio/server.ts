import { materials } from "./materials.ts";
import { createServer } from "node:http";
import { randomBytes } from "node:crypto";
import { DatabaseSync } from "node:sqlite";
import { homedir } from "node:os";
import { join, resolve } from "node:path";
import {
  existsSync,
  readFileSync,
  mkdirSync,
  writeFileSync,
  unlinkSync,
} from "node:fs";
import { execFile } from "node:child_process";
import { library } from "./library.ts";
process.umask(0o077);
const root = resolve(
  process.env.LOCUS_STUDIO_HOME || join(homedir(), ".locus-studio"),
);
mkdirSync(root, { recursive: true, mode: 0o700 });
const port = Number(process.env.LOCUS_STUDIO_PORT || 4335);
const host = "127.0.0.1:" + port,
  url = "http://" + host;
const token = randomBytes(24).toString("hex");
const path = join(root, "manual.json");
const lib = library(join(root, "library.sqlite"));
const open = () => {
  if (
    process.platform === "darwin" &&
    (process.env.LOCUS_OPEN === "1" ||
      (process.env.LOCUS_OPEN !== "0" && Boolean(process.stdout.isTTY)))
  )
    execFile("/usr/bin/open", [url + "/#" + token]);
};
const server = createServer(async (req, res) => {
  res.setHeader("Cache-Control", "no-store");
  res.setHeader(
    "Content-Security-Policy",
    "default-src 'self'; style-src 'self' 'unsafe-inline'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'",
  );
  res.setHeader("X-Content-Type-Options", "nosniff");
  const reply = (status: number, data: any) => {
    res
      .writeHead(status, { "Content-Type": "application/json; charset=utf-8" })
      .end(JSON.stringify(data));
  };
  if (req.headers.host !== host) return reply(403, { error: "仅本机访问" });
  const file =
    req.url === "/" ? "index.html" : req.url === "/app.js" ? "app.js" : "";
  if (file && req.method === "GET") {
    res.writeHead(200, {
      "Content-Type":
        file === "index.html"
          ? "text/html; charset=utf-8"
          : "text/javascript; charset=utf-8",
    });
    res.end(readFileSync(new URL(file, import.meta.url)));
    return;
  }
  if (
    req.method !== "POST" ||
    req.headers.authorization !== "Bearer " + token ||
    req.headers["content-type"] !== "application/json" ||
    (req.headers.origin && req.headers.origin !== url)
  )
    return reply(403, { error: "请用启动器重新打开" });
  try {
    let s = "";
    req.setEncoding("utf8");
    for await (const part of req) {
      s += part;
      if (s.length > 160000) throw Error("输入过长");
    }
    const input = JSON.parse(s);
    if (!input || typeof input !== "object" || Array.isArray(input))
      throw Error("输入格式错误");
    if (req.url === "/state") return reply(200, lib.state(input.book));
    if (req.url === "/submit")
      return reply(200, { ids: await lib.submit(input) });
    if (req.url === "/materials") {
      const home = process.env.LOCUS_SOURCE_HOME;
      if (!home || !input.run || !/^[a-f0-9-]{36}$/.test(input.run))
        throw Error("请指定要读取的试玩存档编号");
      const source = join(home, "runs", input.run, "game.sqlite");
      if (!existsSync(source)) throw Error("找不到这份试玩存档");
      const db = new DatabaseSync(source, { readOnly: true });
      try {
        return reply(
          200,
          materials(db, input.run, input.book, input.includeIntent === true),
        );
      } finally {
        db.close();
      }
    }
    return reply(404, { error: "未知操作" });
  } catch (e) {
    const msg = e instanceof Error ? e.message : "";
    reply(400, {
      error:
        /^[\u4e00-\u9fa5A-Za-z0-9、， 。；]+$/.test(msg) && msg.length < 100
          ? msg
          : "请求未完成。请检查客户端登录、超时或输入格式。",
    });
  }
});
server.on("error", () => {
  console.error("书房端口不可用，请检查是否已启动。");
  lib.close();
  process.exitCode = 1;
});
server.listen(port, "127.0.0.1", () => {
  writeFileSync(path, JSON.stringify({ pid: process.pid, url, token }), {
    mode: 0o600,
  });
  console.log("世界书房已打开，按 Ctrl+C 停止。");
  open();
});
for (const signal of ["SIGTERM", "SIGINT"] as const)
  process.once(signal, () => {
    server.close(() => {
      lib.close();
      if (
        existsSync(path) &&
        JSON.parse(readFileSync(path, "utf8")).pid === process.pid
      )
        unlinkSync(path);
    });
  });
