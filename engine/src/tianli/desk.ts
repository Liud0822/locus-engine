export const replies = {
  route: "要往哪儿走，眼下还缺个准信。不妨先问问走过那段路的人。",
  evidence: "单凭眼前这些还没法核实。可以先问问对方亲眼见过什么。",
  coordinate: "这事还得听听当事人的意思。可以先问清谁愿意做哪一部分。",
  action: "这一步还没有把握，先别急着动手。",
  detail: "这点细节眼下看不出什么，先放一放也好。",
};
export type DeskKey = keyof typeof replies;
export type DeskInput = {
  target?: string;
  cause?: "failure" | "gap" | "loop";
  loop?:
    { topic: string; via: string; first: number; second: number } | undefined;
  request?: string;
  line: string;
  scene: string;
  op: "say" | "act";
};
export function desk(
  classify: (x: DeskInput, signal: AbortSignal) => Promise<DeskKey>,
  report: (msg: string) => void,
  timeout = 3000,
) {
  const seen = new Map<string, string>();
  let closed = false,
    current: AbortController | undefined;
  const fallback = "一时还拿不准。可以先问点别的，稍后再回来看看。";
  return {
    close() {
      closed = true;
      current?.abort();
    },
    async respond(x: DeskInput) {
      if (closed) return;
      const key = x.op + x.scene + x.line.replace(/[\s，。！？?!]/g, "");
      if (seen.has(key)) {
        report("重复请求，沿用反馈");
        return seen.get(key);
      }
      if (current || seen.size >= 2) {
        report("本批限额，使用短反馈");
        return fallback;
      }
      const ac = (current = new AbortController()),
        start = Date.now();
      const timer = setTimeout(() => ac.abort(), timeout);
      let msg = fallback;
      try {
        const result = await Promise.race([
          classify(x, ac.signal),
          new Promise<never>((_, reject) =>
            ac.signal.addEventListener("abort", () => reject(Error()), {
              once: true,
            }),
          ),
        ]);
        if (!Object.hasOwn(replies, result)) throw Error();
        msg = replies[result];
        if (!closed) report(result + " · " + (Date.now() - start) + " ms");
      } catch {
        if (!closed) report("超时或不可用，使用短反馈");
      } finally {
        clearTimeout(timer);
        current = undefined;
      }
      if (closed) return;
      seen.set(key, msg);
      return msg;
    },
  };
}
