import { openLedger, loadScene } from "../alpha/scene.ts";
import { command } from "../local/http.ts";
import { deepseek, reply } from "./voice.ts";
const db = openLedger(":memory:", loadScene("worlds", "v2"), "visitor");
try {
  db.commit("visitor", command("等待 4", 0));
  db.commit("visitor", command("购买 布 1 5", 1));
  const { scope, base, through } = db.reviewBatch();
  db.saveReview({
    scope,
    base,
    through,
    summary: "眼前这人曾在你这里买过东西。",
    entries: [
      {
        category: "shared",
        topic: "买布",
        text: "对方曾向你买了一捆布，付了五文。",
        evidence: [through],
      },
    ],
  });
  const memory = db.npcContext("visitor", "上次我买布花了多少钱？");
  if (process.argv.includes("--online")) {
    console.log(
      await reply(
        memory,
        deepseek(process.env.DEEPSEEK_API_KEY ?? "", (usage) =>
          console.error("本次请求", usage),
        ),
      ),
    );
  } else {
    console.log("默认上下文", memory.prompt);
    console.log("按需回忆", memory.recall("shared", "布"));
  }
} finally {
  db.close();
}
