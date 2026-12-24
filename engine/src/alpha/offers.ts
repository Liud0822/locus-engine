import { choices, type Choice } from "./choices.ts";
import { present } from "../core/story.ts";
import { index, type State } from "../core/rules.ts";

// Candidates are derived from engine operations. The NPC may decline all of them.
export function suggestions(
  s: State,
  actor: string,
  target?: string | null,
  speech?: string,
) {
  const v = present(s, actor, target ?? undefined);
  if (!v?.story.matters) return [];
  const here = index(s).ref(actor, "Actor").location;
  const all = (panel: "scene" | "talk" | "trade") =>
    choices(
      s,
      actor,
      { panel, page: 0, generation: "", speaker: v.speaker.speaker },
      [],
      true,
    );
  const knowledge = v.speaker.facts.filter(
    (f) =>
      (!f.requiresStock || v.stocked) &&
      (!f.delivered || v.story.completedDeliveries?.includes(f.delivered)),
  );
  const items: Choice[] = [];
  for (const c of all("scene")) {
    if (
      c.line?.startsWith("前往 ") &&
      knowledge.some((f) => f.line.includes(c.line!.slice(3)))
    )
      items.push(c);
    if (
      c.line?.startsWith("查看 ") &&
      s.cues?.features?.some(
        (f) => f.at === here && c.line === "查看 " + f.name,
      )
    )
      items.push(c);
  }
  if (knowledge.some((f) => f.requiresStock))
    items.push(...all("trade").filter((c) => c.line?.startsWith("购买 ")));
  items.push(...all("talk").filter((c) => c.line?.startsWith("交付 ")));
  const unique = items.filter(
    (c) => items.filter((other) => other.label === c.label).length === 1,
  );
  if (speech === undefined) return unique;
  return matchingOffers(unique, speech);
}

// Narrow the ballot only. A matching operation still needs NPC and player consent.
export function matchingOffers(items: Choice[], speech: string) {
  const text = speech.replace(/\s/g, "");
  // Non-offer topics, hypotheticals, and explicit disjunctions stay frozen.
  if (
    /如果|假如|同行|跟着|带我一起|找活|短工|借宿|住宿|房钱|住一晚|还是|或者|要不/.test(
      text,
    )
  )
    return [];
  const intents = [
    [
      /问路|哪里能去|往哪|去哪|到哪|在哪里|在哪|怎么走|如何走|怎样走|指路|指一指|带路|前往|去往|想去|要去|想前往|怎么去|怎么到/,
      "前往",
    ],
    [/买|购|递钱|付钱|多少钱|多少文|怎么卖|什么价/, "购买"],
    [/交付|交给|送来|带来了|交货|交差/, "交付"],
    [/查看|看看|检查|瞧瞧|看一看/, "查看"],
  ] as const;
  const negation =
    /不想|不要|不去|不买|不必|不用|先别|暂不|别急着|别|免了|算了不/;
  const clauses = text
    .split(/[，,；;。！？!?]+|(?:但是|不过|却)/)
    .filter(Boolean);
  const positiveClauses: string[] = [];
  const negatedClauses: string[] = [];
  const blockedKinds = new Set<string>();
  for (const clause of clauses) {
    if (negation.test(clause)) {
      negatedClauses.push(clause);
      for (const [pattern, k] of intents) {
        if (pattern.test(clause)) blockedKinds.add(k);
      }
    } else {
      positiveClauses.push(clause);
    }
  }
  if (!positiveClauses.length) return [];
  const positiveText = positiveClauses.join("，");
  const negatedText = negatedClauses.join("，");
  const kinds = intents.filter(([pattern]) => pattern.test(positiveText));
  if (kinds.length !== 1) return [];
  const kind = kinds[0]![1];
  const candidates = items.filter((c) => c.line?.startsWith(kind + " "));
  const quantity = positiveText.match(
    /([零一二两三四五六七八九十\d]+)(?:包|份|个|张|件|根|把|捆|块)/,
  )?.[1];
  const count = quantity
    ? (({ 一: 1, 二: 2, 两: 2, 三: 3 } as Record<string, number>)[quantity] ??
      Number(quantity))
    : 1;
  const matches = candidates.filter((c) => {
    const [, name, n] = c.line!.split(" ");
    if (!name) return false;
    if (n && (quantity || kind === "购买") && Number(n) !== count) return false;
    const namedExplicitly =
      positiveText.includes(name) ||
      (kind === "购买" &&
        name.length > 2 &&
        positiveText.includes(name.slice(-2)));
    const negatedTarget =
      negatedText.includes(name) ||
      (kind === "购买" &&
        name.length > 2 &&
        negatedText.includes(name.slice(-2)));
    if (negatedTarget) return false;
    if (namedExplicitly) return true;
    if (blockedKinds.has(kind)) return false;
    if (kind === "前往")
      return /^(?:请问|附近|这里|我|还|能|，)*(?:往哪走|哪里能去|去哪儿好)[？?。]?$/.test(
        positiveText,
      );
    if (kind === "购买")
      return /^(?:递钱|付钱)?买(?:一|两|二|三|[123])(?:包|份|个|张|件|根|把|捆|块)[。！!]?$/.test(
        positiveText,
      );
    return (
      kind === "交付" &&
      /^(?:我)?(?:把)?(?:东西|货)带来了[。！!]?$/.test(positiveText)
    );
  });
  return new Set(matches.map((c) => c.line!.split(" ")[1])).size > 1 &&
    kind !== "前往"
    ? []
    : matches;
}
export function invitation(c: Choice) {
  if (c.line?.startsWith("前往 "))
    return "从这里就能到" + c.line.slice(3) + "。你现在要过去吗？";
  if (c.line?.startsWith("查看 "))
    return "就在这儿。要看看" + c.line.slice(3) + "吗？";
  return c.label + "，你确定吗？";
}
