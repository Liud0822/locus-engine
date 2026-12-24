import { Type as T, type Static } from "@sinclair/typebox";
import { obj, id, text, tag } from "../contracts/world.ts";
import type { State } from "./rules.ts";

const Stage = tag("before", "after");
const Group = obj({
  context: T.String({ minLength: 1, maxLength: 120 }),
  lines: T.Array(obj({ fact: id, line: text })),
});
const Delivery = T.Optional(obj({ item: id, before: Group, after: Group }));
const Fact = obj({
  delivered: T.Optional(id),
  question: T.Optional(text),
  id,
  topic: tag("LOCAL_AREA", "WORK"),
  line: text,
  after: T.Optional(id),
  introducesName: T.Optional(T.Boolean()),
  stage: T.Optional(Stage),
  requiresStock: T.Optional(T.Boolean()),
});
const Speaker = obj({
  delivery: Delivery,
  persona: T.Optional(T.String({ minLength: 1, maxLength: 200 })),
  speaker: id,
  alias: text,
  intro: text,
  stock: T.Optional(id),
  stockText: T.Optional(text),
  facts: T.Array(Fact),
});
const Frontier = obj({
  id,
  on: tag("DELIVER", "TALK_FACT"),
  target: id,
  note: text,
});
export const Story = obj({
  matters: T.Optional(
    T.Array(
      obj({
        id,
        title: text,
        status: text,
        people: T.Array(id),
        evidence: T.Array(id),
        item: T.Optional(id),
        delivered: T.Optional(text),
      }),
    ),
  ),
  delivery: Delivery,
  persona: T.Optional(T.String({ minLength: 1, maxLength: 200 })),
  speaker: id,
  alias: text,
  intro: text,
  stock: id,
  stockText: text,
  labels: T.Array(obj({ type: id, label: text, detail: T.Optional(text) })),
  facts: T.Array(Fact),
  cast: T.Optional(T.Array(Speaker)),
  frontiers: T.Optional(T.Array(Frontier)),
});
export type SpeakerSpec = Static<typeof Speaker>;
export type StoryState = Static<typeof Story> & {
  listener: string;
  said: string[];
  meetings: number;
  completedDeliveries?: string[];
};
export function speakers(story: Static<typeof Story>): SpeakerSpec[] {
  return [
    {
      ...(story.delivery ? { delivery: story.delivery } : {}),
      ...(story.persona ? { persona: story.persona } : {}),
      speaker: story.speaker,
      alias: story.alias,
      intro: story.intro,
      stock: story.stock,
      stockText: story.stockText,
      facts: story.facts,
    },
    ...(story.cast ?? []),
  ];
}
export function presentAll(state: State, actor: string) {
  const story = state.story;
  if (!story || story.listener !== actor) return [];
  const people = state.entities.filter((e) => e.kind === "Actor");
  const me = people.find((p) => p.id === actor);
  if (!me || state.transit?.some((t) => t.actor === actor)) return [];
  const result = [];
  for (const spec of speakers(story)) {
    const npc = people.find((p) => p.id === spec.speaker);
    if (
      !npc ||
      npc.location !== me.location ||
      state.transit?.some((t) => t.actor === npc.id)
    )
      continue;
    const stocked = !!(
      spec.stock &&
      state.entities.some(
        (e) =>
          e.kind === "Item" &&
          e.id === spec.stock &&
          e.holder === npc.id &&
          e.owner === npc.id,
      )
    );
    // Preserve fact identity across changes: asking a name once stays sufficient.
    const stage =
      spec.delivery && story.completedDeliveries?.includes(spec.delivery.item)
        ? "after"
        : "before";
    const group = spec.delivery?.[stage];
    const known = spec.facts.some(
      (f) => f.introducesName && story.said.includes(f.id),
    );
    result.push({
      story,
      deliveryContext: group?.context,
      speaker: group
        ? {
            ...spec,
            facts: spec.facts
              .filter((f) => !f.stage || f.stage === stage)
              .map((f) => ({
                ...f,
                line: group.lines.find((l) => l.fact === f.id)?.line ?? f.line,
              })),
          }
        : spec,
      stocked,
      name: known ? npc.name : undefined,
    });
  }
  return result;
}
export function present(state: State, actor: string, target?: string) {
  const list = presentAll(state, actor);
  if (!target) return list[0];
  return list.find(
    (v) =>
      v.speaker.speaker === target ||
      v.speaker.alias === target ||
      v.name === target,
  );
}
export function describe(state: State, actor: string, place: string) {
  const visible = presentAll(state, actor);
  if (!visible.length) return place;
  return (
    place +
    visible
      .map(
        (v) =>
          v.speaker.intro +
          (v.stocked && v.speaker.stockText ? v.speaker.stockText : ""),
      )
      .join("")
  );
}
export function inspectItem(state: State, actor: string, focus: string) {
  const story = state.story;
  if (!story || story.listener !== actor) return;
  const here = state.entities.find((e) => e.kind === "Actor" && e.id === actor);
  if (
    here?.kind === "Actor" &&
    !state.transit?.some((t) => t.actor === actor)
  ) {
    if (
      state.cues?.places.some(
        (p) => p.location === here.location && p.trail === focus,
      )
    )
      return "前路尚未探明。稍后可回到这里看看有没有新路。";
    const feature = state.cues?.features?.find(
      (f) => f.at === here.location && f.name === focus,
    );
    if (feature) return feature.detail;
  }
  const label = story.labels.find((l) => l.label === focus);
  if (!label) return;
  const held = state.entities.some(
    (e) =>
      e.kind === "Item" &&
      e.type === label.type &&
      e.holder === actor &&
      e.quantity > 0,
  );
  if (!held) return;
  return (
    label.detail ?? "你仔细看了看" + focus + "，上面没有特别的字样或记号。"
  );
}
export function talk(
  state: State,
  actor: string,
  target: string,
  topic: string,
  factId?: string,
) {
  const visible = present(state, actor, target);
  if (!visible) return;
  const { story, speaker, stocked } = visible;
  story.meetings++;
  const fact = factId
    ? available(visible).find((f) => f.topic === topic && f.id === factId)
    : nextFact(visible, topic);
  if (!fact) return "对方摇摇头，没有再说什么。";
  story.said.push(fact.id);
  return fact.line;
}

export function nextFact(
  v: ReturnType<typeof presentAll>[number],
  topic: string,
) {
  return available(v).find((f) => f.topic === topic);
}
export function available({
  story,
  speaker,
  stocked,
}: ReturnType<typeof presentAll>[number]) {
  return speaker.facts.filter(
    (f) =>
      (!f.delivered || story.completedDeliveries?.includes(f.delivered)) &&
      !story.said.includes(f.id) &&
      (!f.after || story.said.includes(f.after)) &&
      (!f.requiresStock || stocked),
  );
}
