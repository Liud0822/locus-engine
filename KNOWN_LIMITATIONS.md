# Known Limitations (0.1 Preview)

Locus 0.1 Preview is an **early research preview** focused on validating the core autonomous world-evolution engine. Please be aware of the following limitations:

1. **Experimental Human Web UI**:
   - Real multi-batch blind tests were primarily driven by autonomous AI players (`deepseek-player.ts`) calling the HTTP API directly.
   - The browser UI (`engine/web/`) has only undergone basic functional smoke testing and **has not been validated for polished human gameplay UX**.
2. **Single-Player, Single-SQLite Instance Scope**:
   - Each game run is isolated in its own SQLite file with serialized `BEGIN IMMEDIATE` transactions. Multi-player concurrent sessions and distributed OCC are not part of 0.1 Preview.
3. **Small-Model (DeepSeek Flash) World-Building Tradeoffs**:
   - With `deepseek-v4-flash` (thinking disabled), Tianli reliably passes schema/domain validation at very low cost (~¥0.04/batch), but tends to favor local interactive branches and features unless the player reaches clear geographic or institutional frontiers (`growthPace` + `localFeatures` mitigate this, as demonstrated in `demo/zhedu-replay.html`, but stronger reasoning models still produce richer institutional lore).
4. **Save Compatibility**:
   - Saves are pinned to exact engine release/commit identifiers. Upgrading across preview versions requires starting a fresh isolated `LOCUS_HOME` directory rather than migrating old SQLite saves.
5. **Sample World Only**:
   - 0.1 Preview includes the self-contained **Zhedu Town (`zhedu-v2`)** sample world and minimal test worlds (`v1`–`v3`, `zhedu-v1`). Full private world-building lore drafts and author studio databases are intentionally excluded from the public preview.
6. **Optional Studio Module (`engine/studio/`)**:
   - The local Studio tool (`engine/studio/`) is included as an experimental authoring utility; without private lore documents, `studio/seed.ts` runs as a no-op until you import your own run SQLite files.
