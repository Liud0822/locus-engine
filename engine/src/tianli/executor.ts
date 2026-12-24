import type { Batch } from "./batch.ts";

export const PRINT_MS = 170_000;
export const BUILD_MS = 180_000;
export const ERROR_BYTES = 8192;

// Never persist free-form provider output: it can echo the prompt or credentials.
export function failure(detail: string, fallback: string) {
  if (/429|quota|rate.limit|resource.exhausted|capacity/i.test(detail))
    return "模型额度不足或请求限流";
  if (/timeout|timed.out|deadline.exceeded/i.test(detail))
    return "模型请求超时";
  if (/401|403|unauthenticated|not logged|sign.in|login required/i.test(detail))
    return "模型需要重新登录";
  if (/connection|network|unavailable|ECONN|ENOTFOUND|DNS/i.test(detail))
    return "模型通信失败";
  if (/unknown model|model not found|unsupported model/i.test(detail))
    return "模型名称不可用";
  return fallback;
}
export function checkResult(result: any, batch: Batch, build: boolean) {
  if (
    !result ||
    typeof result !== "object" ||
    Array.isArray(result) ||
    result.batch !== batch.batch ||
    result.digest !== batch.digest
  )
    throw Error("wrong batch");
  if (build) {
    if (
      Object.keys(result).length !== (batch.working ? 6 : 5) ||
      !!batch.working !== !!result.working ||
      !Array.isArray(result.expansions) ||
      !("memory" in result) ||
      !Array.isArray(result.triage) ||
      (!result.memory && batch.memory.evidence.length > 0)
    )
      throw Error("wrong batch");
    if (result.memory === null) delete result.memory;
    return result;
  }
  if (result?.expansions?.length) throw Error("review cannot publish");
  if (result?.memory === null) delete result.memory;
  if (
    !Array.isArray(result?.consumeFrontiers) ||
    result.consumeFrontiers.length ||
    !Array.isArray(result.resolutions) ||
    result.resolutions.length
  )
    throw Error("候选超出权限");
  return result;
}
