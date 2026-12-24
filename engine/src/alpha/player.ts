import { randomUUID } from "node:crypto";
import type { WireRequest } from "./service.ts";

// Host-side projection. The model receives only the return value and chooses
// a visible ordinal. The transport, original ordinals and run stay private.
type Frame = {
  desk?: string;
  lateDesk?: { seq: number; text: string };
  refresh?: boolean;
  run: string;
  revision: number;
  menu: {
    generation: string;
    conversation: boolean;
    options: string[];
    reviews?: (string | null)[];
  };
  view: {
    name: string;
    scene: string;
    bag: unknown[];
    coins: number;
    exploration?: { update: number; text: string }[];
    notebook?: string[];
    history: { lines: string[] }[];
  };
};
export function player(
  send: (input: WireRequest) => Promise<Frame>,
  initial: Frame,
) {
  let current = initial;
  const options = () =>
    current.menu.options
      .map((label, i) => ({ label, ordinal: i + 1 }))
      .filter((x) => !current.menu.reviews?.[x.ordinal - 1]);
  let lastDesk = initial.lateDesk?.seq;
  let lastUpdate = initial.view.exploration?.[0]?.update ?? 0;
  let changing = false;
  function screen(feedback: string[] = []) {
    if (current.desk) feedback = [...feedback, current.desk];
    if (current.lateDesk && current.lateDesk.seq !== lastDesk) {
      feedback = [...feedback, "刚才的事有了回音。" + current.lateDesk.text];
      lastDesk = current.lateDesk.seq;
    }
    if (current.refresh && !changing)
      feedback = [...feedback, "你感到周遭似乎正在发生变化。"];
    const notes = current.view.exploration ?? [];
    const updates = notes.filter((n) => n.update > lastUpdate);
    if (updates.length) {
      feedback = [...feedback, ...updates.map((n) => "手记更新：" + n.text)];
      lastUpdate = updates[0]!.update;
    } else if (changing && current.refresh === false)
      feedback = [...feedback, "异样感消失了，似乎有些地方变得不一样了。"];
    changing = !!current.refresh;
    const { name, scene, bag, coins } = current.view;
    return {
      name,
      scene,
      bag,
      coins,
      ...(notes.length
        ? {
            exploration: [
              ...notes.filter((n) => !n.update).slice(0, 2),
              ...notes.filter((n) => n.update).slice(0, 5),
            ].map((n) => n.text),
          }
        : {}),
      ...(current.view.notebook?.length
        ? { notebook: current.view.notebook.slice(0, 5) }
        : {}),
      feedback,
      options: options().map((x) => x.label),
      freeInput: current.menu.conversation,
    };
  }
  let busy = false;
  async function submit(
    action:
      { op: "pick"; ordinal: number } | { op: "act" | "say"; line: string },
  ) {
    if (busy) throw Error("请等待上次操作返回。");
    const { run, revision, menu } = current;
    const base = {
      run,
      revision,
      generation: menu.generation,
      requestId: randomUUID(),
    };
    let request: WireRequest;
    if (action.op === "pick") {
      const item = options()[action.ordinal - 1];
      if (!item) throw Error("请从当前选项中选择。");
      request = { ...base, op: "pick", ordinal: item.ordinal };
    } else {
      if (!menu.conversation || !(action.op === "say" || action.op === "act"))
        throw Error("请先选择交谈对象。");
      request = { ...base, op: action.op, line: action.line };
    }
    busy = true;
    try {
      const next = await send(request);
      current = next;
      return screen(
        next.revision > revision ? next.view.history.at(-1)?.lines : [],
      );
    } catch (error) {
      if (
        error instanceof Error &&
        "status" in error &&
        (error.status === 409 || error.status === 422)
      ) {
        current = await send({ op: "read", run });
        return screen([
          error.status === 422
            ? error.message
            : "眼前的情况有变化，请重新选择。",
        ]);
      }
      throw error;
    } finally {
      busy = false;
    }
  }
  return { observe: () => screen(), submit };
}
