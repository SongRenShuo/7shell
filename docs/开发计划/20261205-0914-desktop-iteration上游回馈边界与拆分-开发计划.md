# desktop-iteration 上游回馈边界与拆分 — 开发计划（立项）

> 2026-12-05 立项。用户口径：**「按你单独推荐来，没我的明确说明不要擅自 PR」**。
> 本计划只做**本地收口与拆分规划**，不 fetch、不 push、不建 PR、不合并；任何对外动作须用户逐次明确授权并走令牌方式（AGENTS.md 第 7、8 条）。
> 立项依据：四路并行只读调研（上游 Git 关系 / 文档资产盘点 / 编码规范一致性 / 上游适配风险），结论已于 2026-12-04 会话汇总。
> 基线：`main` = `desktop-iteration` 的 merge-base = `f6b5cd1a`（v0.7.1 同步点）；`desktop-iteration` 本地 tip `5f3b9c6a`（含 1 个未推送提交）；`origin` = `SongRenShuo/7shell`，`upstream` = `7wdn/7shell`，`upstream/main` 本地引用 `bcedbe86`（2026-11-22，已 3 天未更新）。
> 本文只写「现状事实 → 裁定 → 执行步骤 → 验收口径」，所有 hash 以 2026-12-05 本地只读核查为准。

## 一、需求拆解

| # | 需求 | 验收口径 |
|---|---|---|
| R1 | 判定 desktop-iteration 是否适合整支合入/PR 上游 | 给出明确结论与量化依据（commit / 文件 / 行数 / 文档膨胀 / 本地耦合度） |
| R2 | 划清「可回馈上游」与「必须留本地」的文件边界 | 精确到路径的清单，每条带理由；不遗漏代理资产与 VitePress 收录面 |
| R3 | 处理内部文档经 GitHub Pages 公开的潜在风险 | 给出「当前风险为零」的论证与绑定到拆分的根治方案；不孤立改 config |
| R4 | 给出回馈 upstream 的安全拆分路径 | 按主题拆 PR、先 PIP 提案、翻译英文去代理术语、CI 全绿门槛 |
| R5 | 全程零对外动作 | 无 fetch / push / PR / 建 tag / 发 release；`.local/github-token.json` 保持 ignored 且未提交 |
| 非目标 | 不重写 desktop 历史、不 cherry-pick、不直接发 PR、不孤立修改 docs 配置 | — |

## 二、现状事实（逐条带证据）

### 2.1 上游关系与体量

| 对象 | 值 | 说明 |
|---|---|---|
| origin | `SongRenShuo/7shell` | 个人 fork，可写目标 |
| upstream | `7wdn/7shell` | 上游主仓库，原作者 SevenShell contributors |
| 合并方向 | 仅 `desktop-iteration → 上游 main` | 反向无可合并内容；`upstream/main` 完全包含在 HEAD 中 |
| main...desktop-iteration | `0 498` | main 是 desktop 的祖先，无需要吸收的 main 新提交 |
| upstream/main...HEAD | 505 commit / 596 文件 / +109,066 −3,746 | 真正 PR 体量 |
| main...HEAD | 553 文件 / +102,683 −3,128 | 498 commit（含 58 merge） |
| 文件构成（553） | 代码 400（ts 191 / rs 122 / vue 74）、md 62、配置 46、二进制资源 45 | 代码约 9.1 万行新增 |

结论：**本地理论上快进式无冲突，但一次性 PR 体量超出正常 review 能力**。

### 2.2 代码规范一致性（代码本身干净）

- 核心格式/lint 配置零改动：`rustfmt.toml`、`clippy.toml`、`rust-toolchain.toml`、`.oxfmtrc.json`、`.oxlintrc.json`、`.prettierignore`、`tsconfig.base.json` 均不在 diff。
- 新增 103 个 spec；抽样 commit（如 `7268d28f`、`43a5505c`、`9141ab51`）带红/绿探针读数与 `not run` 标注，遵守度高。
- 无真实 secret、应用代码零新增 `console.log`、无新增 Rust 调试代码；`C:/Users` 5 处均为既有单测夹具，非本分支引入。
- `.gitignore` 新增 `/.local/`、`.worktrees/`、`.zcode/`、`/src-tauri/resources/desktop/*`，反而隔离了本地目录。
- 风险点（范围问题，非规范问题）：`deny.toml` 新增 3 条 advisory 忽略（RUSTSEC-2026-0545/0548/0620，带理由注释）；CodeMirror 依赖改 `^` 范围触发 LESSONS A12 双副本陷阱；CHANGELOG 为批量收口回填而非每笔；HEAD 未见完整 CI 全绿证据（A5 前科：自报全绿、合并后 fmt 红）。

### 2.3 文档资产与本地耦合

- md 变更 62 文件（A=56 / M=6 / D=0），+8,379 −9 行；md 文件数 28→84（3 倍），行数 3,922→12,292（4.1 倍），字节 ~263 KB→~1.14 MB（4.4 倍）。
- 56 个新增 md 中至少 32 个（57%）命中「车道 / 子代理 / 工作树 / 令牌 / ZCode / parallel_tasks.py」等本分支特有词汇。
- 硬编码本机路径：`AGENTS.md` 第 2 条 `python C:/Users/USER/.zcode/cli/parallel_tasks.py`、第 8 条令牌读 `.local/github-token.json` 并置空 `credential.helper`；`docs/规范/记忆精简规范.md` 指向 `~/.zcode/cli/memories/...`；开发计划/调研报告含 `F:\code\...`、`F:\tmp\tgweb`、真机 IP `103.36.220.245` 等。
- 来源外来：LESSONS / 编码与验收标准 / 经验总结均标注机制导入自 `mybatis-plus-sql-visualizer`（其源自 magpie），与上游 `CONTRIBUTING.md` 的独立实现原则有张力。
- `AGENTS.md` 为本分支新增（`f460da47`），第 9 条声明「与 CONTRIBUTING 冲突时以更严格者为准」——单方面给上游文档加覆盖层。
- 约 71 个内部中文文档（LESSONS / MEMORY / 开发流程 / 规范 / 经验总结 / 调研报告 / 开发计划 / .agents/skills）为 fork 本地协作操作系统，VitePress 导航与 sidebar 均不引用。

### 2.4 GitHub Pages 公开风险（实测更正）

- `docs/.vitepress/dist/` **已被 `.gitignore:12` 忽略、git 跟踪文件数 = 0**（立项前调研误判为「已提交」，以本计划为准）。
- `docs.yml` 触发条件：`push` 到 `main` 且 `docs/**` 或 workflow 自身变化；当前分支不触发、不 push，故**当前实际风险为零**。
- `pnpm docs:build` = `vitepress build docs`，会构建 `docs/` 下全部 md；本地 dist 实测含 **35 个**内部文档 HTML/JS 产物（LESSONS、MEMORY、开发计划、规范、调研报告、经验总结等）。
- 根治陷阱：直接加 `srcExclude` 排除内部文档，会因 `docs/architecture.md:98` 链接 `调研报告/...`、`docs/pips/PIP-0001:31` 链接 `开发计划/...` 触发 dead-link 失败（config 注释明确「无 carve-out」）。要修必须连带清洗这两个产品文档的链接。

### 2.5 敏感信息与 CI

- `.local/github-token.json` 实际存在（含 token 字段，未读值），被 `.gitignore:38:/.local/` 忽略，五个分支 `ls-tree` 均为 0 个 `.local/` 文件，从未提交。
- `.github` 相对 main 只新增 1 个文件：`desktop-smoke.yml`（55 行，手工 NSIS 冒烟构建），与代理流程无关；ISSUE_TEMPLATE / 7 个 workflow 全未改；`.github` 全文无 `C:/Users`、`parallel_tasks`、`zcode` 命中。
- `.gitattributes` 未改；`.editorconfig` 不存在。
- `git add -f` 对被忽略目录静默无效（LESSONS I32）——持续看护项，严防 `git add -A` / `add -f` 把 `.local/` 带进提交。

## 三、全局裁定（先读）

| # | 决策 | 内容 |
|---|---|---|
| D1 | 整支合并/PR | **否决**。505 commit / +10.9 万行超出 review 能力，且夹带本地协作流程 |
| D2 | 本轮对外动作 | **零**。不 fetch、不 push、不 PR、不建 tag、不发 release；全部须用户逐次授权 |
| D3 | 文档边界 | 内部协作文档与代理资产全部留本地；产品文档可考虑回馈但须去本地化 |
| D4 | docs 泄露 | 当前风险为零且修复有 dead-link 陷阱，不孤立改 config；绑定到拆分动作一并处理 |
| D5 | dist 产物 | 已被 ignore 且未跟踪，无需动作；立项前「摘掉 dist」建议作废 |
| D6 | 回馈形态 | 按 watchdog / editor / 桌面 UI 拆小 PR；规范类先翻译英文、走 `docs/pips/` 提案、与作者沟通 |
| D7 | 回馈前置 | 授权后先 `fetch upstream` 复核（现有引用停在 11-22）；PR 触发 `ci.yml` 全绿为硬门槛 |
| D8 | 链接清洗 | `architecture.md`、`PIP-0001` 对内部文档的链接改为 URL 或移除，产品文档才能独立回馈 |
| D9 | 凭据看护 | `.local/` 持续 ignored；任何推送脚本仓名写死、回显 URL、注释纯 ASCII（LESSONS I24） |

## 四、执行步骤

### Phase 0 — 边界清单落地（本轮，纯本地）

- 本文以独立 docs 提交落到 `desktop-iteration`（`git commit -F <utf8 文件>`，禁内联反引号，LESSONS I18）。提交信息示例：`docs: plan the upstream-feedback boundary and split`。
- `docs/MEMORY.md` 的「开发计划」索引补本文件入口（保持索引入口稳定）。
- 不触碰 `.github/`、config、任何代码文件。

### Phase 1 — 可回馈文档的链接清洗（需用户点头才动手）

```bash
# 仅定位，不修改
grep -n '调研报告\|开发计划\|规范/' docs/architecture.md docs/pips/PIP-0001-browser-host-embedding.md
```

- 将 `architecture.md:98`、`PIP-0001:31` 的内部文档相对链接改为 GitHub URL（指向 fork 或删链），使产品文档可独立存在。
- 清洗后跑 `pnpm docs:build` 确认无 dead-link（本地 build，不部署）。
- 本阶段产出：2 个产品文档的可回馈版本。

### Phase 2 — 拆分方案细化（纯规划，不执行）

- 按主题列 PR 候选：watchdog（PIP-0002 + 双通道实现）、editor（6 个 commit 系列）、桌面 UI（workbench / 文件面板 / 浏览器宿主）。
- 每笔 PR 列：文件路径、commit 范围、依赖顺序、CI 关卡、回滚点。
- 规范类另列：英文改写稿大纲 + `docs/pips/` 提案编号预留 + 与作者沟通提纲。

### Phase 3 — 授权后的回馈执行（门控，须逐次授权）

```bash
# 用户明确授权后
git fetch upstream --prune
git rev-list --left-right --count upstream/main...HEAD   # 复核 ahead/behind
```

- 以复核后的 ahead/behind 重算 PR 基线；按 Phase 2 拆分逐个发 PR。
- 每笔 PR 触发 `ci.yml` 全部 job（interface / rust 三平台 / guards / supply-chain），逐例口径为准（LESSONS I4）。
- 推送走 `.local/github-token.json` 令牌，命令纯 ASCII，先回显目标 URL。

### Phase 4 — 收口

- `CHANGELOG.md` `[Unreleased]` 回填（一句一条，带哈希）。
- `docs/LESSONS.md`：若出现新复发规则，按四段格式补记（规则 + hash 证据 + Seen N×）；不写流水账。
- 复盘「dist 误判」「内部文档经 Pages 公开」是否需入账本。

## 五、验证门禁与 not-run 条款

| 门禁 | 命令 | 触发条件 |
|---|---|---|
| 计划文件入库 | `git add docs/开发计划/<本文件> && git commit -F <utf8>` | Phase 0 |
| 文档链接 | `pnpm docs:build`（本地，不部署） | Phase 1 清洗后 |
| 权威全量 | `pnpm check` | 每笔 PR 推送前 |
| 版本一致 | `pnpm verify:versions` | 随全量 |
| CI | `ci.yml` 六 job | PR 触发，逐例口径为准 |
| 远端复核 | `git fetch upstream --prune` + `git rev-list --left-right --count` | 仅授权后 |

- 任何未跑项须写明 `not run` 与原因，禁止用「应该没问题」代替读数。
- 本轮 Phase 0 为纯文档提交，按 LESSONS I20 仍跑一次 `pnpm docs:build` 确认链接完整；不跑长构建（无需并行登记，因不触发吃内存命令）。

## 六、回退方案

| 场景 | 动作 |
|---|---|
| 计划文件写错 | `git commit --amend -F <修正文件>`（未推送时），或追加 docs 提交 |
| 链接清洗后 dead-link 红 | 回退该文档链接改动，保留内部文档不回馈，风险回到「零对外动作」 |
| 用户否决回馈 | 停在 Phase 1/2，全部文件留本地分支，不发任何 PR |
| 授权推送被拒 | 检查 lease / 令牌，**不改用裸 `git push`**；回到只读复核 |

## 七、验收清单

- [ ] 本计划文件已入 `docs/开发计划/` 并补入 `docs/MEMORY.md` 索引
- [ ] 「留本地 vs 可回馈」清单精确到路径、每条带理由
- [ ] docs 泄露结论以本计划实测（dist 未跟踪、CI 未触发）为准，立项前误判已更正
- [ ] 回馈方案满足：拆小 PR + 英文去代理术语 + PIP 提案 + CI 全绿门槛
- [ ] 全程零对外动作：无 fetch / push / PR / tag / release
- [ ] `.local/` 仍 ignored、未被提交；`.github` 未被代理配置污染
- [ ] 每个未执行阶段标注为「待授权」，不出现既成事实措辞

## 八、风险与对策

| # | 风险 | 对策 |
|---|---|---|
| K1 | 用户口径「不要擅自 PR」被误读为「永远不回馈」 | 所有回馈阶段标注门控；每次对外动作前单独确认 |
| K2 | 内部文档经 Pages 公开 | 当前不 push 即零风险；根治绑定到拆分（内部文档不进 main） |
| K3 | dist 误判反复出现 | 本计划以 `git ls-files` + `git check-ignore` 实测为准，覆盖立项前结论 |
| K4 | dead-link 陷阱 | 链接清洗与 `srcExclude` 同批做，先本地 `pnpm docs:build` 验证 |
| K5 | 凭据泄漏 | `.local/` 持续 ignored；禁 `add -A`/`add -f`；推送脚本仓名写死、回显 URL |
| K6 | 上游引用陈旧（11-22） | 授权后先 fetch 复核再算 PR 基线，不沿用旧引用 |
| K7 | 规范类文档被上游视为负担 | 只提取通用规则、翻译英文、去代理术语、先 PIP 提案并与作者沟通 |
