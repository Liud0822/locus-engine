// Runs the same HTTP path as the editor, against a new disposable library only.
import { readFileSync, mkdtempSync } from "node:fs";
import { randomUUID } from "node:crypto";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { spawn } from "node:child_process";
import { setTimeout as sleep } from "node:timers/promises";
import assert from "node:assert/strict";
import { once } from "node:events";
if (
  process.argv[2] !== "--live" ||
  !process.env.LOCUS_SOURCE_HOME ||
  !process.argv[3]
)
  throw Error("需选择隔离来源目录和存档编号并显式启用实测");
const root = mkdtempSync(join(tmpdir(), "locus-author-check-"));
const port = "14335";
const start = async () => {
  const proc = spawn(process.execPath, ["studio/server.ts"], {
    env: {
      ...process.env,
      LOCUS_STUDIO_HOME: root,
      LOCUS_STUDIO_PORT: port,
      LOCUS_LUNA: "1",
      LOCUS_OPEN: "0",
    },
    stdio: "inherit",
  });
  for (let i = 0; i < 100; i++) {
    await sleep(100);
    try {
      const m = JSON.parse(readFileSync(join(root, "manual.json"), "utf8"));
      if (m.pid === proc.pid) return { proc, ...m };
    } catch {}
  }
  proc.kill();
  throw Error("书房启动失败");
};
console.log("临时试验库", root);
let server = await start();
const stop = async () => {
  const exit = once(server.proc, "exit");
  server.proc.kill();
  await exit;
};
async function api(method: string, body: object) {
  const res = await fetch(server.url + "/" + method, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Authorization: "Bearer " + server.token,
    },
    body: JSON.stringify(body),
  });
  const r = await res.json();
  if (!res.ok) throw Error(r.error);
  return r;
}
const book = "隔离验收 · 模拟编辑意见";
const read = () => api("state", { book });
async function add(
  kind: string,
  body: string,
  parent = 0,
  note = "",
  refs: number[] = [],
  source = "",
) {
  const s = await read(),
    prev = s.rows.find((r: any) => r.id === parent);
  const input = {
    book,
    kind,
    model: "codex",
    entry: prev?.entry ?? "",
    title: prev?.title ?? "本局公开材料",
    base: s.head,
    body,
    parent,
    note,
    refs,
    source,
    request: randomUUID(),
  };
  const a = await api("submit", input);
  assert.deepEqual(a, await api("submit", input));
  const r = (await read()).rows.find((x: any) => x.id === a.ids[0]);
  console.log(r.kind, r.id, r.title, r.usage, r.elapsed);
  return r;
}
try {
  const sources = await api("materials", { run: process.argv[3] });
  assert(sources.length);
  const src = await add(
    "source",
    sources[0].body,
    0,
    "仅供演示",
    [],
    sources[0].source,
  );
  const first = await add(
    "draft",
    "从这份折渡材料出发，写一个你想写的故事。",
    0,
    "",
    [src.id],
  );
  await stop();
  server = await start();
  const revision = await add(
    "author",
    first.body + "\n\n后来，有人把一只空筐留在了门口。",
    first.id,
    "模拟意见，仅用于验证。保留空筐的细节，留给读者判断是谁放的。",
  );
  const accepted = await add(
    "accept",
    revision.body,
    revision.id,
    "模拟审定，不进入正式书房。",
  );
  const next = await add("draft", "接下来发生了什么？", 0, "", [accepted.id]);
  const end = await read();
  assert(end.memory.id === next.id + 1 && end.memory.parent === first.id + 1);
  assert(JSON.parse(next.refs).includes(revision.id));
  assert.equal(end.rows.length, 7);
  console.log("重启、版本、引用、记忆替换通过");
} finally {
  await stop();
}
