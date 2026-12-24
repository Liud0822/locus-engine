import { createServer } from "node:http";
import { randomUUID } from "node:crypto";
import { valid, type Contracts as C } from "../contracts/index.ts";
import type { Ledger } from "../storage/ledger.ts";

export function localServer(ledger: Ledger, actor: string, token: string) {
  if (!token) throw Error("missing token");
  return createServer(async (req, res) => {
    res.setHeader("Content-Type", "application/json");
    res.setHeader("Cache-Control", "no-store");
    if (
      req.method !== "POST" ||
      req.url !== "/action" ||
      req.headers.authorization !== "Bearer " + token ||
      req.headers.origin ||
      req.headers["content-type"] !== "application/json"
    ) {
      res.writeHead(403).end("{}");
      return;
    }
    try {
      let body = "";
      req.setEncoding("utf8");
      for await (const chunk of req) {
        body += chunk;
        if (body.length > 8192) throw Error();
      }
      const request: unknown = JSON.parse(body);
      if (!valid("Request", request)) throw Error();
      const { perception } = ledger.commit(actor, request).result;
      const view = { perception };
      if (!valid("View", view)) throw Error();
      res.end(JSON.stringify(view));
    } catch {
      res.writeHead(400).end("{}");
    }
  });
}

export async function send(url: string, token: string, request: C["Request"]) {
  const response = await fetch(url, {
    method: "POST",
    redirect: "error",
    headers: {
      authorization: "Bearer " + token,
      "content-type": "application/json",
    },
    body: JSON.stringify(request),
  });
  const view: unknown = await response.json();
  if (!response.ok || !valid("View", view)) throw Error("无法处理这次行动。");
  return view.perception.map((p) => p.text).join("\n");
}

export function command(line: string, revision: number): C["Request"] {
  const base = {
    version: "1.1",
    mode: "STRUCTURED",
    requestId: randomUUID(),
    expectedRevision: revision,
  } as const;
  const talk = /^交谈 (\S+)(?: (附近|工作))?$/.exec(line);
  if (talk)
    return {
      ...base,
      action: "TALK",
      parameters: {
        target: talk[1]!,
        topic: talk[2] === "工作" ? "WORK" : "LOCAL_AREA",
      },
    };
  const work = /^打工 ([0-9]+)$/.exec(line);
  if (work)
    return {
      ...base,
      version: "1.3",
      action: "WORK",
      parameters: { months: Number(work[1]) },
    };
  const buy = /^购买 (\S+) (\d+) (\d+)$/.exec(line);
  if (buy)
    return {
      ...base,
      version: "1.2",
      action: "BUY",
      parameters: {
        label: buy[1]!,
        quantity: Number(buy[2]),
        budget: Number(buy[3]),
      },
    };
  const pick = /^取回 (\S+) (\d+)$/.exec(line);
  if (pick)
    return {
      ...base,
      version: "1.2",
      action: "PICKUP",
      parameters: { label: pick[1]!, quantity: Number(pick[2]) },
    };
  const deliver = /^交付 (\S+) (\d+)$/.exec(line);
  if (deliver)
    return {
      ...base,
      version: "1.2",
      action: "DELIVER",
      parameters: { label: deliver[1]!, quantity: Number(deliver[2]) },
    };
  const inspect = /^查看 (\S+)$/.exec(line);
  if (inspect)
    return {
      ...base,
      action: "OBSERVE",
      parameters: { focus: inspect[1]! },
    };
  if (line === "观察") return { ...base, action: "OBSERVE", parameters: {} };
  if (line.startsWith("前往 "))
    return {
      ...base,
      action: "MOVE",
      parameters: { destination: line.slice(3) },
    };
  if (/^等待 [0-9]+$/.test(line))
    return {
      ...base,
      action: "WAIT",
      parameters: { seconds: Number(line.slice(3)) },
    };
  return {
    version: base.version,
    requestId: base.requestId,
    expectedRevision: revision,
    mode: "FREE",
    text: line,
  };
}
