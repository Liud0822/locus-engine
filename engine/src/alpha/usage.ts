// agy stream-json returns running counters for a persistent player session.
// Keep raw counters alongside deltas so the accounting remains auditable.
export function sessionUsage() {
  const last: Record<string, number> = {};
  return (raw: Record<string, unknown> = {}) => {
    const cumulative: Record<string, number> = {};
    const delta: Record<string, number> = {};
    let reset = false;
    for (const [key, field] of Object.entries({
      tokens: "total_tokens",
      cached: "cache_read_tokens",
      input: "input_tokens",
      output: "output_tokens",
      thinking: "thinking_tokens",
    })) {
      const n = raw[field];
      if (typeof n !== "number" || !Number.isSafeInteger(n) || n < 0) continue;
      const previous = last[key] ?? 0;
      if (n < previous) reset = true;
      delta[key] = n < previous ? n : n - previous;
      last[key] = cumulative[key] = n;
    }
    return {
      ...delta,
      tokens: delta.tokens,
      cached: delta.cached,
      cumulative,
      reset,
      missing: delta.tokens == null,
    };
  };
}
