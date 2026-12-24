# Locus Engine — 0.1 Preview

**An experimental engine for AI-governed autonomous world evolution, persistent LLM worldbuilding, and emergent interactive simulation.**

[简体中文 README](./README.zh-CN.md) | **English**

> **Language Note**: The deterministic core engine, schemas, and architecture are language-agnostic (you can author worlds in any language). The included sample world (`zhedu-v2` / 折渡镇), built-in prompts, and recorded replay demo are currently in **Simplified Chinese**.

---

## Who Is This For?

- **AI Worldbuilders & Writers**: Start from a world outline and minimal seed (`engine/worlds/zhedu-v2.json`), and let an asynchronous AI world-builder ("Tianli" / 天理) continuously expand new locations, characters, social ties, and interactive leads — while a deterministic ledger enforces causal consistency and prevents state drift.
- **AI Agent & Autonomous Simulation Researchers**: Study a working reference implementation of **event-sourced SQLite state validation**, **epistemically isolated NPC memory**, **tri-state front-desk gating & paraphrase coalescing**, **anti-decay world growth (`growthPace`)**, and **real DeepSeek token/cost benchmarks**.
- **AI-Driven Game & Interactive Fiction Explorers**: Explore an AI-governed persistent world that grows in response to player actions rather than fixed dialogue trees — via a zero-API-key offline replay demo, standalone CLI, or experimental Web UI.

## How It Works

```mermaid
flowchart LR
    P["Player (AI Agent / CLI / Web UI)"] -->|"Structured Action or Free Input"| E["Deterministic Core Engine<br/>(SQLite Event Ledger + JSON Schema)"]
    E -->|"Scoped Private Memory + TurnAffordance"| N["Epistemically Isolated NPCs"]
    E -->|"Unresolved Leads"| G["Front-Desk Gate<br/>(Tri-State Coalescing + Saturation Guard)"]
    G -->|"Queued Construction Batch"| T["Async AI World-Builder (Tianli)<br/>(Schema + Domain Validation + Repair)"]
    T -->|"Validated World Patch"| E
```

---

## Preview Scope, UI Notice & License

- **Research Preview (Not a Finished RPG)**: Published to share architecture, reproducible experiments, and failure cases — not a polished commercial game.
- **Experimental Human Web UI**: The included browser UI (`engine/web/`) is **experimental**. Real blind tests for 0.1 Preview were run primarily via autonomous AI players calling the HTTP API directly; **do not treat AI-player API tests as human UX acceptance**.
- **Source-Available (Non-Commercial) License**:
  - **Source Code** (`engine/src/**`, `engine/studio/**`, `engine/web/**`, and the HTML/CSS/JS viewer in `demo/zhedu-replay.html`): [`PolyForm-Noncommercial-1.0.0`](./LICENSE)
  - **World Assets & Sample Data** (`engine/worlds/**`, `engine/knowledge/**`, and the embedded replay dataset in `demo/zhedu-replay.html`): [`CC BY-NC-SA 4.0`](./LICENSE-ASSETS)
  - Personal research, study, and non-commercial experimentation are permitted. **Commercial use requires a separate license** — please contact the maintainers via GitHub Issues or Discussions.

---

## What Is Included in 0.1 Preview

1. **Deterministic Core Engine (`engine/src/core/`, `engine/src/storage/`)**
   - Event-sourced SQLite ledger (`journal`, `snapshot`, deterministic `replay()`), strict JSON Schema (`TypeBox` + `Ajv`) wire contracts, and transactional state validation.
   - Zero LLM calls inside the deterministic rules engine; only two runtime dependencies (`@sinclair/typebox`, `ajv`).
2. **Asynchronous World Builder ("Tianli" · `engine/src/tianli/`)**
   - Front-desk gate (`gate.ts`) with tri-state awareness (`waiting` / `inflight` / `published`), deterministic paraphrase coalescing (`diff.ts`), and per-location micro-prop saturation (`localFeatures`).
   - Atomic batch claiming, leasing, schema + domain validation, bounded repair retries, and regional `growthPace` anti-decay signals (`build.ts`, `worker.ts`, `batch.ts`).
3. **Epistemically Scoped NPC Dialogue (`engine/src/npc/`)**
   - Per-NPC private memory (`visits-v1` + scoped `npc_memory`), pre-generation `TurnAffordance` grounding (`canSell`, `canReceive`, `localFeatures`), constitutive `FAREWELL` handling, and deterministic anti-stall `TurnDirective`.
4. **AI Player Adapter & Sample World (`engine/worlds/zhedu-v2.json`, `engine/src/alpha/`)**
   - Self-contained **Zhedu Town (`zhedu-v2`)** sample world with locations, residents, economy offers, and exploration leads.
   - Standalone DeepSeek HTTP player (`deepseek-player.ts`) with delta-view encoding (`player-view.ts`) and bounded session memory.
5. **Zero-API-Key Offline Replay Demo (`demo/zhedu-replay.html`)**
   - Open [`demo/zhedu-replay.html`](./demo/zhedu-replay.html) directly in any browser to inspect a sanitized 144-decision, 6-batch autonomous run (clearly labeled as a **recorded offline replay**, not live AI generation).

---

## Quick Start

### Prerequisites
- **Node.js 24.x** (uses built-in `node:sqlite` and native TypeScript stripping)

```bash
cd engine
npm ci
npm run typecheck
npm run validate
npm test -- --maxWorkers=3
```

### Option 1: Offline Demo Mode (Zero API Key, Zero Cost)

```bash
cd engine
LOCUS_HOME=/tmp/locus-offline-demo LOCUS_OPEN=0 npm run zhedu
```
- Runs completely offline using deterministic stub expansions and zero network calls.
- Prints local player URL (experimental Web UI) and read-only observer URL.
- You can also interact via CLI in another terminal:
  ```bash
  cd engine
  LOCUS_HOME=/tmp/locus-offline-demo npm run --silent play -- new zhedu-v2 阿禾
  LOCUS_HOME=/tmp/locus-offline-demo npm run --silent play -- list
  ```

### Option 2: Live DeepSeek Mode (Bring Your Own API Key)

Locus Preview 0.1 reads `DEEPSEEK_API_KEY` directly from standard environment variables (no OS keychain or external CLI accounts required). **If `DEEPSEEK_API_KEY` is missing, Locus refuses to start paid mode and never falls back to other providers.**

**Interactive server (with call & budget caps):**
```bash
cd engine
export DEEPSEEK_API_KEY="your-key-here"
LOCUS_HOME=/tmp/locus-live-ds \
LOCUS_NPC=deepseek \
LOCUS_BUILD=deepseek \
LOCUS_GATE=1 LOCUS_CONSTRUCT=1 LOCUS_DESK=1 LOCUS_WORKING_MEMORY=1 LOCUS_VISITS=1 \
LOCUS_DAILY_CNY=1 \
LOCUS_MAX_BUILD_CALLS=6 \
LOCUS_OPEN=0 \
npm start
```

**Autonomous AI player blind test (3-batch cap, isolated temp directory):**
```bash
cd engine
export DEEPSEEK_API_KEY="your-key-here"
LOCUS_KNOWLEDGE=0 LOCUS_VISITS=1 LOCUS_OPEN=0 \
LOCUS_BLIND_BATCHES=3 LOCUS_BLIND_BUILD_CALLS=6 \
LOCUS_BLIND_STEPS=100 LOCUS_BLIND_DECISIONS=150 \
node mac/blind.mjs --live --deepseek --long
```

---

## Real API Token & Cost Benchmarks (DeepSeek Flash)

Measured across **6 real autonomous full-DeepSeek runs** (`0clWVQ`, `XRgHHw`, `9aTugH`, `xCiCKJ`, `gYU8UQ`, `XCYV9x`; 502 total decisions, 379 successful steps, 30 published Tianli batches). Estimated conservatively at DeepSeek Flash peak rates (¥2 / 1M uncached input, ¥0.04 / 1M cached input, ¥8 / 1M output; USD ≈ ÷7.2):

### Per-Session & Per-Turn Average

| Run Profile | Decisions | Successful Steps | Batches Published | Total Cost (CNY / USD) | Avg / Decision | Avg / Successful Step |
|---|---:|---:|---:|---:|---:|---:|
| Short run (3 batches, `0clWVQ` / `XRgHHw`) | 32–43 | 21–32 | 3 | **¥0.26–0.28** (~\$0.04) | ¥0.0062–0.0086 | ¥0.0083–0.0131 |
| Long run (6 batches, `xCiCKJ` / `XCYV9x`) | 138–144 | 107–114 | 6 | **¥0.80–0.82** (~\$0.11) | **¥0.0057–0.0058** | **¥0.0072–0.0075** |
| **6-Run Pooled Average** | **83.7** | **63.2** | **5.0** | **¥0.54** (~\$0.075) | **¥0.0065** (~\$0.0009) | **¥0.0086** (~\$0.0012) |

### Per-Role Average Per API Call (Pooled)

| Role | Calls | Avg Uncached In | Avg Cached In | Avg Out | Avg Cost / Call (CNY) |
|---|---:|---:|---:|---:|---:|
| `player` (delta view) | 510 | 345 | 2,183 | 42 | ¥0.00111 |
| `npc` (relevance / reply / visits) | 528 | 1,060 | — | 26 | ¥0.00237 |
| `gate` (front desk) | 76 | 707 | 517 | 34 | ¥0.00171 |
| `studio` (optional reading select) | 30 | 802 | 0 | 8 | ¥0.00167 |
| `build` (Tianli world batch) | 30 | 15,728 | 0 | 1,340 | ¥0.04218 |

> *Note: Estimates are computed from API usage receipts and are not billing statements. **Important:** `LOCUS_DAILY_CNY` enforces an estimated daily cap on **NPC calls only** — it is **NOT** a hard cap on total run cost across all roles. Tianli construction calls are capped separately by `LOCUS_MAX_BUILD_CALLS` / `LOCUS_BLIND_BUILD_CALLS`, and autonomous player turns by `LOCUS_BLIND_STEPS` / `LOCUS_BLIND_DECISIONS`.*

---

## Documentation

- [Architecture Overview](./ARCHITECTURE.md)
- [Known Limitations](./KNOWN_LIMITATIONS.md)
- [Contributing & Issue Guide](./CONTRIBUTING.md)
- [Security & Privacy](./SECURITY.md)
- [Code License (`PolyForm-Noncommercial-1.0.0`)](./LICENSE)
- [World Assets License (`CC BY-NC-SA 4.0`)](./LICENSE-ASSETS)
- [Third-Party Licenses](./THIRD_PARTY_LICENSES.md)
- [Recorded Offline Replay Demo](./demo/zhedu-replay.html)
