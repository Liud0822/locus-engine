const $ = (id) => document.getElementById(id),
  token = location.hash.slice(1) || sessionStorage.getItem("studio");
if (token) {
  sessionStorage.setItem("studio", token);
  history.replaceState(null, "", "/");
}
const kinds = {
  draft: "天理稿",
  author: "作者稿",
  source: "素材",
  baseline: "创作基线",
  proposal: "作者提案",
  conflict: "待合并",
  accept: "审定稿",
  reject: "未采用",
  defer: "暂存",
  memory: "变迁记忆",
  guide: "作者指导",
};
let book = localStorage.getItem("studio-book") || "折渡",
  state,
  cur,
  base,
  editBase,
  source = "",
  sourceRefs = [],
  locked = false,
  edits = false;
const status = (s) => ($("status").textContent = s);
const put = (id, s) => ($(id).textContent = s);
const by = (id) => state.rows.find((r) => r.id === Number(id));
const date = (r) =>
  new Date(r.created).toLocaleString("zh-CN", {
    month: "numeric",
    day: "numeric",
    hour: "2-digit",
    minute: "2-digit",
  });
const desc = (r) => "#" + r.id + " · " + kinds[r.kind];
const rows = (entry) => state.rows.filter((r) => r.entry === entry);
const latest = (e) => rows(e).find((r) => r.kind === "accept") || rows(e)[0];
function tag(el, t, s) {
  const n = document.createElement(t);
  n.textContent = s;
  el.append(n);
  return n;
}
async function api(path, data) {
  const r = await fetch("/" + path, {
    method: "POST",
    headers: {
      Authorization: "Bearer " + token,
      "Content-Type": "application/json",
    },
    body: JSON.stringify(data),
  });
  const out = await r.json();
  if (!r.ok) throw Error(out.error);
  return out;
}
async function job(fn, msg = "") {
  if (locked) return;
  locked = true;
  status(msg);
  const parts = document.querySelectorAll("main,header");
  parts.forEach((x) => (x.inert = true));
  try {
    await fn();
    if ($("status").textContent === msg) status("");
  } catch (e) {
    status(e.message);
  } finally {
    locked = false;
    parts.forEach((x) => (x.inert = false));
  }
}
const guideDirty = () =>
  state && $("guide").value !== (state.guide?.body || "");
function leave() {
  if ((edits || guideDirty()) && !confirm("有尚未保存的文字，离开当前编辑吗？"))
    return false;
  edits = false;
  return true;
}
window.onbeforeunload = (e) => {
  if (edits || locked || guideDirty()) {
    e.preventDefault();
    e.returnValue = true;
  }
};
for (const id of ["edit", "name", "change", "reason", "topic"])
  $(id).oninput = () => (edits = true);
function tab(key) {
  for (const [a, b] of Object.entries({
    write: "compose",
    read: "reader",
    revise: "editor",
    compare: "comparison",
  })) {
    $(a).classList.toggle("on", key === a);
    $(b).hidden = key !== a;
  }
}
function button(el, r, name, sub) {
  const b = tag(el, "button", name);
  b.className = "item" + (cur?.id === r.id ? " selected" : "");
  tag(b, "small", sub);
  b.onclick = () => {
    if (leave()) openRow(r);
  };
}
function directory() {
  const q = $("query").value.trim().toLowerCase(),
    el = $("list");
  el.replaceChildren();
  const done = new Set();
  for (const r of state.rows) {
    if (r.entry.startsWith("@") && !q) continue;
    const category = $("category").value;
    if (
      category &&
      !(category === "works"
        ? !["baseline", "proposal", "source"].includes(r.kind)
        : r.kind === category)
    )
      continue;
    if (
      q &&
      ![r.title, r.kind, kinds[r.kind], r.body, r.note, "#" + r.id, r.source]
        .join(" ")
        .toLowerCase()
        .includes(q)
    )
      continue;
    if (!q && done.has(r.entry)) continue;
    done.add(r.entry);
    const focus = q || category ? r : latest(r.entry);
    button(
      el,
      focus,
      focus.title,
      desc(focus) + (focus.id !== r.id ? " · 有其他版本" : ""),
    );
  }
  if (!done.size)
    tag(
      el,
      "small",
      q ? "没有匹配的版本。" : "新稿和素材会按世界线保存在这里。",
    );
}
function trail() {
  const el = $("history");
  el.replaceChildren();
  for (const r of cur ? rows(cur.entry) : state.rows.slice(0, 12))
    button(el, r, desc(r), date(r) + (r.parent ? " · 基于 #" + r.parent : ""));
  if (!el.children.length)
    tag(el, "small", "保存第一份稿件后，可在这里追溯改动。");
}
async function load() {
  state = await api("state", { book });
  $("book").replaceChildren(
    ...[...new Set([book, ...state.books.map((x) => x.book)])].map(
      (t) => new Option(t, t),
    ),
  );
  localStorage.setItem("studio-book", book);
  put(
    "mem",
    state.memory?.body ||
      "尚无记忆。创作时会一起更新，也可以保存作者意见后单独整理。",
  );
  put(
    "badge",
    state.dirty ? "待更新" : state.memory ? "#" + state.memory.id : "初始",
  );
  $("guide").value = state.guide?.body || "";
  directory();
  trail();
}
function compose(r = null) {
  base = r;
  cur = r;
  tab("write");
  directory();
  trail();
  $("topic").value = "";
  put(
    "context",
    r
      ? "以《" + r.title + "》的 #" + r.id + " 为基础。"
      : "可以直接创作，也可以选择下方已有稿件。",
  );
  const el = $("refs");
  el.replaceChildren();
  for (const a of state.rows) {
    if (
      a.entry.startsWith("@") ||
      ["reject", "defer"].includes(a.kind) ||
      a.id === r?.id
    )
      continue;
    const label = tag(el, "label", ""),
      c = tag(label, "input", "");
    c.type = "checkbox";
    c.value = a.id;
    tag(label, "span", desc(a) + "　" + a.title);
  }
  if (!el.children.length) tag(el, "small", "暂无其他稿件，可以从一句话开始。");
}
function openRow(r) {
  if (!r) return compose();
  cur = r;
  tab("read");
  directory();
  trail();
  put("title", r.title);
  put(
    "meta",
    [
      desc(r),
      date(r),
      r.model,
      r.elapsed ? Math.round(r.elapsed / 100) / 10 + " 秒" : "",
      r.usage ? r.usage + " tokens" : "",
    ]
      .filter(Boolean)
      .join("　"),
  );
  put("paper", r.body);
  put("details", [r.note, r.source].filter(Boolean).join("\n"));
  const ref = Array.from(new Set([r.parent, ...JSON.parse(r.refs)])).filter(
    Boolean,
  );
  for (const id of ref) {
    const b = tag($("details"), "button", "↗ #" + id);
    b.title = by(id)?.title || "";
    b.onclick = () => {
      if (leave()) openRow(by(id));
    };
  }
  $("reason").value = "";
  $("review").hidden = r.entry.startsWith("@") || r.kind === "baseline";
  $("follow").hidden =
    r.entry.startsWith("@") || ["reject", "defer"].includes(r.kind);
}
function editor(r = null, material = null) {
  if (r?.entry.startsWith("@"))
    return status("作者指导请在右侧编辑，变迁记忆由天理更新。");
  editBase = r;
  cur = r;
  sourceRefs = (material?.refs || []).filter((id) =>
    ["baseline", "accept"].includes(by(id)?.kind),
  );
  source = material?.source || "";
  tab("revise");
  directory();
  trail();
  put("edithead", r ? "作者修订" : material ? "录入试玩素材" : "作者自写");
  put("basis", r ? "基于 " + desc(r) + "，原稿会保留。" : source);
  $("name").value =
    r?.title || (material ? "试玩建设 · " + source.slice(-8) : "");
  $("edit").value = r?.body || material?.body || "";
  $("change").value = "";
  $("issource").checked = !!material;
  $("issource").disabled = !!r;
  put("save", material ? "保存素材" : "保存作者稿");
}
function compare() {
  if (!cur) return status("请先选择一篇稿件。");
  tab("compare");
  for (const id of ["from", "to"])
    $(id).replaceChildren(
      ...rows(cur.entry).map((r) => new Option(desc(r), r.id)),
    );
  $("to").value = cur.id;
  $("from").value = cur.parent || rows(cur.entry)[1]?.id || cur.id;
  diff();
}
function diff() {
  const a = by($("from").value).body.split(/\n+/),
    b = by($("to").value).body.split(/\n+/),
    el = $("diff");
  el.replaceChildren();
  const common = new Map();
  for (const s of a) common.set(s, (common.get(s) || 0) + 1);
  for (const s of b) if (common.get(s)) common.set(s, common.get(s) - 1);
  if (a.join("\n") === b.join("\n")) tag(el, "small", "正文相同");
  for (const s of a)
    if (common.get(s) > 0) {
      tag(el, "del", "− " + s);
      common.set(s, common.get(s) - 1);
    }
  const counts = new Map();
  for (const s of a) counts.set(s, (counts.get(s) || 0) + 1);
  for (const s of b) {
    const present = counts.get(s) > 0;
    tag(el, present ? "p" : "ins", (present ? "" : "+ ") + s);
    if (present) counts.set(s, counts.get(s) - 1);
  }
}
function submit(kind, r, body, note = "", title = "", refs = []) {
  if (
    kind === "guide" &&
    edits &&
    !confirm("保存指导会离开当前稿件，放弃尚未保存的文字吗？")
  )
    return;
  if (kind !== "guide" && guideDirty()) {
    status("请先保存作者指导，或还原指导文字。");
    return;
  }
  const data = {
    book,
    kind,
    parent: r?.id || 0,
    entry: r?.entry || "",
    title: title || r?.title || kind,
    body,
    note,
    refs,
    source: kind === "source" ? source : "",
    base: state.head,
    model: $("model").value,
    autoRead: kind === "draft" && $("autoRead").checked,
    request: crypto.randomUUID(),
  };
  job(
    async () => {
      const out = await api("submit", data);
      edits = false;
      await load();
      openRow(by(out.ids[0]));
      status(
        by(out.ids[0]).kind === "conflict"
          ? "生成时已有新修订，迟到草稿已另存。"
          : "已保存 · " + out.ids.map((n) => "#" + n).join(" / "),
      );
    },
    ["draft", "memory"].includes(kind) ? "天理正在写作，请稍候…" : "保存中…",
  );
}
$("generate").onclick = () =>
  submit(
    "draft",
    base,
    $("topic").value,
    "",
    "",
    Array.from(document.querySelectorAll("#refs input:checked"), (x) =>
      Number(x.value),
    ),
  );
$("guideSave").onclick = () => submit("guide", null, $("guide").value);
$("refresh").onclick = () => {
  if (leave()) submit("memory", null, "");
};
$("versions").onclick = () => {
  if (state.memory && leave()) openRow(state.memory);
};
$("save").onclick = () =>
  submit(
    $("issource").checked ? "source" : "author",
    editBase,
    $("edit").value,
    $("change").value,
    $("name").value,
    $("issource").checked ? sourceRefs : [],
  );
$("issource").onchange = () =>
  put("save", $("issource").checked ? "保存素材" : "保存作者稿");
for (const k of ["accept", "reject", "defer"])
  $(k).onclick = () => submit(k, cur, cur.body, $("reason").value);
$("from").onchange = $("to").onchange = diff;
$("compare").onclick = () => {
  if (leave()) compare();
};
$("query").oninput = directory;
$("category").onchange = directory;
$("read").onclick = () => {
  if (leave()) openRow(cur || state.rows[0]);
};
$("write").onclick = $("new").onclick = () => {
  if (leave()) compose();
};
$("manual").onclick = () => {
  if (leave()) editor();
};
$("revise").onclick = $("alter").onclick = () => {
  if (leave()) editor(cur);
};
$("follow").onclick = () => {
  if (leave()) compose(cur);
};
$("download").onclick = () => {
  const a = document.createElement("a");
  a.download = cur.title + "-" + cur.id + ".md";
  a.href = URL.createObjectURL(new Blob([cur.body], { type: "text/markdown" }));
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 2000);
};
function change(v) {
  if (!v || !leave()) {
    $("book").value = book;
    return;
  }
  job(async () => {
    book = v;
    cur = null;
    $("query").value = "";
    $("sources").replaceChildren();
    $("origin").value = "";
    $("includeIntent").checked = false;
    await load();
    compose();
  });
}
$("add").onclick = () => change(prompt("新世界线名称")?.trim());
$("book").onchange = (e) => change(e.target.value);
$("includeIntent").onchange = $("origin").oninput = () =>
  $("sources").replaceChildren();
$("load").onclick = () =>
  job(async () => {
    const list = await api("materials", {
      book,
      run: $("origin").value.trim(),
      includeIntent: $("includeIntent").checked,
    });
    const el = $("sources");
    el.replaceChildren();
    for (const r of list) {
      const b = tag(
        el,
        "button",
        (r.refs?.length ? "参考 #" + r.refs.join(" #") + " · " : "") +
          r.body.slice(0, 40) +
          "…",
      );
      b.className = "item";
      b.onclick = () => {
        if (leave()) editor(null, r);
      };
    }
    if (!list.length) put("sources", "尚无已发布的建设。");
  });
job(async () => {
  await load();
  const latestWork = state.rows.find((r) => !r.entry.startsWith("@"));
  if (latestWork?.kind === "draft") openRow(latestWork);
  else compose();
});
