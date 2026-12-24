// Only send domain validation failures back. Keep provider, SQLite and lease
// errors out of model input and never retry them as creative decisions.
export class ConstructionFault extends Error {
  detail: string;
  constructor(message: string, detail: string) {
    super(message);
    this.detail = detail;
  }
}
const hints = new Map([
  [
    "通路请求缺少可达的新增地点或连接",
    "请为该通路请求补上可进入的真实地点或新道路。",
  ],
  [
    "ambiguous name",
    "新名称已占用。检查地点、人名、称谓、物品名称与现有名称。",
  ],
  ["duplicate road", "道路重复或首尾相同。道路双向，不重复提交。"],
  ["unreachable place", "有新地点未接入可达地图，核对道路两端。"],
  ["isolated social graph", "新人物的人际关系未连到已有居民。"],
  ["invalid exchange", "核对买卖双方、商品、库存与余额。"],
  ["invalid branch dependencies", "核对交谈人编号、前置问答和 key。"],
  ["invalid update", "更新目标不存在。"],
  ["invalid construction", "核对本批建设结构、待办覆盖及行动限制。"],
  ["missing expansion", "每个触发项都要有一组对应建设。"],
  ["无效或重复的场景证据", "请更换新增证据，不要复制原场景。"],
  ["原场景无剩余容量", "此处描述已满，换一种可接触的建设。"],
  ["缺少可接触的世界建设", "需要可实际接触的世界变化。"],
  ["oversize working memory", "缩短工作记忆。"],
]);
export function feedback(e: unknown) {
  if (!(e instanceof Error)) return;
  const hint = hints.get(e.message);
  if (!hint && !(e instanceof ConstructionFault)) return;
  return JSON.stringify({
    error: e.message,
    hint,
    detail: e instanceof ConstructionFault ? e.detail : undefined,
  });
}
