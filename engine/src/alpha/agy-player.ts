import { playerView } from "./player-view.ts";
import { sessionUsage } from "./usage.ts";
import { channel } from "node:diagnostics_channel";
import { spawn, type ChildProcessWithoutNullStreams } from "node:child_process";
import { createInterface } from "node:readline";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { dirname, isAbsolute, join } from "node:path";
import type { player } from "./player.ts";

type Screen = ReturnType<ReturnType<typeof player>["observe"]>;

const ERROR_BYTES = 8192;
const MAX_RESULT_BYTES = 512 * 1024;
const rules = readFileSync(
  new URL("../../mac/explore-v1.txt", import.meta.url),
  "utf8",
).trim();

const actionSchema = {
  type: "object",
  additionalProperties: false,
  required: ["op", "ordinal", "line"],
  properties: {
    op: { type: "string", enum: ["pick", "say", "act", "stop"] },
    ordinal: { type: "integer", minimum: 1, maximum: 100 },
    line: { type: "string", maxLength: 300 },
  },
};

export type AgyPlayerOptions = {
  model?: string | undefined;
  effort?: string | undefined;
  view?: "full" | "delta";
  timeoutMs?: number | undefined;
};

// Keep upstream messages, which can contain prompt text or credentials, out of local logs.
export function agyPlayerFailure(
  detail: string,
  fallback = "玩家回合未完成，原因未知",
) {
  if (
    /429|quota|rate.limit|resource.exhausted|capacity|usageLimit/i.test(detail)
  )
    return "玩家额度不足";
  if (/contextWindow|context length|too many tokens|token limit/i.test(detail))
    return "玩家上下文超限";
  if (/401|403|unauthenticated|not logged|sign.in|login required/i.test(detail))
    return "玩家登录失效";
  if (/timeout|timed.out|deadline.exceeded/i.test(detail))
    return "玩家请求超时";
  if (/connection|network|unavailable|ECONN|ENOTFOUND|DNS|stream/i.test(detail))
    return "玩家连接中断";
  if (
    /invalidRequest|invalid schema|INVALID_ARGUMENT|unknown model/i.test(detail)
  )
    return "玩家请求格式错误";
  return fallback;
}

function isolatedEnv(dir: string) {
  return {
    HOME: homedir(),
    PATH: dirname(process.execPath) + ":/usr/bin:/bin:/usr/sbin:/sbin",
    TMPDIR: dir,
    AGY_CLI_NONINTERACTIVE_HEADLESS: "true",
  };
}

function checkLogin(bin: string, dir: string) {
  return new Promise<void>((resolve, reject) => {
    const child = spawn(bin, ["login", "--status"], {
      cwd: dir,
      env: isolatedEnv(dir),
      stdio: "pipe",
    });
    let diag = Buffer.alloc(0);
    const collect = (part: Buffer) => {
      if (diag.length < ERROR_BYTES)
        diag = Buffer.concat([
          diag,
          part.subarray(0, ERROR_BYTES - diag.length),
        ]);
    };
    child.stdout.on("data", collect);
    child.stderr.on("data", collect);
    child.stdin.end();
    child.on("error", () => reject(Error("玩家进程启动失败")));
    child.on("close", (code) =>
      code === 0
        ? resolve()
        : reject(Error(agyPlayerFailure(diag.toString(), "玩家登录失效"))),
    );
  });
}

export async function freshAgyPlayer(
  bin: string,
  options: AgyPlayerOptions = {},
) {
  if (!isAbsolute(bin)) throw Error("请指定 Antigravity CLI 的绝对路径");
  const model =
    options.model?.trim() ||
    process.env.LOCUS_AGY_PLAYER_MODEL?.trim() ||
    "gemini-4-carbon-low";
  const effort = options.effort?.trim();
  const timeoutMs = options.timeoutMs ?? 180_000;
  const dir = mkdtempSync(join(tmpdir(), "locus-agy-player-"));
  let child: ChildProcessWithoutNullStreams | undefined;
  let closed = false;
  let turns = 0;
  let diag = Buffer.alloc(0);
  let pending:
    | {
        resolve: (frame: any) => void;
        reject: (err: Error) => void;
      }
    | undefined;

  const cleanup = () => {
    if (closed) return;
    closed = true;
    const wait = pending;
    pending = undefined;
    if (child) {
      try {
        child.stdin.end();
      } catch {}
      try {
        child.kill("SIGKILL");
      } catch {}
      child = undefined;
    }
    try {
      rmSync(dir, { recursive: true, force: true });
    } catch {}
    wait?.reject(Error("玩家进程已停止"));
  };

  try {
    await checkLogin(bin, dir);
    const schemaFile = join(dir, "schema.json");
    writeFileSync(schemaFile, JSON.stringify(actionSchema), { mode: 0o600 });
    const args = [
      "--input-format",
      "stream-json",
      "--output-format",
      "stream-json",
      "--json-schema",
      schemaFile,
      "--disable-slash-commands",
      "--sandbox",
      ...(model ? ["--model", model] : []),
      ...(effort ? ["--effort", effort] : []),
      "-p",
      "",
    ];
    child = spawn(bin, args, {
      cwd: dir,
      env: isolatedEnv(dir),
      stdio: "pipe",
    });
    child.stderr.on("data", (part: Buffer) => {
      if (diag.length < ERROR_BYTES)
        diag = Buffer.concat([
          diag,
          part.subarray(0, ERROR_BYTES - diag.length),
        ]);
    });
    child.stdin.on("error", () => {
      /* close handles exit */
    });
    const rl = createInterface({ input: child.stdout, crlfDelay: Infinity });
    rl.on("line", (line) => {
      if (!line.trim()) return;
      if (Buffer.byteLength(line, "utf8") > MAX_RESULT_BYTES) {
        if (pending) {
          const wait = pending;
          pending = undefined;
          wait.reject(Error("玩家请求格式错误"));
        }
        cleanup();
        return;
      }
      let frame: any;
      try {
        frame = JSON.parse(line);
      } catch {
        return;
      }
      if (frame?.event !== "result") return;
      const wait = pending;
      pending = undefined;
      wait?.resolve(frame);
    });
    child.on("error", () => {
      const wait = pending;
      pending = undefined;
      cleanup();
      wait?.reject(Error("玩家进程已停止"));
    });
    child.on("close", () => {
      const wait = pending;
      pending = undefined;
      const detail = diag.toString();
      cleanup();
      wait?.reject(Error(agyPlayerFailure(detail, "玩家进程已停止")));
    });

    const measure = sessionUsage();
    const encode = playerView(options.view ?? "delta");
    const sendTurn = async (
      content: string,
      view?: ReturnType<typeof encode>,
    ) => {
      const started = Date.now();
      let expired = false;
      const frame = await new Promise<any>((resolve, reject) => {
        const timer = setTimeout(() => {
          expired = true;
          pending = undefined;
          cleanup();
          reject(Error("玩家回合等待超时"));
        }, timeoutMs);
        pending = {
          resolve: (v) => {
            clearTimeout(timer);
            resolve(v);
          },
          reject: (e) => {
            clearTimeout(timer);
            reject(expired ? Error("玩家回合等待超时") : e);
          },
        };
        child!.stdin.write(
          JSON.stringify({
            event: "user",
            message: { role: "user", content },
          }) + "\n",
        );
      });
      const envelope = frame?.result;
      if (!envelope || typeof envelope !== "object")
        throw Error("玩家请求格式错误");
      const measured = measure(envelope.usage ?? {});
      channel("locus.antigravity.usage").publish({
        role: "player",
        model,
        i: turns,
        retried: !view,
        promptBytes: Buffer.byteLength(content),
        ...(view
          ? {
              viewBytes: Buffer.byteLength(view.text),
              baselineBytes: view.baselineBytes,
              snapshot: view.snapshot,
            }
          : {}),
        ...measured,
        ms: Date.now() - started,
      });
      if (envelope.status !== "SUCCESS")
        throw Error(
          agyPlayerFailure(
            String(envelope.error ?? "") + " " + diag.toString(),
            "玩家回合未完成，原因未知",
          ),
        );
      let a: any;
      if (
        envelope.structured_output &&
        typeof envelope.structured_output === "object"
      ) {
        a = envelope.structured_output;
      } else if (typeof envelope.response === "string") {
        try {
          a = JSON.parse(envelope.response);
        } catch {
          throw Error("玩家请求格式错误");
        }
      } else {
        throw Error("玩家请求格式错误");
      }
      return { a, tokens: measured.tokens ?? 0, cached: measured.cached };
    };

    const parseAction = (a: any, screen: Screen) => {
      if (a.op === "stop") return { stop: true as const };
      if (
        a.op === "pick" &&
        Number.isInteger(a.ordinal) &&
        screen.options[a.ordinal - 1]
      )
        return { action: { op: "pick" as const, ordinal: a.ordinal } };
      if (
        screen.freeInput &&
        (a.op === "say" || a.op === "act") &&
        typeof a.line === "string" &&
        a.line.trim() &&
        Array.from(a.line.trim()).length <= 300
      )
        return {
          action: { op: a.op as "say" | "act", line: a.line.trim() },
        };
      return null;
    };

    const next = async (screen: Screen) => {
      if (closed || !child) throw Error("玩家进程已停止");
      if (pending) throw Error("请等待上次操作返回。");
      const view = encode(screen);
      const content = (turns === 0 ? rules + "\n" : "") + view.text;
      turns++;
      let { a, tokens, cached } = await sendTurn(content, view);
      let parsed = parseAction(a, screen);
      let retried = false;
      if (!parsed) {
        retried = true;
        const allowed = screen.freeInput
          ? `op 仅限 pick(1..${screen.options.length})、say、act 或 stop`
          : `op 仅限 pick(1..${screen.options.length}) 或 stop`;
        const retry = await sendTurn(
          `格式无效：${allowed}。请重新返回单个 JSON。`,
        );
        tokens += retry.tokens;
        cached =
          cached == null || retry.cached == null
            ? undefined
            : cached + retry.cached;
        parsed = parseAction(retry.a, screen);
      }
      if (!parsed) throw Error("玩家请求格式错误");
      if ("stop" in parsed) {
        cleanup();
        return {
          action: null,
          tokens,
          cached,
          ...(retried ? { retried } : {}),
        };
      }
      return {
        action: parsed.action,
        tokens,
        cached,
        ...(retried ? { retried } : {}),
      };
    };

    return { next, close: cleanup, model };
  } catch (e) {
    cleanup();
    throw e;
  }
}
