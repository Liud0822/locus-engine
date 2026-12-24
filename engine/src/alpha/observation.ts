export function limits(env: NodeJS.ProcessEnv, long = false) {
  function read(key: string, fallback: number) {
    const value = env[key];
    if (value === undefined) return fallback;
    if (!/^[1-9]\d*$/.test(value) || !Number.isSafeInteger(Number(value)))
      throw Error(key + " 需要正整数");
    return Number(value);
  }
  const steps = read("LOCUS_BLIND_STEPS", long ? 100 : 40);
  return {
    steps,
    decisions: read(
      "LOCUS_BLIND_DECISIONS",
      Math.min(Number.MAX_SAFE_INTEGER, steps * 2),
    ),
    batches: read("LOCUS_BLIND_BATCHES", long ? 30 : 3),
  };
}
export function boundary(
  cap: ReturnType<typeof limits>,
  steps: number,
  batches: number,
  decisions = steps,
) {
  return batches >= cap.batches
    ? "batch-limit"
    : steps >= cap.steps
      ? "step-limit"
      : decisions >= cap.decisions
        ? "decision-limit"
        : null;
}

export function draining(checking: boolean, pending: number, paused: boolean) {
  return checking || (pending > 0 && !paused);
}

export function recordOutcome(
  stats: { steps: number; navigation: number; unexecuted: number },
  outcome: string,
) {
  if (outcome === "SUCCESS") stats.steps++;
  else if (outcome === "NAV" || outcome === "REVIEW") stats.navigation++;
  else stats.unexecuted++;
}

// Each continuation grants one more segment, never a fresh player thread.
export function stages(
  cap: ReturnType<typeof limits>,
  long: boolean,
  interval = 3,
) {
  if (!Number.isSafeInteger(interval) || interval < 1)
    throw Error("LOCUS_BLIND_INTERVAL 需要正整数");
  let target = long ? Math.min(interval, cap.batches) : cap.batches;
  let baseSteps = 0,
    baseDecisions = 0;
  return {
    get target() {
      return target;
    },
    canClaim(batches: number) {
      return batches < target;
    },
    check(steps: number, batches: number, decisions: number) {
      if (batches >= target && target < cap.batches) return "checkpoint";
      return boundary(
        cap,
        steps - baseSteps,
        batches,
        decisions - baseDecisions,
      );
    },
    advance(steps: number, batches: number, decisions: number) {
      if (batches !== target || target >= cap.batches)
        throw Error("未到可继续的检查点");
      target = Math.min(cap.batches, target + interval);
      baseSteps = steps;
      baseDecisions = decisions;
    },
  };
}

// A new frontier or a merged request resets inactivity, not its later publication.
export function idleWindow(limit: number) {
  let last = 0,
    previous = 0;
  return (steps: number, signals: number) => {
    if (signals > previous) last = steps;
    previous = signals;
    return {
      idleSteps: steps - last,
      idleLimit: limit,
      expired: steps - last >= limit,
    };
  };
}
