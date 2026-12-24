import { spawn } from "node:child_process";
import { createInterface } from "node:readline";
import { mkdtempSync, rmSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
type Listener = (event: string, v: any) => void;
export function connectLuna(
  bin: string,
  onClose: () => void,
  isolated = false,
) {
  const cwd = mkdtempSync(join(tmpdir(), "locus-luna-"));
  const p = spawn(
    bin,
    [
      "app-server",
      ...(isolated
        ? ["--disable", "memories", "-c", "project_doc_max_bytes=0"]
        : []),
      "--listen",
      "stdio://",
      "--disable",
      "apps",
      "--disable",
      "plugins",
      "--disable",
      "shell_tool",
      "-c",
      'web_search="disabled"',
      "-c",
      "mcp_servers={}",
    ],
    {
      cwd,
      env: { HOME: homedir(), PATH: "/usr/bin:/bin", TMPDIR: cwd },
      stdio: ["pipe", "pipe", "ignore"],
    },
  );
  const requests = new Map<
      number,
      { ok: (x: any) => void; no: (e: Error) => void }
    >(),
    listeners = new Map<string, Listener>();
  let id = 0,
    closed = false;
  function close() {
    if (closed) return;
    closed = true;
    onClose();
    for (const r of requests.values()) r.no(Error("天理进程已停止"));
    requests.clear();
    for (const fn of listeners.values()) fn("closed", {});
    listeners.clear();
    p.kill("SIGKILL");
  }
  p.on("error", close);
  p.stdin.on("error", close);
  p.on("close", () => {
    close();
    rmSync(cwd, { recursive: true, force: true });
  });
  const send = (o: object) => p.stdin.write(JSON.stringify(o) + "\n");
  function rpc(method: string, params: object) {
    return new Promise<any>((ok, no) => {
      if (closed) return no(Error("天理进程已停止"));
      requests.set(++id, { ok, no });
      send({ id, method, params });
    });
  }
  createInterface({ input: p.stdout }).on("line", (line) => {
    try {
      const m = JSON.parse(line);
      if (m.method && m.id != null)
        return send({
          id: m.id,
          error: { code: -32601, message: "disabled" },
        });
      if (m.method)
        return listeners.get(m.params?.threadId)?.(m.method, m.params);
      const h = requests.get(m.id);
      requests.delete(m.id);
      if (m.error) h?.no(Error("天理接口请求失败"));
      else h?.ok(m.result);
    } catch {
      close();
    }
  });
  const ready = rpc("initialize", {
    clientInfo: { name: "locus_luna", title: "Locus", version: "1.0" },
  }).then(() => {
    send({ method: "initialized" });
  });
  void ready.catch(close);
  return { p, ready, rpc, cwd, close, listeners };
}
