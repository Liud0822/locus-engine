import { employment } from "../../fixtures/work.ts";
import { goods, shop } from "../../fixtures/trade.ts";
import { createInterface } from "node:readline";
import { randomUUID } from "node:crypto";
import { once } from "node:events";
import { cues } from "../../fixtures/travel.ts";
import { Ledger } from "../storage/ledger.ts";
import { localServer, command, send } from "./http.ts";

const scenario = process.argv.includes("--work") ? employment() : undefined;
const db = scenario
  ? new Ledger(
      ":memory:",
      scenario.data,
      scenario.cues,
      scenario.economy,
      scenario.job,
    )
  : new Ledger(":memory:", goods(), cues, shop());
const token = randomUUID();
const server = localServer(db, "visitor", token);
server.listen(0, "127.0.0.1");
await once(server, "listening");
try {
  const address = server.address();
  if (!address || typeof address === "string") throw Error();
  const lines = createInterface({ input: process.stdin });
  let revision = 0;
  for await (const line of lines) {
    if (line === "退出") break;
    const request = command(line, revision);
    if (request.mode === "FREE") {
      console.log("这件事眼下还看不出结果，演示中未执行。");
      continue;
    }
    try {
      console.log(
        await send(
          "http://127.0.0.1:" + address.port + "/action",
          token,
          request,
        ),
      );
      revision++;
    } catch {
      console.log("无法处理这次行动。");
    }
  }
} finally {
  server.close();
  db.close();
}
