// Lightweight deterministic constraint extraction and diff for async desk requests.
// Zero external dependencies; used to surface new temporal/quantity/negation
// requirements so near-duplicate checks never silently drop incremental constraints.

const CHINESE_NUMS: Record<string, string> = {
  一: "1",
  二: "2",
  两: "2",
  三: "3",
  四: "4",
  五: "5",
  六: "6",
  七: "7",
  八: "8",
  九: "9",
  十: "10",
};

const normNum = (raw: string) => CHINESE_NUMS[raw] ?? raw;

const DEADLINE_PATTERNS = [
  /(?:在)?(\d+|[一二三四五六七八九十两]+)\s*(天|日|小时|时辰|刻|周|月)(?:内|之内|以内|前)?/gu,
  /(今天|今日|今晚|明早|明日|明天|后天|子时|午时|戌时|天亮前|入夜前)/gu,
];

const QUANTITY_PATTERNS = [
  /(?:至少|最多|不超过|不少于|刚好|正好|共|每|约)?\s*(\d+|[一二三四五六七八九十两]+)\s*(两|金|银|铜|文|贯|份|间|箱|坛|包|件|匹|本|卷|张|枚|块|根|把|捆|斤|里|步)/gu,
];

const NEGATION_PATTERN =
  /(?:不要|先别|暂不|别急着|别|勿|禁止|排除|不含|取消|免去|无需|不得|不用)\s*([^\s，。！？；、,.!?]{1,10})/gu;

export type ConstraintSet = {
  deadlines: string[];
  quantities: string[];
  negations: string[];
};

export type ConstraintDelta = {
  added: string[];
  conflicts: string[];
};

function clean(text: string) {
  return text.replace(/[\s，。！？；：、,.!?;:"'“”‘’()（）[\]【】]+/g, "");
}

export function extractConstraints(text: string): ConstraintSet {
  const deadlines = new Set<string>();
  for (const pat of DEADLINE_PATTERNS) {
    for (const m of text.matchAll(pat)) {
      const value = m
        .slice(1)
        .filter((g): g is string => Boolean(g))
        .map(normNum)
        .join("");
      if (value) deadlines.add(value);
    }
  }
  const quantities = new Set<string>();
  for (const pat of QUANTITY_PATTERNS) {
    for (const m of text.matchAll(pat)) {
      const value = m
        .slice(1)
        .filter((g): g is string => Boolean(g))
        .map(normNum)
        .join("");
      if (value) quantities.add(value);
    }
  }
  const negations = new Set<string>();
  for (const m of text.matchAll(NEGATION_PATTERN)) {
    const target = clean(m[1] ?? "");
    if (target.length >= 2) negations.add(target);
  }
  return {
    deadlines: [...deadlines].sort(),
    quantities: [...quantities].sort(),
    negations: [...negations].sort(),
  };
}

function unitKey(value: string) {
  return value.replace(/^\d+/, "#");
}

function toItems(c: ConstraintSet) {
  return new Set([
    ...c.deadlines.map((x) => "时限:" + x),
    ...c.quantities.map((x) => "数量:" + x),
    ...c.negations.map((x) => "排除:" + x),
  ]);
}

export function diffConstraints(
  incoming: string,
  references: string[],
): ConstraintDelta {
  if (!references.length) return { added: [], conflicts: [] };
  const refText = references.join("\n");
  const next = extractConstraints(incoming);
  const prev = extractConstraints(refText);
  const prevItems = toItems(prev);
  const added = [...toItems(next)].filter((item) => !prevItems.has(item));

  const conflicts = new Set<string>();
  const prevByUnit = new Map<string, Set<string>>();
  for (const v of [...prev.deadlines, ...prev.quantities]) {
    const key = unitKey(v);
    const set = prevByUnit.get(key) ?? new Set<string>();
    set.add(v);
    prevByUnit.set(key, set);
  }
  for (const v of [...next.deadlines, ...next.quantities]) {
    const key = unitKey(v);
    const existing = prevByUnit.get(key);
    if (existing && !existing.has(v))
      conflicts.add(`变更:${[...existing][0]}->${v}`);
  }

  const refNorm = clean(refText);
  const nextNorm = clean(incoming);
  const prevNeg = new Set(prev.negations);
  const nextNeg = new Set(next.negations);
  for (const neg of nextNeg) {
    if (!prevNeg.has(neg) && refNorm.includes(neg.slice(0, 2)))
      conflicts.add(`否定反转:${neg}`);
  }
  for (const neg of prevNeg) {
    if (!nextNeg.has(neg) && nextNorm.includes(neg.slice(0, 2)))
      conflicts.add(`取消否定:${neg}`);
  }

  return { added: added.sort(), conflicts: [...conflicts].sort() };
}

const BOILERPLATE =
  /待核实需求：|请问|怎么走|怎么去|怎么到|怎么办|怎么算|怎么样|怎么|如何|哪里|哪儿|什么|一下|可以|能否|能不能|帮我|我想|我要|请你|这里|那里|那边|这个|那个|你们|我们|咱们|就是|还是|或者|但是|不过|然后|接着|于是|已经|现在|眼下/gu;

const STOP_CHARS = new Set(
  Array.from("的了着过吗呢吧啊呀嘛我你他她它您把给让在去来到就也都很再先"),
);

export function stripFrontierNote(note: string): string[] {
  return note
    .split("\n")
    .map((line) => line.replace(/^待核实需求：/, "").split("。前台判断：")[0]!.trim())
    .filter(Boolean);
}

function contentBigrams(text: string): Set<string> {
  const grams = new Set<string>();
  const segments = text
    .replace(BOILERPLATE, " ")
    .split(/[\s，。！？；：、,.!?;:"'“”‘’()（）[\]【】]+/);
  for (const seg of segments) {
    const chars = Array.from(seg).filter((ch) => !STOP_CHARS.has(ch));
    for (let i = 0; i < chars.length - 1; i++) {
      grams.add(chars[i]! + chars[i + 1]!);
    }
  }
  return grams;
}

// Conservative paraphrase overlap: requires enough shared content bigrams so
// different destinations/topics sharing only a question stem never collide.
export function isNearDuplicateDemand(
  incoming: string,
  references: string[],
): boolean {
  const inc = contentBigrams(incoming);
  if (inc.size < 4) return false;
  for (const ref of references) {
    const r = contentBigrams(ref);
    if (r.size < 4) continue;
    let shared = 0;
    for (const g of inc) if (r.has(g)) shared++;
    if (shared < 4) continue;
    const dice = (2 * shared) / (inc.size + r.size);
    const containment = shared / Math.min(inc.size, r.size);
    if (dice >= 0.45 || containment >= 0.55) return true;
  }
  return false;
}
