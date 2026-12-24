import type { DatabaseSync } from "node:sqlite";
import type { ExpansionData } from "./branches.ts";

export const reviewShape = {
  type: "object",
  additionalProperties: false,
  required: ["kind", "topic", "reason", "quote", "uses"],
  properties: {
    kind: { type: "string", enum: ["留局", "线索", "核查", "选题"] },
    topic: { type: "string", maxLength: 40 },
    reason: { type: "string", maxLength: 120 },
    quote: { type: "string", maxLength: 60 },
    uses: {
      type: "array",
      maxItems: 2,
      items: { type: "string", maxLength: 40 },
    },
  },
};
export const reviewInstruction = `每组另填 review，仅供作者筛选，不写入故事。先对照 studio 的审定正文、指导与审阅意见，未选读不等于世界没有。已覆盖、物件外观、个人经历、短期报价、未证传闻和没有新证据的暂缓题均选留局。与依据冲突或推断越过证据精度选核查。尚未覆盖的长期背景能改变两类不同未来行动才选选题，uses写两种用途；选题和线索的主题应去掉普通人姓名和可识别轶事，仅不可替代的历史人物例外。单个亲历不得推成制度，原话仅供溯源。单一弱信号选线索。topic为稳定简短主题，同题沿用相同名称，reason写依据或待决定的问题。除留局外 quote 必须逐字复制本组某条 answer 或 feature.detail 中连续6到60字，不能引用玩家猜测。留局仍写简短原因，其他字段可用空串及空数组。不为提交选题编造新事实。\n`;

type Reading = {
  book: string;
  guidance?: { id: number } | undefined;
  pages: { id: number; kind: string; body: string }[];
};
export type Screening = {
  kind: string;
  topic: string;
  reason: string;
  quote: string;
  uses: string[];
  frontier: string;
  source: string;
  book: string;
  guide: number | null;
  pages: number[];
};
const norm = (s: string) =>
  s
    .normalize("NFKC")
    .replace(/[\p{P}\s]/gu, "")
    .toLowerCase();
export function screenReview(
  group: ExpansionData,
  value: unknown,
  reading: Reading,
): Screening {
  const meta = {
    frontier: group.frontier,
    book: reading.book,
    guide: reading.guidance?.id ?? null,
    pages: reading.pages.map((p) => p.id),
  };
  const skip = (reason: string, kind = "无效") => ({
    ...meta,
    kind,
    reason,
    topic: "",
    quote: "",
    source: "",
    uses: [],
  });
  const r = value as Partial<Screening> | null;
  const valid = (x: unknown, n: number): x is string =>
    typeof x === "string" && x.trim().length > 0 && Array.from(x).length <= n;
  if (!r || !valid(r.reason, 120)) return skip("缺少筛选依据");
  if (r.kind === "留局") return skip(r.reason, "留局");
  if (
    !r.kind ||
    !["核查", "线索", "选题"].includes(r.kind) ||
    !valid(r.topic, 40) ||
    !norm(r.topic) ||
    !valid(r.quote, 60) ||
    norm(r.quote).length < 6
  )
    return skip("无有效主题或引文");
  const quote = r.quote;
  const sources = new Set([
    ...group.steps
      .filter((s) => s.answer.includes(quote))
      .map((s) => "人物/" + s.speaker),
    ...(group.world.features ?? [])
      .filter((f) => f.detail.includes(quote))
      .map((f) => "现场/" + f.at + "/" + f.name),
  ]);
  if (sources.size !== 1) return skip("原文缺失或来源不唯一");
  if (
    r.kind !== "核查" &&
    reading.pages.some(
      (p) => p.kind === "accept" && norm(p.body).includes(norm(quote)),
    )
  )
    return skip("原文已见于所读审定稿", "留局");
  const uses = Array.isArray(r.uses)
    ? r.uses.filter((x) => valid(x, 40) && norm(x)).slice(0, 2)
    : [];
  const kind =
    r.kind === "选题" && new Set(uses.map(norm)).size < 2 ? "线索" : r.kind;
  return {
    ...meta,
    kind,
    topic: r.topic,
    reason: r.reason,
    quote,
    source: [...sources][0]!,
    uses,
  };
}

// Project only committed batches, never drafts or corrected-away responses.
export function reviewQueue(db: DatabaseSync) {
  const rows = db
    .prepare(
      `select l.batch,l.detail from build_log l join tianli_batch b on b.id=l.batch
 where l.stage='书房筛选' and b.status='applied' order by l.seq`,
    )
    .all();
  const topics = new Map<
    string,
    { topic: string; kind: string; items: (Screening & { batch: string })[] }
  >();
  const excluded: {
    batch: string;
    reason: string;
    kind: string;
    frontier: string;
  }[] = [];
  let local = 0,
    invalid = 0;
  for (const row of rows) {
    let r: Screening;
    try {
      r = JSON.parse(String(row.detail));
    } catch {
      invalid++;
      continue;
    }
    if (r.kind === "留局" || r.kind === "无效")
      excluded.push({
        batch: String(row.batch),
        kind: r.kind,
        reason: r.reason,
        frontier: r.frontier,
      });
    if (r.kind === "留局") {
      local++;
      continue;
    }
    if (r.kind === "无效") {
      invalid++;
      continue;
    }
    const key = JSON.stringify([r.book, norm(r.topic)]);
    const item = topics.get(key) ?? {
      topic: r.topic,
      kind: "线索",
      items: [] as (Screening & { batch: string })[],
    };
    if (
      item.items.some((x) => x.batch === row.batch && x.frontier === r.frontier)
    )
      continue;
    item.items.push({ ...r, batch: String(row.batch) });
    if (r.kind === "核查") item.kind = "核查";
    else if (item.kind !== "核查" && r.kind === "选题") item.kind = "选题";
    if (
      item.kind === "线索" &&
      item.items.some(
        (x) =>
          x.source !== r.source &&
          norm(x.quote) !== norm(r.quote) &&
          x.batch !== row.batch,
      )
    )
      item.kind = "复核来源";
    topics.set(key, item);
  }
  const all = [...topics.values()];
  return {
    screened: rows.length,
    excluded,
    local,
    invalid,
    watch: all.filter((t) => t.kind === "线索"),
    pending: all.filter((t) => t.kind !== "线索"),
  };
}
