import type { player } from "./player.ts";

type Screen = ReturnType<ReturnType<typeof player>["observe"]>;
const guide =
  "画面标为全时替换全部资料，标为变时沿用上一画面未列的资料，空数组表示清空。每轮只按本轮 options 顺序从1编号，feedback 只属于本轮。";

// Keep state local to one player. No game IDs, historical decisions or host
// data are needed to reconstruct the ordinary player's view.
export function playerView(mode: "full" | "delta") {
  let previous: Screen | undefined;
  let distance = 0;
  return (s: Screen) => {
    const full = JSON.stringify(s);
    const baselineBytes = Buffer.byteLength(full);
    if (mode === "full") return { text: full, baselineBytes, snapshot: true };
    const snapshot =
      !previous ||
      distance >= 11 ||
      s.scene !== previous.scene ||
      s.name !== previous.name;
    const changes: Partial<Screen> = {};
    for (const key of ["bag", "coins", "notebook", "exploration"] as const) {
      if (JSON.stringify(s[key]) !== JSON.stringify(previous?.[key]))
        Object.assign(changes, { [key]: s[key] ?? [] });
    }
    const text =
      (!previous ? guide + "\n" : "") +
      (snapshot
        ? "全" + full
        : "变" +
          JSON.stringify({
            ...changes,
            feedback: s.feedback,
            options: s.options,
            freeInput: s.freeInput,
          }));
    previous = structuredClone(s);
    distance = snapshot ? 0 : distance + 1;
    return { text, baselineBytes, snapshot };
  };
}
