# Contributing & Issue Guide

Thank you for your interest in **Locus Engine (0.1 Preview)**!

We are publishing this preview specifically to gather **technical feedback, architectural critiques, failure cases, and reproducible experiments** from developers, researchers, and testers interested in autonomous AI world evolution.

## What Feedback Is Most Valuable Right Now

- **Consistency & Failure Reports**: Cases where Tianli generates contradictory facts, unreachable locations, duplicate branches, or NPC dialogue loops/false commitments.
- **Reproducible Offline Tests**: Minimal Vitest regressions (`engine/test/`) demonstrating edge cases in the ledger, rules, gate coalescing, or NPC memory isolation.
- **Cost & Model Evaluations**: Benchmarks comparing different LLM providers/models on the same `zhedu-v2` world with token/latency/quality measurements.
- **Dialogue & World-Growth Architecture Ideas**: Proposals on social practices, anti-decay world expansion, or knowledge distillation.

## Opening an Issue

When filing a bug or experiment report, please include:
1. Node.js version and OS.
2. Whether you ran **offline demo mode** (`npm run zhedu`) or **live DeepSeek mode** (and which model).
3. Exact steps to reproduce or a sanitized excerpt of the turn log (never include API keys or session tokens).

## Pull Requests & Licensing Note

- Before submitting large PRs, please open an Issue to align on scope and design invariants (especially keeping the core rules engine deterministic and zero-LLM).
- All PRs must pass:
  ```bash
  cd engine
  npm run typecheck
  npm run validate
  npm test -- --maxWorkers=3
  ```
- **Licensing**: Locus Engine 0.1 Preview is **Source-Available (Non-Commercial)**: source code is licensed under [`PolyForm-Noncommercial-1.0.0`](./LICENSE), and world/sample assets under [`CC BY-NC-SA 4.0`](./LICENSE-ASSETS). Before submitting substantial external code PRs, please open an Issue to align on scope and contributor terms.
