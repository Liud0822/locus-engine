export function configurePlay(env) {
  Object.assign(env, {
    LOCUS_VISITS: env.LOCUS_VISITS ?? "1",
    LOCUS_GATE: "1",
    LOCUS_CONSTRUCT: "1",
    LOCUS_DESK: "1",
    LOCUS_WORKING_MEMORY: "1",
  });
}
export function npcKey() {
  const key = process.env.DEEPSEEK_API_KEY?.trim();
  if (!key) {
    throw Error(
      "Missing DEEPSEEK_API_KEY. Set DEEPSEEK_API_KEY to enable live DeepSeek mode (no fallback to other providers).",
    );
  }
  return key;
}
