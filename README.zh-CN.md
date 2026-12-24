# Locus Engine — 0.1 Preview

**面向 AI 自主世界演化、持久化世界观续写与涌现式交互模拟的实验性引擎。**

**简体中文** | [English README](./README.md)

> **语言说明**：底层确定性规则引擎、数据契约与架构本身不绑定语种（你可以用任意语言编写世界数据）；本 0.1 Preview 内置的示例世界（`zhedu-v2` 折渡镇）、默认提示词与脱敏回放 Demo 目前为**简体中文**。

---

## 适合谁？

- **想用 AI 做世界观创作 / 长篇续写的人**：给出一个世界大纲与最小初始种子（`engine/worlds/zhedu-v2.json`），让后台世界建设者（「天理」）在确定性账本的约束下持续生长出新地点、人物、社会关系与事件线，避免传统纯对话续写常见的设定吃书与状态漂移。
- **研究 AI Agent 自由创作与持久世界模拟的人**：提供一套可本地复现的工程参考实现——**事件溯源 SQLite 账本校验**、**单 NPC 认知隔离与私有记忆**、**三态前台门禁与近义合流**、**区域抗收敛生长信号（`growthPace`）**，以及**真实全 DeepSeek 盲测的 token 与费用基线**。
- **想体验 AI 主导游戏 / 非剧本互动叙事的人**：体验一个由 AI 自主演化、而非预设分支脚本驱动的持久世界——内置无需 API Key 的离线回放 Demo、独立 CLI 与实验性网页界面。

## 核心运行闭环

```mermaid
flowchart LR
    P["玩家（AI Agent / CLI / Web UI）"] -->|"结构化行动或自由输入"| E["确定性核心引擎<br/>（SQLite 事件账本 + JSON Schema 校验）"]
    E -->|"认知隔离私有记忆 + TurnAffordance"| N["认知隔离 NPC 交互层"]
    E -->|"未解决探索线索"| G["前台分流门禁<br/>（三态近义合流 + 微物件饱和拦截）"]
    G -->|"排队建设批次"| T["异步世界建设者「天理」<br/>（结构与领域校验 + 有界修复）"]
    T -->|"校验通过的世界补丁"| E
```

---

## 版本边界、人类 UI 说明与许可证

- **实验性研究预览（不是已完成的 RPG）**：本次发布旨在分享架构设计、可复现实验与真实失败案例，不是成品商业游戏。
- **人类试玩页面为实验功能**：本仓库包含的浏览器页面（`engine/web/`）目前属于**实验功能**；0.1 Preview 的真实长局盲测主要通过 **AI 玩家直接调用引擎 HTTP 接口** 完成，**人类 UI 尚未经过充分真人体验验收**，请勿将 AI 接口盲测等同于真人游玩体验。
- **许可证（Source-Available · 非商业源码可用）**：
  - **引擎源代码**（含 `engine/src/**`、`engine/studio/**`、`engine/web/**` 以及 `demo/zhedu-replay.html` 的页面查看器代码）：[`PolyForm-Noncommercial-1.0.0`](./LICENSE)
  - **世界资产与示例数据**（`engine/worlds/**`、`engine/knowledge/**` 以及 `demo/zhedu-replay.html` 中内嵌的脱敏回放数据）：[`CC BY-NC-SA 4.0`](./LICENSE-ASSETS)
  - 欢迎个人研究、学习与非商业实验。**未经另行授权禁止用于商业用途**；如需商业授权请联系项目维护者。

---

## 0.1 Preview 包含的核心能力

1. **确定性核心引擎（`engine/src/core/`、`engine/src/storage/`）**
   - 事件溯源 SQLite 账本（`journal`、`snapshot`、确定性 `replay()`），基于 `TypeBox` + `Ajv` 的严格 JSON Schema 线协议与原子事务校验。
   - 规则引擎本身零大模型调用，仅有 2 个运行时依赖（`@sinclair/typebox`、`ajv`）。
2. **异步世界建设管线（「天理」· `engine/src/tianli/`）**
   - 前台分流门禁（`gate.ts`）：支持排队/在途/已发布三态感知、确定性近义合流（`diff.ts`）与同地点微物件饱和拦截（`localFeatures`）。
   - 原子批次领取、租约续期、结构与领域双重校验、有界纠错重试，以及区域抗收敛生长节律信号 `growthPace`（`build.ts`、`worker.ts`、`batch.ts`）。
3. **认知隔离的 NPC 交互层（`engine/src/npc/`）**
   - 单 NPC 私有记忆与交往整理（`visits-v1` + `npc_memory`）、发言前 `TurnAffordance` 能力接地（`canSell`/`canReceive`/`localFeatures`）、礼节/告别一等通道（`FAREWELL`）以及确定性反空转单轮指令（`TurnDirective`）。
4. **独立 AI 玩家接口与折渡示例世界（`engine/worlds/zhedu-v2.json`）**
   - 自包含的「折渡镇（`zhedu-v2`）」示例世界，开箱即包含首批地点、居民、交易项与探索引子。
   - 零 CLI 壳开销的 DeepSeek 直连玩家适配器（`deepseek-player.ts`），支持增量画面编码（`delta`）与有界记忆压缩。
5. **无需 API Key 的脱敏离线回放 Demo（`demo/zhedu-replay.html`）**
   - 直接用浏览器打开 [`demo/zhedu-replay.html`](./demo/zhedu-replay.html)，即可查看一局 144 次决策、6 批天理发布（含新地点 `东坑新层口` 生长）的完整脱敏过程。页面明确标注为**离线实验回放，非实时 AI 生成**。

---

## 快速开始

### 环境要求
- **Node.js 24.x**（使用内置 `node:sqlite` 与原生 TypeScript 执行）

```bash
cd engine
npm ci
npm run typecheck
npm run validate
npm test -- --maxWorkers=3
```

### 方式一：纯离线 Demo 模式（无需 API Key，0 费用）

```bash
cd engine
LOCUS_HOME=/tmp/locus-offline-demo LOCUS_OPEN=0 npm run zhedu
```
- 完全离线运行，使用固定离线建设样例，**不产生任何网络或付费 API 调用**。
- 终端会输出本地玩家链接（实验性 Web UI）与只读观察页链接。
- 也可在另一终端通过独立 CLI 交互：
  ```bash
  cd engine
  LOCUS_HOME=/tmp/locus-offline-demo npm run --silent play -- new zhedu-v2 阿禾
  LOCUS_HOME=/tmp/locus-offline-demo npm run --silent play -- list
  ```

### 方式二：全 DeepSeek 实时模式（使用您自己的 API Key）

0.1 Preview 直接读取标准环境变量 `DEEPSEEK_API_KEY`（不依赖 macOS 钥匙串或其他 CLI 账户）。**未配置 `DEEPSEEK_API_KEY` 时程序会明确报错拒绝启动付费模式，绝不静默回退到其他模型。**

**启动带调用上限与费用保护的服务：**
```bash
cd engine
export DEEPSEEK_API_KEY="你的-DeepSeek-API-Key"
LOCUS_HOME=/tmp/locus-live-ds \
LOCUS_NPC=deepseek \
LOCUS_BUILD=deepseek \
LOCUS_GATE=1 LOCUS_CONSTRUCT=1 LOCUS_DESK=1 LOCUS_WORKING_MEMORY=1 LOCUS_VISITS=1 \
LOCUS_DAILY_CNY=1 \
LOCUS_MAX_BUILD_CALLS=6 \
LOCUS_OPEN=0 \
npm start
```

**运行独立 AI 玩家盲测（默认 3 批上限，独立临时目录）：**
```bash
cd engine
export DEEPSEEK_API_KEY="你的-DeepSeek-API-Key"
LOCUS_KNOWLEDGE=0 LOCUS_VISITS=1 LOCUS_OPEN=0 \
LOCUS_BLIND_BATCHES=3 LOCUS_BLIND_BUILD_CALLS=6 \
LOCUS_BLIND_STEPS=100 LOCUS_BLIND_DECISIONS=150 \
node mac/blind.mjs --live --deepseek --long
```

---

## 真实 API 消耗与费用实测（全 DeepSeek Flash）

以下数据汇总自 **6 局真实全 DeepSeek 自主盲测**（`0clWVQ`、`XRgHHw`、`9aTugH`、`xCiCKJ`、`gYU8UQ`、`XCYV9x`；累计 502 次决策、379 次成功行动、30 批天理发布），按 DeepSeek Flash 高峰价格保守估算（未缓存输入 ¥2/百万、缓存命中 ¥0.04/百万、输出 ¥8/百万）：

### 按局与按轮平均成本

| 运行规模 | 决策数 | 成功步数 | 发布批数 | 整局估算费用（人民币 / 美元） | 单次决策均价 | 单次成功步均价 |
|---|---:|---:|---:|---:|---:|---:|
| 短局（3 批，`0clWVQ` / `XRgHHw`） | 32–43 | 21–32 | 3 | **¥0.26–0.28**（约 \$0.04） | ¥0.0062–0.0086 | ¥0.0083–0.0131 |
| 长局（6 批，`xCiCKJ` / `XCYV9x`） | 138–144 | 107–114 | 6 | **¥0.80–0.82**（约 \$0.11） | **¥0.0057–0.0058** | **¥0.0072–0.0075** |
| **6 局合并均值** | **83.7** | **63.2** | **5.0** | **¥0.54**（约 \$0.075） | **¥0.0065**（约 \$0.0009） | **¥0.0086**（约 \$0.0012） |

### 按角色单次 API 调用均耗（6 局汇总）

| 角色 | 调用次数 | 平均未缓存输入 | 平均缓存命中 | 平均输出 | 单次估算费用（人民币） |
|---|---:|---:|---:|---:|---:|
| `player`（增量画面编码） | 510 | 345 | 2,183 | 42 | ¥0.00111 |
| `npc`（相关性 / 回答 / 交往整理） | 528 | 1,060 | — | 26 | ¥0.00237 |
| `gate`（前台分流） | 76 | 707 | 517 | 34 | ¥0.00171 |
| `studio`（可选书房选读） | 30 | 802 | 0 | 8 | ¥0.00167 |
| `build`（天理主建设） | 30 | 15,728 | 0 | 1,340 | ¥0.04218 |

> *说明：以上为基于 API 回执的估算值，非账单凭证。**重要提示**：`LOCUS_DAILY_CNY` **仅限制 NPC 调用的每日估算额度，不是整局总费用硬上限**；天理建设调用由 `LOCUS_MAX_BUILD_CALLS` / `LOCUS_BLIND_BUILD_CALLS` 单独限制，自主玩家步数由 `LOCUS_BLIND_STEPS` / `LOCUS_BLIND_DECISIONS` 限制。*

---

## 更多文档

- [架构说明](./ARCHITECTURE.md)
- [已知限制](./KNOWN_LIMITATIONS.md)
- [贡献与 Issue 指南](./CONTRIBUTING.md)
- [安全与隐私边界](./SECURITY.md)
- [源代码许可证（`PolyForm-Noncommercial-1.0.0`）](./LICENSE)
- [世界资产许可证（`CC BY-NC-SA 4.0`）](./LICENSE-ASSETS)
- [第三方依赖许可证清单](./THIRD_PARTY_LICENSES.md)
- [脱敏离线回放 Demo](./demo/zhedu-replay.html)
