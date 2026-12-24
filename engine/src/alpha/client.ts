// Standalone Node 24 client. No engine modules or world files required.
import {
  readFileSync,
  existsSync,
  writeFileSync,
  renameSync,
  mkdirSync,
} from "node:fs";
import { randomUUID } from "node:crypto";
import { homedir } from "node:os";
import { join, dirname } from "node:path";
const home = process.env.LOCUS_HOME ?? join(homedir(), ".locus-alpha");
const connection =
  process.env.LOCUS_CONNECTION ?? join(home, "connection.json");
const file = process.env.LOCUS_CLIENT ?? join(home, "client.json");
type Menu = {
  targetRequired?: boolean;
  reviews?: (string | null)[];
  generation: string;
  conversation: boolean;
  options: string[];
};
type Pick = {
  run: string;
  revision: number;
  requestId: string;
  op: "pick";
  generation: string;
  ordinal: number;
};
type Act = {
  run: string;
  revision: number;
  line: string;
  requestId: string;
  op: "act" | "say";
  generation?: string;
};
type Client = {
  run?: string;
  pending?: Act | Pick;
  menu?: Menu;
  revision?: number;
};
type Result = {
  menu: Menu;
  run: string;
  revision: number;
  outcome: string;
  note: string;
  message?: string;
  runs: {
    run: string;
    name: string;
    version: string;
    created: string;
    compatible: boolean;
  }[];
  view: {
    name: string;
    scene: string;
    coins: number;
    bag: { name: string; quantity: number; borrowed: boolean }[];
    history: { action: string; lines: string[] }[];
  };
};
async function main() {
  const { url, token } = JSON.parse(readFileSync(connection, "utf8"));
  if (!/^http:\/\/127\.0\.0\.1:\d+$/.test(url)) throw Error();
  const state: Client = existsSync(file)
    ? JSON.parse(readFileSync(file, "utf8"))
    : {};
  function save() {
    mkdirSync(dirname(file), { recursive: true, mode: 0o700 });
    const tmp = file + "." + randomUUID();
    writeFileSync(tmp, JSON.stringify(state), { mode: 0o600, flush: true });
    renameSync(tmp, file);
  }
  async function api(body: object): Promise<Result> {
    const res = await fetch(url + "/alpha/2", {
      method: "POST",
      redirect: "error",
      headers: {
        authorization: "Bearer " + token,
        "content-type": "application/json",
      },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(30000),
    });
    const data = (await res.json()) as Result;
    if (!res.ok) {
      if ([400, 409, 422].includes(res.status) && body === state.pending) {
        delete state.pending;
        save();
      }
      console.error(data.message ?? "连接凭据已过期，请重新连接。");
      process.exitCode = 1;
      throw Error("reported");
    }
    return data;
  }
  const [cmd, ...args] = process.argv.slice(2);
  const read = () => api({ op: "read", run: state.run });
  const options = (r: Result) => {
    state.menu = r.menu;
    state.revision = r.revision;
    save();
    console.log(
      r.menu.options.map((label, i) => i + 1 + ". " + label).join("\n"),
    );
    console.log(
      r.menu.conversation
        ? "也可输入：说 内容 / 自由行动"
        : r.menu.targetRequired
          ? "请先选择交谈对象。"
          : "也可自由输入",
    );
  };
  const display = (r: Result) => {
    const v = r.view;
    console.log(
      v.name +
        "\n" +
        v.scene +
        "\n钱袋 " +
        v.coins +
        " 文 · 随身 " +
        (v.bag
          .map(
            (b) => b.name + " × " + b.quantity + (b.borrowed ? "（代管）" : ""),
          )
          .join("、") || "空"),
    );
    options(r);
  };
  async function confirm() {
    const pending = state.pending!;
    const result = await api(pending);
    const record = result.view.history[pending.revision];
    if (result.outcome !== "NAV" && !record) throw Error();
    delete state.pending;
    if (result.outcome !== "NAV" && record)
      console.log(record.lines.join("\n"));
    options(result);
  }
  if (state.pending) {
    console.error("正在确认上次行动，本次新命令未执行。");
    return confirm();
  }
  if (cmd === "list" || cmd === "use") {
    const list = (await api({ op: "list" })).runs;
    if (cmd === "list") {
      list.forEach((r, i) =>
        console.log(
          i + 1,
          r.name,
          r.version,
          r.created,
          r.compatible ? "" : "需旧版本",
        ),
      );
      return;
    }
    const selected = list[Number(args[0]) - 1];
    if (!selected) {
      console.error("没有这个序号。");
      return;
    }
    const result = await api({ op: "read", run: selected.run });
    state.run = result.run;
    save();
    display(result);
    return;
  }
  if (cmd === "new") {
    const result = await api({
      op: "new",
      version: args[0] ?? "v2",
      profile: args[1] ?? "阿禾",
    });
    state.run = result.run;
    save();
    display(result);
    return;
  }
  if (!state.run) {
    console.log("请先使用 new 或 list、use 序号。");
    return;
  }
  if (cmd && /^[1-6]$/.test(cmd) && args.length === 0) {
    if (!state.menu || state.revision === undefined)
      return display(await read());
    const review = state.menu.reviews?.[Number(cmd) - 1];
    if (review) {
      console.log(review);
      return;
    }
    state.pending = {
      op: "pick",
      run: state.run,
      requestId: randomUUID(),
      revision: state.revision,
      generation: state.menu.generation,
      ordinal: Number(cmd),
    };
    save();
    return confirm();
  }
  if (cmd === "说") {
    if (!state.menu?.conversation || state.revision === undefined) {
      console.error("请先选择交谈。");
      return;
    }
    state.pending = {
      op: "say",
      line: args.join(" "),
      generation: state.menu.generation,
      revision: state.revision,
      requestId: randomUUID(),
      run: state.run,
    };
    save();
    return confirm();
  }
  const current = await read();
  if (!cmd || cmd === "status") return display(current);
  if (cmd === "note") {
    console.log(
      args.length
        ? (await api({ op: "note", run: state.run, note: args.join(" ") })).note
        : current.note,
    );
    return;
  }
  if (cmd === "history") {
    for (const h of current.view.history)
      console.log(h.action + "\n" + h.lines.join("\n"));
    return;
  }
  if (cmd === "retry") {
    console.log("没有待确认的行动。");
    return;
  }
  if (current.menu.targetRequired && !current.menu.conversation) {
    console.error("请先选择交谈对象。");
    return;
  }
  state.pending = {
    op: "act",
    ...(current.menu.targetRequired
      ? { generation: current.menu.generation }
      : {}),
    run: state.run,
    revision: current.revision,
    line: [cmd, ...args].join(" "),
    requestId: randomUUID(),
  };
  save();
  await confirm();
}
main().catch((err) => {
  if (err.message !== "reported")
    console.error("未能确认，请检查本机服务。已保存的行动可用 retry 重试。");
  process.exitCode = 1;
});
