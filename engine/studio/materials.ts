import type { DatabaseSync } from "node:sqlite";
export function materials(
  db: DatabaseSync,
  run: string,
  book: string,
  includeIntent = false,
) {
  const source =
    includeIntent &&
    db.prepare("SELECT 1 FROM sqlite_master WHERE name='desk_source'").get()
      ? db.prepare(
          "SELECT r.line FROM desk_source s JOIN desk_review r ON r.request=s.request WHERE s.frontier=? ORDER BY s.rowid",
        )
      : undefined;
  const intent = (payload: unknown) => {
    if (!includeIntent) return "";
    const lines: string[] = [];
    for (const f of JSON.parse(String(payload)).frontiers ?? []) {
      if (f.kind !== "desk") continue;
      const reviews = source && f.id ? source.all(f.id) : [];
      if (reviews.length) {
        lines.push(...reviews.map((r) => String(r.line)));
        continue;
      }
      // Legacy saves predate the explicit frontier-to-request link.
      for (const part of String(f.note).split("\n待核实需求：")) {
        const end = part.lastIndexOf("。前台判断：");
        if (end < 0) continue;
        const line = part
          .slice(0, end)
          .replace(/^待核实需求：/, "")
          .trim();
        if (line) lines.push(line);
      }
    }
    return lines.length
      ? "【降临者的探索意图，未代表行动成功】\n" +
          lines.join("\n") +
          "\n\n【已发布建设与可用证词】\n"
      : "";
  };

  const logs = db
    .prepare("SELECT 1 FROM sqlite_master WHERE name='build_log'")
    .get();
  const links = (batch: string): number[] => {
    if (!logs) return [];
    const row = db
      .prepare(
        "SELECT detail,stage FROM build_log WHERE batch=? AND stage IN ('书房查阅','书房跳过') ORDER BY rowid DESC LIMIT 1",
      )
      .get(batch);
    if (row?.stage !== "书房查阅") return [];
    try {
      const data = JSON.parse(String(row.detail));
      return data.book === book && Array.isArray(data.ids)
        ? data.ids.filter(Number.isSafeInteger)
        : [];
    } catch {
      return [];
    }
  };
  const list = db
    .prepare(
      "select id,decision,payload from tianli_batch where status='applied' order by rowid desc limit 30",
    )
    .all();
  return list
    .map((r) => ({
      refs: links(String(r.id)),
      source: run + "/" + r.id,
      body:
        intent(r.payload) +
        (JSON.parse(String(r.decision)).expansions ?? [])
          .map((e: any) =>
            [
              ...e.world.places.map((p: any) => p.name + " · " + p.description),
              ...e.world.people.map((p: any) =>
                [p.name, p.intro, p.background, p.relation]
                  .filter(Boolean)
                  .join(" · "),
              ),
              ...e.world.jobs.map((j: any) => j.label + " · " + j.detail),
              ...e.world.updates.map((u: any) => u.description),
              ...e.steps.map(
                (a: any) =>
                  "〔" +
                  (a.speaker || "未署名") +
                  "〕" +
                  a.question +
                  "\n" +
                  a.answer,
              ),
            ].join("\n\n"),
          )
          .join("\n\n"),
    }))
    .filter((r) => r.body);
}
