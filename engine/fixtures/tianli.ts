import { neutral } from "../src/npc/dialogue.ts";
import type { Batch, Decision } from "../src/tianli/batch.ts";

// Local Tianli test double for the fictional 收布院 scene. It is NOT the real
// Tianli and never calls a model. Lines and rules below are test assumptions.
export const delayedLine =
  "大叔又想了想，说：“你方才问的，我一时答不上来，回头再说吧。”";

export function adjudicate(batch: Batch): Decision {
  const triage: Decision["triage"] = [];
  const followups: Decision["followups"] = [];
  for (const item of batch.items) {
    if (item.kind === "act" && item.outcome === "UNSUPPORTED")
      triage.push({
        seq: item.seq,
        status: "pending",
        note: "现有规则无法结算，保留待办。",
      });
    else if (
      item.kind === "say" &&
      item.reply === neutral &&
      !followups.length
    ) {
      followups.push({
        key: "reply-" + item.seq,
        line:
          item.speaker === "zhou"
            ? "掌柜想了想，说：“这事我还得再打听打听。”"
            : delayedLine,
        evidence: [item.seq],
      });
      triage.push({
        seq: item.seq,
        status: "resolved",
        note: "安排一次后续回应。",
      });
    } else
      triage.push({
        seq: item.seq,
        status: "dismissed",
        note: "闲聊或已结算。",
      });
  }
  const m = batch.memory;
  const chitchat = (detail: string) =>
    detail.endsWith("当时的回应：你好啊。") ||
    detail.endsWith("当时的回应：不客气。");
  // Keep the newest non-chitchat firsthand record per topic, within 300 chars.
  const latest = new Map<string, { text: string; seq: number }>();
  for (const row of m.evidence) {
    const detail = String(row.detail);
    if (chitchat(detail)) continue;
    latest.set(String(row.topic), {
      text: Array.from(detail).slice(0, 300).join(""),
      seq: Number(row.seq),
    });
  }
  return {
    batch: batch.batch,
    digest: batch.digest,
    triage,
    ...(m.evidence.length
      ? {
          memory: {
            scope: m.scope,
            base: m.base,
            through: m.through,
            summary: latest.size ? m.summary || "见过面，说过话。" : m.summary,
            entries: [...latest].map(([topic, e]) => ({
              category: "shared" as const,
              topic: Array.from(topic).slice(0, 40).join(""),
              text: e.text,
              evidence: [e.seq],
            })),
          },
        }
      : {}),
    followups,
    proposals: [],
  };
}
