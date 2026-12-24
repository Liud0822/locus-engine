import { prepare } from "./trade.ts";
import type { Contracts as C } from "../contracts/index.ts";
import { index, type State } from "./rules.ts";

type Request = Extract<C["Request"], { mode: "STRUCTURED" }>;
export function turn(input: State, actor: string, request: Request) {
  if ("stopOn" in request && request.stopOn?.length)
    throw Error("unsupported stop condition");
  const state = structuredClone(input);
  const { ref, world } = index(state);
  if (
    world.clock === undefined ||
    state.entities.some((e) => e.kind === "Event" && e.due === undefined)
  )
    throw Error("legacy baseline required");
  const scenes = new Map(state.cues?.places.map((p) => [p.location, p.text]));
  const person = ref(actor, "Actor");
  const transit = state.transit?.find((t) => t.actor === actor);
  const events: string[] = [];
  const perception: C["View"]["perception"] = [];
  let status: C["Response"]["status"] = "SUCCESS";
  const visual = (text: string) => perception.push({ type: "VISUAL", text });
  const observe = () =>
    visual(
      transit
        ? "你还在路上。"
        : (scenes.get(person.location) ?? "看不清周围的情形。"),
    );
  const pending = state.entities
    .filter((e) => e.kind === "Event")
    .filter((e) => e.phase === "PLANNED")
    .sort(
      (a, b) =>
        a.due! - b.due! || b.priority - a.priority || (a.id < b.id ? -1 : 1),
    );

  function advance(seconds: number) {
    let stopped = false;
    const start = world.clock!,
      end = start + seconds;
    if (!Number.isSafeInteger(end)) throw Error("clock overflow");
    for (const event of pending) {
      if (event.due! > end || (stopped && event.due! > world.clock!)) break;
      if (event.condition !== "always" || event.effects.length)
        throw Error("unsupported event");
      world.clock = Math.max(world.clock!, event.due!);
      event.phase = "DONE";
      events.push(event.id);
      // Only participants hear this synthetic cue.
      const cue = state.cues?.sounds.find((c) => c.event === event.id);
      if (event.actors.includes(actor) && cue) {
        stopped = true;
        status = "INTERRUPTED";
        perception.push({ type: "AUDITORY", text: cue.text });
      }
    }
    if (!stopped) world.clock = end;
    return world.clock! - start;
  }
  switch (request.action) {
    case "BUY":
    case "PICKUP": {
      if (request.version !== "1.2") throw Error("unsupported version");
      const deal = prepare(state, actor, request);
      if (!deal.ok) {
        status = "FAILED";
        visual(deal.text);
        break;
      }
      advance(deal.seconds);
      if (perception.length) {
        visual("交接停了下来，东西还没到手。");
        break;
      }
      perception.push({ type: "TACTILE", text: deal.finish() });
      break;
    }
    case "OBSERVE":
      if (request.parameters.focus !== undefined)
        throw Error("unsupported focus");
      observe();
      break;
    case "WAIT":
      advance(request.parameters.seconds);
      if (!perception.length) visual("这段时间里，你没察觉到什么变化。");
      break;
    case "MOVE": {
      const paths = state.entities
        .filter((e) => e.kind === "Route")
        .filter(
          (r) =>
            r.from === person.location &&
            r.discovery === "visible" &&
            r.condition === "clear" &&
            r.cost === 0 &&
            r.seconds > 0 &&
            (!transit || transit.route === r.id) &&
            ref(r.to, "Location").name === request.parameters.destination,
        );
      const route = paths[0];
      if (!route || paths.length !== 1) {
        status = "FAILED";
        visual("你没找到能这样走过去的路。");
        break;
      }
      const remaining = transit?.remaining ?? route.seconds;
      const left = remaining - advance(remaining);
      state.transit = (state.transit ?? []).filter((t) => t.actor !== actor);
      if (left > 0 && (left < route.seconds || transit)) {
        state.transit.push({ actor, route: route.id, remaining: left });
        visual("你停在半路。");
      } else if (left === 0) {
        person.location = route.to;
        visual(scenes.get(route.to) ?? "你走到了目的地。");
      }
      break;
    }
    default:
      throw Error("unsupported action");
  }
  state.revision++;
  return { state, status, events, perception };
}
