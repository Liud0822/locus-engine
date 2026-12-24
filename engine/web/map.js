const esc = (s) =>
  String(s)
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;");
export function drawMap({ places, roads, people, trail }) {
  const pos = new Map(),
    edges = new Set(),
    layers = [];
  const queue = [trail[0]];
  for (let i = 0; i < queue.length; i++) {
    const id = queue[i];
    for (const [a, b] of roads) {
      const next = a === id ? b : b === id ? a : null;
      if (next && !queue.includes(next)) queue.push(next);
    }
  }
  const depth = new Map([[trail[0], 0]]);
  for (const id of queue)
    for (const [a, b] of roads) {
      const next = a === id ? b : b === id ? a : null;
      if (next && !depth.has(next)) depth.set(next, depth.get(id) + 1);
    }
  for (const p of places) (layers[depth.get(p.id) ?? 0] ??= []).push(p);
  const count = (p) => people.filter((n) => n.at === p.id);
  const size = (p) => Math.max(1, count(p).length) * 104;
  const heights = layers.map((l) => l.reduce((h, p) => h + size(p), 0));
  const height = Math.max(120, ...heights) + 16;
  layers.forEach((layer, i) => {
    let y = (height - heights[i]) / 2;
    for (const p of layer) {
      pos.set(p.id, [i * 168 + 36, y + size(p) / 2]);
      y += size(p);
    }
  });
  let lines = "",
    nodes = "";
  const edge = (a, b) => JSON.stringify([a, b].sort());
  const walked = new Set(trail.slice(1).map((id, i) => edge(id, trail[i])));
  for (const [a, b] of roads) {
    const k = edge(a, b);
    if (edges.has(k) || !pos.has(a) || !pos.has(b)) continue;
    edges.add(k);
    const [x, y] = pos.get(a),
      [u, v] = pos.get(b);
    const path =
      x === u
        ? "Q" + (x - 52) + " " + (y + v) / 2
        : "C" + (x + u) / 2 + " " + y + " " + (x + u) / 2 + " " + v;
    lines +=
      '<path d="M' +
      x +
      " " +
      y +
      path +
      " " +
      u +
      " " +
      v +
      '" fill="none" stroke="' +
      (walked.has(k) ? "#198276" : "#c9d2d1") +
      '" stroke-width="' +
      (walked.has(k) ? 3 : 1.6) +
      '"/>';
  }
  // Bound the drawing by its outer labels, including a last layer without NPCs.
  let left = Infinity,
    right = -Infinity;
  function label(x, y, t, color = "#243e44") {
    const radius = Math.max(
      16,
      Array.from(String(t)).reduce(
        (n, c) => n + (c.charCodeAt(0) < 128 ? 3.6 : 6),
        4,
      ),
    );
    left = Math.min(left, x - radius);
    right = Math.max(right, x + radius);
    return (
      '<text x="' +
      x +
      '" y="' +
      y +
      '" fill="' +
      color +
      '" stroke="#f7faf8" stroke-width="4" paint-order="stroke">' +
      esc(t) +
      "</text>"
    );
  }
  for (const p of places) {
    const [x, y] = pos.get(p.id);
    nodes +=
      '<rect x="' +
      (x - 11) +
      '" y="' +
      (y - 11) +
      '" width="22" height="22" rx="3" fill="' +
      (p.visited ? "#116c63" : "#ccd6d5") +
      '" stroke="' +
      (p.current ? "#df842d" : "white") +
      '" stroke-width="4"/>' +
      label(x, y + 30, p.name);
    if (p.current) nodes += label(x, y - 21, "当前位置", "#985121");
    const npcs = count(p);
    npcs.forEach((n, i) => {
      const u = x + 80,
        v = y + (i - (npcs.length - 1) / 2) * 92 - 28;
      lines +=
        '<line x1="' +
        x +
        '" y1="' +
        y +
        '" x2="' +
        u +
        '" y2="' +
        v +
        '" stroke="#839b9a" stroke-dasharray="3 3"/>';
      nodes +=
        '<circle cx="' +
        u +
        '" cy="' +
        v +
        '" r="10" fill="' +
        (n.met ? "#3876b0" : "#ccd6d5") +
        '"/>' +
        label(u, v + 25, n.name) +
        label(
          u,
          v + 41,
          n.total
            ? n.done +
                "/" +
                n.total +
                " · " +
                Math.round((100 * n.done) / n.total) +
                "%"
            : "—",
          "#526b71",
        );
    });
  }
  if (!places.length) return "";
  const width = Math.max(320, right - left + 24);
  const origin = (left + right - width) / 2;
  return (
    '<svg xmlns="http://www.w3.org/2000/svg" width="' +
    width * 1.5 +
    '" height="' +
    height * 1.5 +
    '" viewBox="' +
    origin +
    " 0 " +
    width +
    " " +
    height +
    '" preserveAspectRatio="xMidYMid meet" role="img" aria-label="地点与人物探索进度" font-family="system-ui" font-size="12" text-anchor="middle"><rect x="' +
    origin +
    '" width="100%" height="100%" fill="#f7faf8"/>' +
    lines +
    nodes +
    "</svg>"
  );
}
