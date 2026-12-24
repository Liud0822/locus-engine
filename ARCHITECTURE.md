# Locus Engine — Architecture Overview

Locus separates **deterministic world state** from **probabilistic AI generation** through a strict transactional boundary:

```
Player (AI or Experimental Web/CLI)
   │  HTTP JSON (Bearer token, revision + generation lock)
   ▼
Service Layer (engine/src/alpha/service.ts)
   ├── Structured Action (MOVE / TALK / BUY / DELIVER / OBSERVE) ──► Deterministic Rules (core/) ──► SQLite Ledger
   └── Free Speech / Action (say / act)
          │
          ├── 1. Epistemic NPC Layer (npc/dialogue.ts, memory.ts, voice.ts, visits.ts)
          │      • Scoped per-NPC private memory & visits-v1
          │      • Pre-generation TurnAffordance (canSell / canReceive / localFeatures)
          │      • Constitutive FAREWELL channel + deterministic anti-stall TurnDirective
          │      • Offers (OFFER:k) require explicit player confirmation before ledger settlement
          │
          └── 2. Asynchronous Tianli Pipeline (tianli/gate.ts → worker.ts → build.ts → batch.ts)
                 • Front-desk gate: tri-state (waiting/inflight/published) + paraphrase coalescing + localFeatures guard
                 • Single-authority worker lease & digest fence
                 • Structured JSON Schema + domain validation (connectivity, uniqueness, economy balance, evidence refs)
                 • Atomic commit into SQLite ledger (world_release, local_branch, snapshot) — zero direct LLM SQL/state writes
```

## Core Design Invariants

1. **Single Authoritative Committer**: Neither NPCs nor Tianli can directly mutate coins, inventory, or history. All world changes pass through schema + domain validators and commit atomically inside SQLite transactions, preserving deterministic `ledger.replay()`.
2. **Epistemic Isolation**: Players see only their current perception, menu options, and personal notebook. NPCs see only their own `known` facts, firsthand interactions, and `affordances` — never hidden world flags, internal IDs, or other NPCs' private conversations.
3. **No Global Clock Tick**: New rules advance only explicitly causally linked state; action count or `revision` never blindly advances unrelated world state.
4. **Provider-Agnostic Adapters**: The deterministic engine requires zero LLM APIs. Live execution uses explicit provider adapters (DeepSeek HTTP is the default self-hosted path for 0.1 Preview) with hard call-count and budget caps.

For deeper wire-protocol and rule specifications, see [DATA_MODEL.md](./DATA_MODEL.md), [RULE_ENGINE.md](./RULE_ENGINE.md), and [DESIGN.md](./DESIGN.md).
