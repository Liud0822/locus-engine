import type { State } from "../core/rules.ts";
import type { Ledger } from "../storage/ledger.ts";
export function progress(
  s: State,
  actor: string,
  start: string,
  history: ReturnType<Ledger["history"]>,
  extra: { speaker: string; seen: boolean }[],
) {
  const places = s.entities.filter((e) => e.kind === "Location");
  const actors = s.entities.filter((e) => e.kind === "Actor");
  const here = actors.find((a) => a.id === actor)?.location;
  const cast = s.story ? [s.story, ...(s.story.cast ?? [])] : [];
  const trail = [start],
    talked = new Set<string>();
  for (const r of history) {
    const q = r.request;
    if (q.mode !== "STRUCTURED" || r.result.status !== "SUCCESS") continue;
    if (q.action === "MOVE") {
      const p = places.find(
        (p) =>
          p.name === q.parameters.destination ||
          p.id === q.parameters.destination,
      );
      if (p) trail.push(p.id);
    }
    if (q.action === "TALK") {
      const npc = cast.find((c) =>
        [
          c.alias,
          c.speaker,
          actors.find((a) => a.id === c.speaker)?.name,
        ].includes(q.parameters.target),
      );
      if (npc) talked.add(npc.speaker);
    }
  }
  const said = new Set(s.story?.said);
  return {
    trail,
    places: places.map((p) => ({
      id: p.id,
      name: p.name,
      current: p.id === here,
      visited: trail.includes(p.id) || p.id === here,
    })),
    roads: s.entities
      .filter((e) => e.kind === "Route")
      .map((e) => [e.from, e.to]),
    people: actors
      .filter((a) => a.id !== actor)
      .map((a) => {
        const facts = cast.find((c) => c.speaker === a.id)?.facts ?? [];
        const added = extra.filter((e) => e.speaker === a.id);
        const done =
          facts.filter((f) => said.has(f.id)).length +
          added.filter((e) => e.seen).length;
        return {
          name: a.name,
          at: a.location,
          met: talked.has(a.id) || done > 0,
          done,
          total: facts.length + added.length,
        };
      }),
  };
}
