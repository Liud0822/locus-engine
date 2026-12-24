import { DatabaseSync } from "node:sqlite";
import { existsSync, readdirSync, statSync } from "node:fs";
import { basename, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { reviewQueue } from "../src/tianli/reading-review.ts";

export type AggregatedTopic = {
  book: string;
  topic: string;
  kind: "核查" | "选题" | "跨局交汇" | "线索";
  readyForStudio: boolean;
  runs: string[];
  sources: string[];
  quotes: string[];
  reasons: string[];
  uses: string[];
  files: string[];
};

const norm = (s: string) =>
  s
    .normalize("NFKC")
    .replace(/[\p{P}\s]/gu, "")
    .toLowerCase();

function findRunFiles(inputs: string[]): { run: string; file: string }[] {
  const found: { run: string; file: string }[] = [];
  for (const raw of inputs) {
    const p = resolve(raw);
    if (!existsSync(p)) continue;
    if (statSync(p).isFile() && p.endsWith(".sqlite")) {
      found.push({ run: basename(resolve(p, "..")), file: p });
      continue;
    }
    const runsDir = existsSync(join(p, "runs")) ? join(p, "runs") : p;
    for (const entry of readdirSync(runsDir)) {
      const f = join(runsDir, entry, "game.sqlite");
      if (existsSync(f)) found.push({ run: entry, file: f });
    }
  }
  return found;
}

export function aggregateReviews(inputs: string[]) {
  const runs = findRunFiles(inputs);
  const byKey = new Map<
    string,
    {
      book: string;
      topic: string;
      hasCheck: boolean;
      hasTopic: boolean;
      runs: Set<string>;
      sources: Set<string>;
      quotes: Set<string>;
      reasons: Set<string>;
      uses: Set<string>;
      files: Set<string>;
    }
  >();

  let scannedRuns = 0;
  let totalScreened = 0;
  for (const { run, file } of runs) {
    let db: DatabaseSync | undefined;
    try {
      db = new DatabaseSync(file, { readOnly: true, timeout: 1500 });
      const hasLog = db
        .prepare(
          "SELECT 1 FROM sqlite_master WHERE type='table' AND name='build_log'",
        )
        .get();
      if (!hasLog) continue;
      scannedRuns++;
      const q = reviewQueue(db);
      totalScreened += q.screened;
      for (const group of [...q.pending, ...q.watch]) {
        for (const item of group.items) {
          const key = JSON.stringify([item.book, norm(group.topic)]);
          const cur = byKey.get(key) ?? {
            book: item.book,
            topic: group.topic,
            hasCheck: false,
            hasTopic: false,
            runs: new Set<string>(),
            sources: new Set<string>(),
            quotes: new Set<string>(),
            reasons: new Set<string>(),
            uses: new Set<string>(),
            files: new Set<string>(),
          };
          if (item.kind === "核查" || group.kind === "核查")
            cur.hasCheck = true;
          if (item.kind === "选题" || group.kind === "选题")
            cur.hasTopic = true;
          cur.runs.add(run);
          if (item.source) cur.sources.add(item.source);
          if (item.quote) cur.quotes.add(item.quote);
          if (item.reason) cur.reasons.add(item.reason);
          for (const u of item.uses) cur.uses.add(u);
          cur.files.add(file);
          byKey.set(key, cur);
        }
      }
    } catch {
      // skip unreadable sqlite
    } finally {
      db?.close();
    }
  }

  const topics: AggregatedTopic[] = [...byKey.values()]
    .map((v) => {
      const multiEvidence = v.runs.size >= 2 || v.sources.size >= 2;
      const kind: AggregatedTopic["kind"] = v.hasCheck
        ? "核查"
        : v.hasTopic
          ? "选题"
          : multiEvidence
            ? "跨局交汇"
            : "线索";
      const readyForStudio = kind !== "线索";
      return {
        book: v.book,
        topic: v.topic,
        kind,
        readyForStudio,
        runs: [...v.runs],
        sources: [...v.sources],
        quotes: [...v.quotes],
        reasons: [...v.reasons],
        uses: [...v.uses],
        files: [...v.files],
      };
    })
    .sort(
      (a, b) =>
        Number(b.readyForStudio) - Number(a.readyForStudio) ||
        b.runs.length - a.runs.length,
    );

  return {
    scannedRuns,
    totalScreened,
    ready: topics.filter((t) => t.readyForStudio),
    watch: topics.filter((t) => !t.readyForStudio),
  };
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const args = process.argv.slice(2);
  if (!args.length) {
    console.error("用法: node studio/aggregate.ts <盲测目录或game.sqlite...>");
    process.exit(1);
  }
  const res = aggregateReviews(args);
  console.log(JSON.stringify(res, null, 2));
}
