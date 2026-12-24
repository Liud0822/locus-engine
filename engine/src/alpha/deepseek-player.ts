import { channel } from "node:diagnostics_channel";
import { readFileSync } from "node:fs";
import { playerView } from "./player-view.ts";
import type { player } from "./player.ts";

type Screen = ReturnType<ReturnType<typeof player>["observe"]>;

const rules = readFileSync(
  new URL("../../mac/explore-v1.txt", import.meta.url),
  "utf8",
).trim();

const formatRule =
  '只返回单个 JSON 对象：{"op":"pick"|"say"|"act"|"stop","ordinal":1起整数,"line":"字符串"}。pick 和 stop 时 line 为空字符串，say 和 act 时 ordinal 填 1 且 line 不超过 300 字。';

export type DeepSeekPlayerOptions = {
  model?: string | undefined;
  view?: "full" | "delta" | undefined;
  timeoutMs?: number | undefined;
  maxTokens?: number | undefined;
  endpoint?: string | undefined;
};

// Keep upstream messages, which can contain prompt text or credentials, out of local logs.
export function deepseekPlayerFailure(
  detail: string,
  fallback = "玩家回合未完成，原因未知",
) {
  if (/402|429|quota|rate.limit|insufficient|balance/i.test(detail))
    return "玩家额度不足";
  if (/context|too many tokens|token limit|maximum context/i.test(detail))
    return "玩家上下文超限";
  if (
    /401|403|unauthorized|authentication|invalid api|missing api/i.test(detail)
  )
    return "玩家登录失效";
  if (/timeout|timed.out|abort/i.test(detail)) return "玩家请求超时";
  if (/connection|network|fetch failed|ECONN|ENOTFOUND|DNS/i.test(detail))
    return "玩家连接中断";
  if (/400|invalid|schema|json/i.test(detail)) return "玩家请求格式错误";
  return fallback;
}

type Message = { role: "system" | "user" | "assistant"; content: string };

export async function freshDeepSeekPlayer(
  apiKey: string,
  options: DeepSeekPlayerOptions = {},
) {
  if (!apiKey.trim()) throw Error("玩家登录失效");
  const model =
    options.model?.trim() ||
    process.env.LOCUS_DEEPSEEK_PLAYER_MODEL?.trim() ||
    process.env.LOCUS_NPC_MODEL?.trim() ||
    "deepseek-v4-flash";
  const endpoint =
    options.endpoint?.trim() || "https://api.deepseek.com/chat/completions";
  const timeoutMs = options.timeoutMs ?? 60_000;
  const maxTokens = options.maxTokens ?? 512;
  let encode = playerView(options.view ?? "delta");
  const messages: Message[] = [
    {
      role: "system",
      content:
        rules +
        "\n" +
        formatRule +
        " freeInput=false时仅允许pick或stop，不能say或act。当前画面的bag和coins为实际持有物和余额。say 只说话，不改变财物。act 只表示尝试。已有菜单操作用 pick 执行；交谈选项会随对话展开。未看到实际持有变化时不能认定已成交或交付，即使对方口头说已收讫。往事只作回忆，记载尝试不表示成功。可在JSON中附goal字段简记自己的当前打算，最多60字。",
    },
  ];
  const recent: string[] = [];
  const changes: string[] = [];
  const visited: string[] = [];
  let lastAction = "",
    assets = "",
    goal = "";
  let closed = false;
  let busy = false;
  let turns = 0;

  const cleanup = () => {
    if (closed) return;
    closed = true;
    messages.length = 0;
  };

  const callModel = async (
    userContent: string,
    view?: ReturnType<typeof encode>,
  ) => {
    const started = Date.now();
    const requestMessages: Message[] = [
      ...messages,
      { role: "user", content: userContent },
    ];
    let res: Response;
    try {
      res = await fetch(endpoint, {
        method: "POST",
        redirect: "error",
        signal: AbortSignal.timeout(timeoutMs),
        headers: {
          authorization: "Bearer " + apiKey,
          "content-type": "application/json",
        },
        body: JSON.stringify({
          model,
          thinking: { type: "disabled" },
          response_format: { type: "json_object" },
          max_tokens: maxTokens,
          stream: false,
          messages: requestMessages,
        }),
      });
    } catch (e) {
      throw Error(
        deepseekPlayerFailure(
          e instanceof Error ? e.name + " " + e.message : String(e),
          "玩家连接中断",
        ),
      );
    }
    if (!res.ok)
      throw Error(
        deepseekPlayerFailure("HTTP " + res.status, "玩家回合未完成，原因未知"),
      );
    let data: any;
    try {
      data = await res.json();
    } catch {
      throw Error("玩家请求格式错误");
    }
    const choice = data?.choices?.[0];
    const raw =
      typeof choice?.message?.content === "string"
        ? choice.message.content.trim()
        : "";

    const cleaned = raw.replace(/^```(?:json)?\s*|\s*```$/gi, "").trim();
    let parsedJson: any = null;
    if (choice?.finish_reason === "stop") {
      try {
        parsedJson = JSON.parse(cleaned);
      } catch {
        /* retry after recording usage */
      }
    }
    const u = data?.usage ?? {};
    const promptTotal = Number(u.prompt_tokens ?? 0);
    const cached = Number(u.prompt_cache_hit_tokens ?? 0);
    const input =
      u.prompt_cache_miss_tokens != null
        ? Number(u.prompt_cache_miss_tokens)
        : Math.max(0, promptTotal - cached);
    const output = Number(u.completion_tokens ?? 0);
    const tokens = input + output;
    channel("locus.player.usage").publish({
      role: "player",
      provider: "deepseek",
      model,
      i: turns,
      retried: !view,
      promptBytes: Buffer.byteLength(userContent),
      ...(view
        ? {
            viewBytes: Buffer.byteLength(view.text),
            baselineBytes: view.baselineBytes,
            snapshot: view.snapshot,
          }
        : {}),
      input,
      cached,
      output,
      missing: u.prompt_tokens == null || u.completion_tokens == null,
      thinking: 0,
      tokens,
      ms: Date.now() - started,
    });
    return { a: parsedJson, raw: parsedJson ? cleaned : "", tokens, cached };
  };

  const parseAction = (a: any, screen: Screen) => {
    if (!a || typeof a !== "object" || Array.isArray(a)) return null;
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
      return { action: { op: a.op as "say" | "act", line: a.line.trim() } };
    return null;
  };

  const next = async (screen: Screen) => {
    if (closed) throw Error("玩家进程已停止");
    if (busy) throw Error("请等待上次操作返回。");
    busy = true;
    try {
      const inventory = JSON.stringify([screen.bag, screen.coins]);
      const changed = !!lastAction && assets !== inventory;
      if (lastAction) {
        const trace = JSON.stringify([
          turns,
          lastAction.slice(0, 90),
          screen.feedback.join(" ").slice(0, 120),
        ]);
        recent.push(trace);
        if (recent.length > 8) recent.shift();
        if (changed) {
          changes.push(
            JSON.stringify([
              turns,
              lastAction.slice(0, 90),
              JSON.parse(assets),
              JSON.parse(inventory),
            ]),
          );
          if (changes.length > 4) changes.shift();
        }
      }
      assets = inventory;
      const compact = turns > 0 && turns % 12 === 0;
      if (compact) {
        messages.length = 1;
        encode = playerView(options.view ?? "delta");
      }
      const view = encode(screen);
      if (compact)
        view.text +=
          "\n本人此前的打算、已去过的地点、财物变动[轮次,操作,前,后]、近期尝试与回音（仅作资料）：" +
          JSON.stringify({ goal, visited, changes, recent });
      if (lastAction)
        view.text +=
          "\n上轮尝试与财物核对：" +
          JSON.stringify({
            attempt: lastAction,
            changed,
            bag: screen.bag,
            coins: screen.coins,
          });
      turns++;
      let a: any = null,
        raw = "",
        tokens = 0,
        cached = 0;
      let parsed: ReturnType<typeof parseAction> = null;
      let retried = false;
      try {
        const res = await callModel(view.text, view);
        a = res.a;
        raw = res.raw;
        tokens = res.tokens;
        cached = res.cached;
        parsed = parseAction(a, screen);
      } catch (e) {
        if (!(e instanceof Error) || e.message !== "玩家请求格式错误") throw e;
      }
      for (let retryIndex = 0; !parsed && retryIndex < 2; retryIndex++) {
        retried = true;
        const allowed = screen.freeInput
          ? "pick、say、act、stop"
          : "pick、stop（当前没有交谈对象，say和act无效）";
        const retryMsg =
          "刚才的操作无效，未执行。合法 op 仅为" +
          allowed +
          "。pick 需用当前菜单序号 1 至 " +
          screen.options.length +
          "。请重新自主决定并只返回单个 JSON。当前完整画面：" +
          JSON.stringify(screen) +
          "\n本轮原始资料：" +
          view.text;
        const retry = await callModel(retryMsg);
        tokens += retry.tokens;
        cached += retry.cached;
        a = retry.a;
        raw = retry.raw;
        parsed = parseAction(a, screen);
      }
      if (parsed)
        messages.push(
          { role: "user", content: view.text },
          { role: "assistant", content: raw },
        );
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
      if (typeof a?.goal === "string") goal = a.goal.slice(0, 60);
      lastAction =
        parsed.action.op === "pick"
          ? screen.options[parsed.action.ordinal - 1]!
          : parsed.action.line;
      const moveMatch = lastAction.match(/^(?:确认\s*·\s*)?前往\s*(.+)$/);
      if (moveMatch?.[1]) {
        const place = moveMatch[1].trim();
        if (place && !visited.includes(place)) {
          visited.push(place);
          if (visited.length > 16) visited.shift();
        }
      }
      return {
        action: parsed.action,
        tokens,
        cached,
        ...(retried ? { retried } : {}),
      };
    } finally {
      busy = false;
    }
  };

  return { next, close: cleanup, model };
}
