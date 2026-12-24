import type { State } from "../core/rules.ts";
import { index } from "../core/rules.ts";
import { available, nextFact, present, presentAll } from "../core/story.ts";

export type Panel = "scene" | "talk" | "trade" | "wait";
export type Cursor = {
  panel: Panel;
  page: number;
  generation: string;
  speaker?: string | null;
};
export type Choice = {
  factId?: string;
  trail?: string;
  branch?: { n: number; question: string; answer: string; seen: boolean };
  label: string;
  panel: Panel;
  speaker?: string;
  line?: string;
  page?: number;
};

export function choices(
  state: State,
  actor: string,
  cursor: Cursor,
  extra: Choice[] = [],
  fullMenu = false,
  offer?: Choice,
) {
  const visible = present(state, actor, cursor.speaker ?? undefined);
  const name = visible?.name ?? visible?.speaker.alias;
  const items: Choice[] = [];
  function add(label: string, panel: Panel, line?: string) {
    items.push(line ? { label, panel, line } : { label, panel });
  }
  switch (cursor.panel) {
    case "scene": {
      const { ref } = index(state),
        person = ref(actor, "Actor");
      const transit = state.transit?.find((t) => t.actor === actor);
      for (const npc of presentAll(state, actor))
        items.push({
          label: "与" + (npc.name ?? npc.speaker.alias) + "交谈",
          panel: "talk",
          speaker: npc.speaker.speaker,
        });
      add("观察周围", "scene", "观察");
      const origin = state.cues?.places.find(
        (p) => p.location === person.location,
      );
      const trail = origin?.trail;
      const exitIndex = items.length;
      if (
        !transit &&
        trail &&
        process.env.LOCUS_EXPERIMENTAL_TRAILS === "1" &&
        process.env.LOCUS_CONSTRUCT === "1" &&
        process.env.LOCUS_GATE === "1"
      )
        items.push({
          label: trail,
          panel: "scene",
          trail: person.location,
          line: "观察",
        });
      if (!transit)
        for (const f of state.cues?.features ?? [])
          if (f.at === person.location)
            add("查看" + f.name, "scene", "查看 " + f.name);
      for (const label of state.story?.labels ?? []) {
        if (
          label.detail &&
          state.entities.some(
            (e) =>
              e.kind === "Item" &&
              e.type === label.type &&
              e.holder === actor &&
              e.quantity > 0,
          )
        )
          add("查看" + label.label, "scene", "查看 " + label.label);
      }
      for (const route of state.entities) {
        if (
          route.kind !== "Route" ||
          route.from !== person.location ||
          route.discovery !== "visible" ||
          route.cost ||
          route.condition !== "clear" ||
          !route.seconds ||
          (transit && transit.route !== route.id)
        )
          continue;
        const destination = ref(route.to, "Location").name;
        add(
          (transit ? "继续前往" : "前往") + destination,
          "scene",
          "前往 " + destination,
        );
        if (!transit && route.to === origin?.openedExit)
          items.splice(exitIndex, 0, items.pop()!);
      }
      add("原地等待", "wait");
      break;
    }
    case "talk": {
      if (!visible || !name) throw Error("stale");
      const { story, speaker, stocked } = visible;
      if (story.matters) {
        for (const f of available(visible))
          if (f.question)
            items.push({
              panel: "talk",
              label: f.question,
              factId: f.id,
              line:
                "交谈 " + name + " " + (f.topic === "WORK" ? "工作" : "附近"),
            });
      } else {
        const specific = speaker.facts.some((f) => f.question);
        const local = nextFact(visible, "LOCAL_AREA"),
          work = nextFact(visible, "WORK");
        if (!specific || local)
          add(
            local?.question ??
              (visible.name ? "打听附近的事" : "请问怎么称呼？"),
            "talk",
            "交谈 " + name + " 附近",
          );
        if (!specific || work)
          add(work?.question ?? "打听短工", "talk", "交谈 " + name + " 工作");
      }
      if (
        stocked &&
        speaker.facts.some((f) => f.requiresStock && story.said.includes(f.id))
      )
        add("商量购买", "trade");
      for (const o of state.economy?.offers ?? []) {
        if (o.holder !== actor || o.recipient !== speaker.speaker) continue;
        const item = state.entities.find(
          (e) =>
            e.kind === "Item" &&
            e.id === o.item &&
            e.holder === actor &&
            e.quantity > 0,
        );
        if (item?.kind !== "Item") continue;
        add(
          "交付" + o.label + " × " + item.quantity,
          "talk",
          "交付 " + o.label + " " + item.quantity,
        );
      }
      items.push(...extra.filter((o) => !o.branch?.seen));
      add("结束交谈", "scene");
      items.push(...extra.filter((o) => o.branch?.seen));
      break;
    }
    case "trade": {
      if (!visible) throw Error("stale");
      for (const o of state.economy?.offers ?? []) {
        if (
          o.recipient !== actor ||
          o.holder !== visible.speaker.speaker ||
          o.item !== visible.speaker.stock ||
          !visible.stocked ||
          !o.price
        )
          continue;
        const item = state.entities.find((e) => e.id === o.item);
        if (item?.kind !== "Item") continue;
        for (let n = 1; n <= Math.min(3, item.quantity); n++) {
          const price = n * o.price;
          if (Number.isSafeInteger(price))
            add(
              "买" + o.label + " × " + n + "，共 " + price + " 文",
              "talk",
              "购买 " + o.label + " " + n + " " + price,
            );
        }
      }
      add("返回交谈", "talk");
      break;
    }
    case "wait":
      for (const seconds of [5, 30, 60])
        add("等 " + seconds + " 秒", "scene", "等待 " + seconds);
      add("返回", "scene");
  }
  if (offer && cursor.panel === "talk") {
    const duplicate = items.findIndex((c) => c.line === offer.line);
    if (duplicate >= 0) items.splice(duplicate, 1);
    items.unshift(
      { ...offer, label: "确认 · " + offer.label },
      { label: "暂时不用", panel: "talk" },
    );
  }
  if (fullMenu) return items;
  const start = cursor.page * 4;
  const result = items.slice(start, start + 4);
  if (start)
    result.push({
      label: "上一页",
      panel: cursor.panel,
      page: cursor.page - 1,
    });
  if (items.length > start + 4)
    result.push({
      label: "下一页",
      panel: cursor.panel,
      page: cursor.page + 1,
    });
  return result;
}
