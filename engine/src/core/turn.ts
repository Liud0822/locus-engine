import { describe, inspectItem, talk } from "./story.ts";
import { work } from "./work.ts";
import { prepare } from "./trade.ts";
import type { Contracts as C } from "../contracts/index.ts";
import { index, type State } from "./rules.ts";

type Request = Extract<C["Request"], { mode: "STRUCTURED" }>;
export function turn(input: State, actor: string, request: Request) {
  if ("stopOn" in request && request.stopOn?.length)
    throw Error("unsupported stop condition");
  const state = structuredClone(input);
  if (state.entities.some((e) => e.kind === "Event" && e.due !== undefined))
    throw Error("legacy event requires migration");
  const { ref } = index(state);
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
        : describe(
            state,
            actor,
            scenes.get(person.location) ?? "看不清周围的情形。",
          ),
    );

  let elapsedSeconds = 0;
  function advanceLocal(seconds: number) {
    const pending = state.entities
      .flatMap((e) => {
        if (e.kind !== "Event" || e.phase !== "PLANNED" || !e.local) return [];
        const local = e.local;
        if (
          local.actor !== actor ||
          local.location !== person.location ||
          !local.actions.some((a) => a === request.action)
        )
          return [];
        if (transit && request.action !== "MOVE") return [];
        return [{ event: e, local }];
      })
      .sort(
        (a, b) =>
          a.local.remaining - b.local.remaining ||
          b.event.priority - a.event.priority ||
          (a.event.id < b.event.id ? -1 : 1),
      );
    elapsedSeconds = seconds;
    for (const { event, local } of pending) {
      if (local.remaining > elapsedSeconds) break;
      if (event.condition !== "always" || event.effects.length)
        throw Error("unsupported event");
      event.phase = "DONE";
      events.push(event.id);
      const cue = state.cues?.sounds.find((c) => c.event === event.id);
      if (event.actors.includes(actor) && cue) {
        elapsedSeconds = local.remaining;
        status = "INTERRUPTED";
        perception.push({ type: "AUDITORY", text: cue.text });
      }
    }
    for (const { local } of pending)
      local.remaining = Math.max(0, local.remaining - elapsedSeconds);
    return elapsedSeconds;
  }
  switch (request.action) {
    case "TALK": {
      if (!state.story) throw Error("unsupported");
      const reply = talk(
        state,
        actor,
        request.parameters.target,
        request.parameters.topic,
        request.parameters.factId,
      );
      if (reply) perception.push({ type: "AUDITORY", text: reply });
      else {
        status = "FAILED";
        visual("你没有找到可以这样交谈的人。");
      }
      break;
    }
    case "WORK": {
      const result = work(
        state,
        actor,
        request.parameters.months,
        request.requestId,
      );
      if (!result) {
        status = "FAILED";
        visual("这次没能接下这份活。");
        break;
      }
      events.push(...result.events);
      visual(
        result.paid
          ? "活干完了，你领到了扣除食宿后的工钱。"
          : "货没点对，工钱还没结。",
      );
      break;
    }
    case "BUY":
    case "PICKUP":
    case "DELIVER": {
      if (request.version !== "1.2") throw Error("unsupported version");
      const deal = prepare(state, actor, request);
      if (!deal.ok) {
        status = "FAILED";
        visual(deal.text);
        break;
      }
      advanceLocal(deal.seconds);
      if (perception.length) {
        visual("交接停了下来，东西还没到手。");
        break;
      }
      perception.push({ type: "TACTILE", text: deal.finish() });
      break;
    }
    case "OBSERVE":
      if (request.parameters.focus !== undefined) {
        if (!state.story) throw Error("unsupported focus");
        const detail = inspectItem(state, actor, request.parameters.focus);
        if (detail) visual(detail);
        else {
          status = "FAILED";
          visual("你身上没有这样东西。");
        }
        break;
      }
      observe();
      break;
    case "WAIT":
      advanceLocal(request.parameters.seconds);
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
      const left = remaining - advanceLocal(remaining);
      state.transit = (state.transit ?? []).filter((t) => t.actor !== actor);
      if (left > 0 && (left < route.seconds || transit)) {
        state.transit.push({ actor, route: route.id, remaining: left });
        visual("你停在半路。");
      } else if (left === 0) {
        person.location = route.to;
        visual(
          describe(state, actor, scenes.get(route.to) ?? "你走到了目的地。"),
        );
      }
      break;
    }
    default:
      throw Error("unsupported action");
  }
  state.revision++;
  return { state, status, events, perception, elapsedSeconds };
}
