import {drawMap} from "./map.js";
const $ = (id) => document.getElementById(id);
window.addEventListener("hashchange", () => {
  if (location.hash) location.reload();
});
const fragment = location.hash.slice(1);
if (fragment) {
  sessionStorage.setItem("access", fragment);
  history.replaceState(null, "", "/" + location.search);
}
const [role, token] = (sessionStorage.getItem("access") || "").split("=");
const observer = role === "observer";
const key = "locus:" + location.host;
const pending = () =>
  observer
    ? null
    : JSON.parse(localStorage.getItem(key + ":pending") || "null");
let current,
  worlds = [],
  busy = false;
const show = (message) => {
  $("notice").textContent = message;
  if ($("feedback")) $("feedback").textContent = message;
};
async function api(body) {
  const res = await fetch("/alpha/2", {
    method: "POST",
    redirect: "error",
    headers: {
      Authorization: "Bearer " + token,
      "Content-Type": "application/json",
    },
    body: JSON.stringify(body),
  });
  const data = await res.json();
  if (!res.ok) {
    const err = new Error(
      data.message || "入口已失效，请从服务终端打开最新链接。",
    );
    err.status = res.status;
    throw err;
  }
  return data;
}
function job(task) {
  return async (event) => {
    event?.preventDefault();
    if (busy) return;
    busy = true;
    show("");
    try {
      await task();
    } catch (e) {
      show(e.status ? e.message : "连接中断。请检查本机服务，再确认上次行动。");
    } finally {
      busy = false;
      $("retry").hidden = !pending();
      $("action").querySelector("button").disabled = !!pending();
    }
  };
}
function profiles() {
  const list =
    worlds.find((w) => w.version === $("world").value)?.profiles || [];
  $("profile").replaceChildren(...list.map((p) => new Option(p, p)));
}
async function list() {
  const result = await api({ op: "list" });
  worlds = result.worlds;
  $("runs").replaceChildren();
  for (const r of result.runs) {
    const b = document.createElement("button");
    b.textContent =
      r.name + " · " + r.version + (r.compatible ? "" : " · 需旧版");
    const date = document.createElement("span");
    date.textContent = new Date(r.created).toLocaleString();
    b.append(date);
    b.dataset.run = r.run;
    b.onclick = job(() => openRun(r.run));
    $("runs").append(b);
  }
  if (!observer) {
    const old = $("world").value,
      profile = $("profile").value;
    $("world").replaceChildren(
      ...worlds.map((w) => new Option(w.version, w.version)),
    );
    if (worlds.some((w) => w.version === old)) $("world").value = old;
    else if (
      location.search === "?zhedu" &&
      worlds.some((w) => w.version === "zhedu-v2")
    )
      $("world").value = "zhedu-v2";
    else if (
      location.search === "?zhedu" &&
      worlds.some((w) => w.version === "zhedu-v1")
    )
      $("world").value = "zhedu-v1";
    profiles();
    if ([...$("profile").options].some((o) => o.value === profile))
      $("profile").value = profile;
  }
  return result.runs;
}
function render(data) {
  document.body.classList.add("active");
  for (const b of $("runs").children)
    b.setAttribute("aria-current", String(b.dataset.run === data.run));
  if (observer) {
    $("inspect").hidden = false;

    current = data;
    monitor(data);
    if (atlasRun !== data.run) {
      atlasRun = data.run;
      atlasPage = 0;
      atlasQuery = "";
      $("aq").value = "";
      $("articles").replaceChildren();
      $("traces").replaceChildren();
      $("atlasStats").textContent = "";
      atlasCache = "";
    }
    if ($("atlas").open) refreshAtlas();
    return;
  }
  if (current?.run !== data.run) {
    $("note").value = data.note;
    $("line").value = "";
  }
  const pulse = $("pulse");
  if (current?.run !== data.run) pulse.hidden = true;
  const entries=data.view.exploration??[];
  const previous=current?.run===data.run?(current.view.exploration?.[0]?.update??0):Infinity;
  $("exploration").replaceChildren(...entries.map(n=>{const li=document.createElement("li");li.textContent=n.text;return li;}));
  if(entries.some(n=>n.update>previous)){
    pulse.hidden=false;
    pulse.textContent="手记更新："+entries[0].text;
    setTimeout(()=>{if(!current?.refresh) pulse.hidden=true;},6500);
  } else if (data.refresh) {
    pulse.textContent = "四周似乎有些异样，像是有什么正在改变。";
    pulse.hidden = false;
  } else if (current?.run === data.run && current.refresh) {
    pulse.hidden = false;
    pulse.textContent =
      current.menu.generation !== data.menu.generation
        ? "异样感消散了。似乎有什么地方变得不一样了。"
        : "异样感渐渐淡了。";
    setTimeout(() => {
      if (!current?.refresh) pulse.hidden = true;
    }, 6500);
  }
  if (
    data.lateDesk &&
    current?.run === data.run &&
    current.lateDesk?.seq !== data.lateDesk.seq
  )
    show("刚才的事有了回音。" + data.lateDesk.text);
  current = data;
  if (data.refresh || data.checking) watch(data);
  localStorage.setItem(key, data.run);
  for (const id of ["play", "memo", "self", "reset"]) $(id).hidden = false;
  const v = data.view;
  const menu = data.menu;
  $("action").hidden = !!menu.targetRequired && !menu.conversation;
  $("mode").hidden = !menu.conversation;
  $("mode").value = menu.conversation ? "say" : "act";
  $("line").maxLength = menu.conversation ? 300 : 500;
  $("notebook").replaceChildren(...(v.notebook??[]).map(t=>{const li=document.createElement("li");li.textContent=t;return li;}));
  $("choiceTitle").textContent = menu.conversation ? "交谈" : "接下来";
  $("choices").replaceChildren(
    ...menu.options.map((name, i) => {
      const b = document.createElement("button");
      b.textContent = name;
      if (menu.reviews?.[i]) {
        b.style.color = "#736e65";
        b.onclick = () => show(menu.reviews[i]);
        return b;
      }
      b.onclick = job(() =>
        submit({ op: "pick", ordinal: i + 1, generation: menu.generation }),
      );
      return b;
    }),
  );
  $("mode").onchange = () => {
    $("line").placeholder =
      $("mode").value === "say"
        ? "对眼前的人说点什么…"
        : "做一件与眼前这个人有关的事…";
  };
  $("line").placeholder = menu.conversation
    ? "对眼前的人说点什么…"
    : "自由输入或通用指令";
  $("title").textContent = v.name + "的旅程";
  $("scene").textContent = v.scene;
  $("condition").textContent = "钱袋 " + v.coins + " 文";
  $("bag").textContent =
    v.bag
      .map((b) => b.name + " × " + b.quantity + (b.borrowed ? "（代管）" : ""))
      .join("\n") || "背包是空的。";
  const history = $("history");
  history.replaceChildren();
  for (const record of v.history) {
    const row = document.createElement("div"),
      action = document.createElement("b"),
      p = document.createElement("p");
    action.textContent = record.action;
    p.textContent = record.lines.join("\n");
    row.append(action, p);
    history.append(row);
  }
  if (!v.history.length) history.textContent = "旅程刚刚开始。";
  history.scrollTop = history.scrollHeight;
}
async function openRun(run) {
  if (pending() && pending().run !== run) return show("请先确认上次行动。");
  render(await api({ op: "read", run }));
}
async function confirm() {
  const request = pending();
  if (!request) return;
  try {
    const data = await api(request);
    render(data);
    if (data.desk) show(data.desk);
    localStorage.removeItem(key + ":pending");
    $("line").value = "";
  } catch (err) {
    if ([400, 409, 422].includes(err.status)) {
      localStorage.removeItem(key + ":pending");
      if (err.status === 422) $("line").value = "";
      if (err.status === 409 || (err.status === 422 && request.op === "act"))
        await openRun(request.run).catch(() => {});
    }
    throw err;
  }
}
const create = job(async () => {
  if (pending()) return show("请先确认上次行动。");
  const data = await api({
    op: "new",
    version: $("world").value,
    profile: $("profile").value,
  });
  await list();
  render(data);
});
$("create").onsubmit = create;
$("reset").onclick = create;
$("world").onchange = profiles;
$("save").onclick = job(async () => {
  await api({ op: "note", run: current.run, note: $("note").value });
  show("手记已保存。");
});
async function submit(payload) {
  if (pending()) return show("请先确认上次行动。");
  localStorage.setItem(
    key + ":pending",
    JSON.stringify({
      ...payload,
      run: current.run,
      revision: current.revision,
      requestId: crypto.randomUUID(),
    }),
  );
  await confirm();
}
$("line").addEventListener("keydown", (e) => {
  if (e.key === "Enter" && !e.shiftKey && !e.isComposing && e.keyCode !== 229) {
    e.preventDefault();
    $("action").requestSubmit();
  }
});
$("action").onsubmit = job(() =>
  submit({
    op: $("mode").value,
    line: $("line").value,
    ...($("mode").value === "say" || current.menu.targetRequired
      ? { generation: current.menu.generation }
      : {}),
  }),
);
$("retry").onclick = job(confirm);
$("create").hidden = observer;
if (observer) {
  $("heading").textContent = "观察记录";
  $("title").textContent = "只读观察";
  $("scene").textContent = "选择一局查看。";
}
const init = job(async () => {
  const runs = await list();
  if (pending()) return confirm();
  const run = observer
    ? (current?.run ?? runs.find((r) => r.compatible)?.run)
    : localStorage.getItem(key);
  if (runs.some((r) => r.run === run)) await openRun(run);
});
$("refresh").onclick = init;
init();

// Only an action that encountered an open frontier starts the bounded watch.
async function watch(snapshot) {
  for (let i = 0; i < 90; i++) {
    await new Promise((r) => setTimeout(r, i === 0 ? 300 : 2200));
    if (current !== snapshot) return;
    if (busy || pending() || $("line").value) continue;
    try {
      const next = await api({ op: "read", run: snapshot.run });
      if (current !== snapshot || busy || pending() || $("line").value)
        continue;
      if (next.menu.generation !== snapshot.menu.generation) {
        render(next);
        return;
      }
      if (
        next.lateDesk?.seq !== snapshot.lateDesk?.seq ||
        next.refresh !== snapshot.refresh ||
        (!next.refresh && !next.checking)
      ) {
        render(next);
        return;
      }
    } catch {
      return;
    }
  }
}

function showWorking(root, wm) {
  if (!wm?.versions?.length) {
    root.hidden = true;
    root.replaceChildren();
    root.dataset.key = "";
    return;
  }
  const newest = wm.versions[0];
  if (root.dataset.key === newest.batch) return;
  root.dataset.key = newest.batch;
  root.hidden = false;
  root.replaceChildren();
  function add(parent, tag, text) {
    const node = document.createElement(tag);
    node.textContent = text;
    parent.append(node);
    return node;
  }
  add(root, "h2", "天理工作记忆 · 第 " + newest.version + " 版");
  add(root, "small", "本局后台 · 最近八版 · 容量按正文字符计");
  const meter = add(root, "meter", "");
  meter.max = wm.capacity;
  meter.value = newest.size;
  const labels = {
    focus: "当前关注",
    decisions: "建设决定",
    open: "待跟进",
    limits: "证据边界",
  };
  wm.versions.forEach((v, i) => {
    const d = add(root, "details", "");
    d.open = i === 0;
    add(
      d,
      "summary",
      "第 " +
        v.version +
        " 版 · 领取时第 " +
        v.revision +
        " 步 · 输入序号至 " +
        v.through +
        " · " +
        v.size +
        " / " +
        wm.capacity +
        " 字",
    );
    add(
      d,
      "small",
      new Date(v.at).toLocaleString() + " · " + v.batch.slice(0, 8),
    );
    if (v.parked || v.repeated || v.checked)
      add(
        d,
        "small",
        "本批输入 · 去重 " +
          v.repeated +
          " 句 · 搁置 " +
          v.parked +
          " 项 · 核对 " +
          v.checked +
          " 件物品",
      );
    const prev = wm.versions[i + 1];
    for (const [k, label] of Object.entries(labels)) {
      const change = prev && prev.note[k] !== v.note[k];
      add(d, "h4", label + (change ? " · 已更新" : ""));
      add(d, "div", v.note[k]);
      if (change) {
        const diff = add(d, "details", "");
        add(diff, "summary", "对照上一版");
        add(diff, "div", prev.note[k]);
      }
    }
  });
}
function monitor(data) {
  if(data.progress) $("progressMap").innerHTML=drawMap(data.progress);
  showWorking($("wm"), data.tianli.working);
  const t = data.tianli,
    w = t.worker;
  const mode = {
    unsupported: "本场景未接入",
    off: "自动建设关闭",
    demo: "离线样本",
    codex: "Codex",
    antigravity: "Antigravity",
    custom: "自定义",
  }[t.mode];
  const status = w.paused
    ? "已暂停"
    : w.deadline > Date.now()
      ? "执行中"
      : w.batch
        ? "执行已过期"
        : t.batch
          ? "有未完成批次"
          : t.frontiers.fired
            ? "等待处理"
            : t.applied
              ? "已完成"
              : "尚未触发";
  $("monitor").hidden = false;
  $("title").textContent = "天理 · " + status;
  $("scene").textContent =
    mode +
    " · 第 " +
    data.revision +
    " 步 · 待处理 " +
    t.frontiers.fired +
    " · 已处理 " +
    t.frontiers.consumed +
    " · 已替代 " +
    (t.frontiers.superseded ?? 0) +
    " · 已提交 " +
    t.applied +
    " 批";
  $("sync").textContent = "每 3 秒更新 · " + new Date().toLocaleTimeString();
  function rows(id, list, empty) {
    $(id).replaceChildren(
      ...(list.length ? list : [[empty, ""]]).map(([heading, body]) => {
        const p = document.createElement("p"),
          b = document.createElement("b");
        b.textContent = heading;
        if (heading.includes("中止")) p.className = "failed";
        p.append(b, document.createTextNode(body ? "　" + body : ""));
        return p;
      }),
    );
  }
  const review=t.readingReview;
  if(review)rows("readingReview",[
    ["已筛选 "+review.screened+" 组","留局 "+review.local+" · 观察 "+review.watch.length+" · 待审 "+review.pending.length+" · 无效 "+review.invalid],
    ...(review.excluded??[]).slice(-3).map(r=>[r.kind+" · "+r.batch.slice(0,8),r.reason]),
    ...[...review.pending,...review.watch].flatMap(q=>q.items.map(r=>[q.kind+" · "+q.topic,r.reason+" ｜ "+r.source+"「"+r.quote+"」 "+r.uses.join("、")+" · "+r.batch.slice(0,8)]))
  ],"尚未筛选");
  $("local").hidden = !data.matters?.length;
  if (data.matters)
    rows(
      "matters",
      data.matters.map((m) => [
        m.title + " · 已听 " + m.heard + " 条",
        m.status,
      ]),
      "",
    );
  rows(
    "journey",
    data.journey
      .slice()
      .reverse()
      .map((x) => [x.action, x.lines.join(" ")]),
    "暂未行动",
  );
  function stageText(e) {
    if (e.stage !== "书房查阅") return e.detail;
    try {
      const r = JSON.parse(e.detail);
      return (
        r.book +
        (r.guide ? " · 作者指导 #" + r.guide : "") +
        " · " +
        (r.ids.length ? "选读 #" + r.ids.join("、#") : "未选读正文") +
        " · 目录查询 " +
        r.tokens +
        " tokens"
      );
    } catch {
      return "查阅记录不可用";
    }
  }
  const stages = t.timeline.map((e) => [
    new Date(e.at).toLocaleString() +
      " · " +
      (e.mode === "demo"
        ? "离线"
        : e.mode === "antigravity"
          ? "Antigravity"
          : "Codex") +
      " · " +
      e.stage,
    stageText(e),
  ]);
  for (const r of t.repairRates ?? [])
    stages.unshift([
      r.stage + " · 触发纠错",
      r.repaired +
        " / " +
        r.total +
        " 批（" +
        Math.round((100 * r.repaired) / r.total) +
        "%）",
    ]);
  if (w.paused)
    stages.unshift([
      "已暂停",
      "检查终端错误和登录状态。失败批次不会自动重试。",
    ]);
  rows("trace", stages, "尚无自动执行记录");
  rows(
    "triggers",
    t.triggers.map((f) => {
      const g = t.branches.find((x) => x.frontier === f.id);
      return [
        "第 " +
          f.revision +
          " 步 · " +
          (f.superseded_by
            ? "已替代 · 新互动已发布 · 批次 " + f.superseded_by.slice(0, 8)
            : f.status === "fired"
              ? "待处理"
              : "已处理"),
        f.note + (g ? " · 已灰 " + g.grey + "/" + g.total : ""),
      ];
    }),
    "尚无触发记录",
  );
}
if (observer)
  setInterval(async () => {
    if (busy || document.hidden) return;
    if (!current) {
      await init();
      return;
    }
    busy = true;
    try {
      await openRun(current.run);
      show("");
    } catch {
      show("观察连接中断，当前显示上次结果。请检查服务或重新打开观察链接。");
    } finally {
      busy = false;
    }
  }, 3000);

function paintAtlas(data, offset = 0) {
  const add = (root, tag, txt = "") => {
    const e = document.createElement(tag);
    e.textContent = txt;
    root.append(e);
    return e;
  };
  const fold = (root, title) => {
    const d = add(root, "details");
    add(d, "summary", title);
    return d;
  };
  const chosen = atlasQuery.startsWith("@") ? atlasQuery.slice(1) : "";
  const top = chosen.split("/")[0];
  function tab(id, name, route) {
    const b = add($(id), "button", name);
    if ((id === "shelves" ? top : chosen) === route) b.className = "picked";
    b.onclick = () => {
      atlasPage = 0;
      atlasQuery = route ? "@" + route : "";
      $("aq").value = "";
      atlasCache = "";
      refreshAtlas();
    };
  }
  $("shelves").replaceChildren();
  $("subdirs").replaceChildren();
  tab("shelves", "全部", "");
  for (const name of Object.keys(data.tree || {})) tab("shelves", name, name);
  if (top)
    for (const name of Object.keys(data.tree[top] || {}))
      tab("subdirs", name, top + "/" + name);
  $("atlasStats").textContent =
    "共 " +
    data.total +
    " 条　匹配 " +
    data.matched +
    " 条　" +
    data.coverage.map((i) => i.category + " " + i.n).join(" / ");
  $("aprev").disabled = !offset;
  $("anext").disabled = offset + 10 >= data.matched;
  $("articles").replaceChildren();
  $("traces").replaceChildren();
  for (const a of data.articles) {
    const card = add($("articles"), "section");
    add(
      card,
      "small",
      (a.path || a.category) + "　·　" + a.layer + "　·　修订 " + a.version,
    );
    add(card, "h3", a.title);
    add(card, "small", a.era + "　/　" + a.area);
    add(card, "p", a.summary);
    const d = fold(card, "阅读全文与依据");
    add(d, "p", a.body);
    add(d, "strong", "证据边界");
    add(d, "p", a.uncertain);
    if (a.gaps.length) {
      add(d, "strong", "待查");
      const ul = add(d, "ul");
      for (const q of a.gaps) add(ul, "li", q);
    }
    add(d, "small", a.id + "　关联 " + (a.links.join("、") || "暂无"));
    const ev = fold(d, "取材来源 · " + a.sources.join("、"));
    for (const [q, r] of a.input.observations) {
      add(ev, "b", q);
      add(ev, "p", r);
    }
    for (const ref of a.references)
      add(fold(ev, ref.id + " · " + ref.title), "p", ref.body);
    for (const prev of a.versions)
      add(fold(d, "旧稿 · 修订 " + prev.version), "p", prev.body);
    add(d, "button", "导出 Markdown").onclick = () => {
      const md = [
        "# " + a.title,
        [a.category, a.layer, a.area, a.era, "修订 " + a.version].join(" / "),
        a.summary,
        a.body,
        "## 证据边界",
        a.uncertain,
        "## 待查",
        ...a.gaps.map((q) => "- " + q),
        "## 来源",
        a.sources.join("、"),
        ...a.references.map((r) => r.title + " · " + r.body),
        ...a.input.observations.map((p) => p.join("　")),
      ].join("\n\n");
      const link = document.createElement("a");
      link.href = URL.createObjectURL(
        new Blob([md], { type: "text/markdown" }),
      );
      link.download = a.id + ".md";
      link.click();
      setTimeout(() => URL.revokeObjectURL(link.href), 2000);
    };
  }
  for (const t of data.tasks) {
    const d = fold(
      $("traces"),
      "第 " +
        t.seq +
        " 批 · " +
        t.status +
        "　" +
        new Date(t.at).toLocaleString(),
    );
    if (t.note) add(d, "p", t.note);
    for (const x of t.trace) {
      if (x.paths)
        add(
          d,
          "p",
          "打开目录　" + x.paths.join("、") + "　·　" + x.cards + " 张摘要卡",
        );
      if (x.tool)
        add(
          d,
          "p",
          x.tool + "　" + x.query + " → " + (x.sent.join("、") || "无返回"),
        );
      if (x.stage)
        add(
          d,
          "small",
          x.stage +
            " · " +
            x.bytes +
            " 字节 · " +
            x.tokens +
            " tokens · " +
            (x.ms / 1000).toFixed(1) +
            " 秒",
        );
      if (x.available)
        add(d, "p", "读取 " + x.read + " / " + x.available + " 个片段或条目");
      if (x.missing?.length)
        add(d, "p", "天理建议补充　" + x.missing.join(" / "));
    }
  }
}

let atlasRun = "",
  atlasPage = 0,
  atlasQuery = "",
  atlasCache = "",
  atlasSeq = 0;
async function refreshAtlas() {
  if (!observer || !atlasRun) return;
  const run = atlasRun,
    seq = ++atlasSeq;
  try {
    const { atlas } = await api({
      op: "atlas",
      run,
      query: atlasQuery,
      offset: atlasPage,
    });
    if (run !== atlasRun || seq !== atlasSeq) return;
    const key = atlasQuery + JSON.stringify(atlas);
    if (key !== atlasCache) {
      paintAtlas(atlas, atlasPage);
      atlasCache = key;
    }
  } catch {
    if (run === atlasRun) $("atlasStats").textContent = "知识库暂不可用";
  }
}
if (observer) {
  $("atlas").ontoggle = () => {
    if ($("atlas").open) refreshAtlas();
  };
  $("atlasForm").onsubmit = (e) => {
    e.preventDefault();
    atlasQuery = $("aq").value.trim();
    atlasPage = 0;
    refreshAtlas();
  };
  $("aprev").onclick = () => {
    atlasPage = Math.max(0, atlasPage - 10);
    refreshAtlas();
  };
  $("anext").onclick = () => {
    atlasPage += 10;
    refreshAtlas();
  };
}
