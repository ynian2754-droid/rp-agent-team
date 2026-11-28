# RP Agent Team 收敛阶段一验收报告

阶段一准备了插件 **0.8.0**、「经历」增强版 **0.3.20** 和标准版 **0.3.18**。本报告记录本地分支的实现及验证证据。Gate 1 由主代理独立验收。

## 仓库与任务

| 仓库 | 本地分支 | 起点 | 阶段一终点 |
| --- | --- | --- | --- |
| 插件 | `codex/rp-team-convergence` | `9b2c3ac3cb19d6cc33d5da5190d7d7c92dade223` | 包含本报告的 T11 提交，父提交 `f142594f2607f475bb97af4f684d4701f0c59c20` |
| 预设 | `codex/rp-team-convergence` | `af93b76788849270df2c4bf89c374a510c592298` | `1c0789d808b464b88b1d80893bf9d0ea04738194` |

在各自的链接工作树执行，保留原工作树的分支和内容。插件 T11 的完整提交标识可在插件仓库运行 `git log -1 --format=%H -- docs/convergence/stage-1-report.md` 取得。

| 任务 | 本地提交 | 结果 |
| --- | --- | --- |
| T0 | 插件 `2d97a32` | [盘点和扫描脚本](inventory.md)记录源码中的字面量、交接名、状态路径、扩展接入点及各旧键的迁移映射。 |
| T1 | 插件 `0556f25` | 将预设基线的两份文件原样存为夹具，用中性数据和模拟原生工具会话生成三组金标准。两次生成的内容一致。 |
| T2 | 插件 `8c63de8` | 九个相关模块移到扩展目录，核心经注册表接入扩展行为。 |
| T3 | 插件 `2f9986b` | `normalizeTeamConfig` 统一处理旧配置，覆盖预设导入、配置存档、运行恢复及重试、试演和预设库。已有旧版记录的身份和散列继续保留。 |
| T4 | 插件 `8e82f7f` | 扩展依据声明获取角色、交接、路径、集合、枚举和提示文案。通过改名及自定义命名空间、状态路径、集合和文案的验证。 |
| T5 | 插件 `2739044` | 实现通配选择器和类型化提交。经确认补足原生工具需要的 valueSchema 元素，用 `submitSchema` 表达工具原始入参，原回执规则继续校验上游拿到的结果。 |
| T6 | 插件 `95b23d6` | 实现判定、判定组和入站交接提示词分段，覆盖两路合并、引文、去重、部分超时和完整通过后发布。 |
| T7 | 插件 `8904ff6` | 普通等待式交接支持 `redo`，单组调卷复用执行器，候选通过后才将回执交给普通调用方。 |
| T8 | 插件 `361086b` | 删除推演多余右括号修补及流接入，建议为服务商配置 `MALFORMED_RESPONSE` 重试。 |
| T9 | 插件 `f79510f` | 增加通用交接编辑、只读扩展声明、删除清理和试演检查的生效作者提示词。中英文 locale 逐键相同。 |
| T10 | 插件 `f142594`，预设 `1c0789d` | 生成两份显式声明预设，编译各路核验提示词，按模式 ii 对照 T1 快照。 |
| T11 | 插件，含本报告 | 插件包版本和发布说明更新到 0.8.0，补齐兼容表、README 和用户手册。 |

## 验证记录

| 命令或检查 | 结果 |
| --- | --- |
| `pnpm --config.verify-deps-before-run=ignore build` | 退出 0，生成 Typert 合约并构建宿主及前端。验证使用链接工作树复用的本地依赖。 |
| `pnpm --config.verify-deps-before-run=ignore test` | **437 项通过，0 项失败**。基线 392，加 49 项，T8 登记删除 4 项。 |
| `node ../../presets/tools/validate-situated-life.mjs .` | **37 passed, 0 failed**。 |
| `node ../../presets/lived-history/build.mjs .` | T0–T2 通过，T3–T9 按计划由旧配置金标准取代，从 T10 恢复。最终连续生成两次，输出一致，且与预设所在提交和插件模式 ii 夹具的 Git blob 逐字节一致。 |
| `node scripts/check-convergence.mjs --expect-zero` | 退出 0，四类计数全为 0。 |
| `RP_TEAM_PRESET_SOURCE` 指向最终生成目录后运行金标准 | 模式 i、模式 ii 和改名矩阵全部通过，同时校验插件夹具与实际生成的两份预设。 |
| 中英文 locale | 各 1,132 个叶子键，包含对象节点各 1,206 个键，键集一致。 |

扫描脚本在 T0 记录 `chineseLiterals:117`、`handoffNames:28`、`coreIdentifiers:213`、`statePathsAndCollections:52`。最终输出如下。

```text
TOTAL {"chineseLiterals":0,"handoffNames":0,"coreIdentifiers":0,"statePathsAndCollections":0}
```

[T0 盘点](inventory.md)保存逐处出处与计划限定的四个豁免。扩展迁移文件提供旧协议默认值，`author-state.mjs` 和 `author-examples.mjs` 各保留原有内容，`agent-context.mjs` 仅精确豁免原交接引用示例。

## 金标准覆盖与差异

| 矩阵行 | 模式 i | 模式 ii | 启用的成员 |
| --- | --- | --- | --- |
| `standard` | 标准版 0.3.17 | 标准版 0.3.18 | 默认六人，含编年 |
| `plus-full` | 增强版 0.3.19 | 增强版 0.3.20 | 完整协作八人，含编年及事实和呈现两路核验 |
| `plus-focused` | 增强版 0.3.19 | 增强版 0.3.20 | 专注续写七人，关闭编年，开启「自主生长」与「因果生变」 |

每行运行常规裁定和开卷，捕获执笔、世事、调卷、推演、适用的核验和编年激活。快照包含原生工具名称和参数表、宿主生效提示词、模型可见上下文、实际回执、终稿与状态。中性的阅览室和工作间数据覆盖多人组、单人调卷、接力、核验退回后的重推、世事开局回卷、推演写入、编年与最终账本呈现。非法提交记录实际错误码和错误文本。快照对时间、UUID 等不稳定值做了规范化。

| 登记 | 实际结果 |
| --- | --- |
| D1 右括号修补移除 | T8 删除插件侧流修补，改由服务商策略按 `MALFORMED_RESPONSE` 重试。已登记以下四项测试移除。受影响的故障注入场景不在三组基准快照中。 |
| D2 模式 ii 的提示词空行 | 三行实际均为 **0**。 |
| D3 工具参数表键顺序 | 三行实际均为 **0**。 |
| D4 改名 | 三行将成员 ID 和交接 ID 统一换成别名。还原别名后与基准深比较一致。 |

模式 i 的三份输出与 T1 快照一致。T1 创建的快照和旧预设夹具始终用 Git blob 对比，未重新生成或改写。以下 SHA-256 按提交 `0556f25` 中的原始文件字节计算。

| 文件 | 字节数 | SHA-256 |
| --- | ---: | --- |
| `tests/golden/lived-history/standard.json` | 319882 | `1eba6f06d259c6bf8f811e719d91d1eefe4b4b75eec210112963ee6429df5aca` |
| `tests/golden/lived-history/plus-full.json` | 379228 | `f314d54289e94e588de494e4b509c1e974542bac1d3ed6a3ded1a6c4bc29030b` |
| `tests/golden/lived-history/plus-focused.json` | 351503 | `5fa39d9b6d84a01f94c6853e96393244a00c42b9b0b76ad3510094464d4ff36f` |
| `tests/fixtures/presets/lived-history.rp-team.json` | 148724 | `9a33d9573533ce36316f99488ecb3a90bcecde630a6d0458d52da6b160723305` |
| `tests/fixtures/presets/lived-history-plus.rp-team.json` | 207727 | `2ff24d1dda044d4f29a445b369e38e557859d2e7416f332687c2ee444ea457a3` |

最终生成的标准版 SHA-256 为 `2911f6ab5e40ce177913e5468dfe95aabe91b26ee8a556647899d535cef944df`，增强版为 `e6da2128e956fff1a2f720118c85abfdd4fcb71a0c95d027341c2de223c38f14`。这两份新产物位于模式 ii 的独立夹具子目录，Windows 检出时的物理 CRLF 转换与提示词正文中的换行分开检查。

### T8 删除的四项测试

以下测试原位于 `tests/simulation-transaction.test.mjs`。

1. `simulation repair accepts a single extra right brace only after strict payload validation`
2. `simulation stream repairs both canonical and delta-only tool blocks with no changes to other blocks`
3. `simulation stream leaves truncated and non-simulation tool arguments to the native executor`
4. `native malformed-response finish is repaired only when it identifies the single buffered simulator tool and arguments`

原 `native ground choice schema and wire repair are scoped to the same enum` 的枚举约束继续由 `native ground choice schema accepts only the current enum` 覆盖，旧流修补断言随 T8 删除。

## 修改范围与验证边界

插件改动集中在宿主、共享规范与迁移、作者编辑与检查界面、中英文 locale、测试和阶段文档。预设仓库修改生成器、两份「经历」配置及四份说明，`situated-life` 和 `local-aliveness` 的配置未改。

运行构建时，Windows 链接工作树可能把五份生成的 `lib/typert.*` 文件写成 LF。确认 Git 内容无差后，仅还原这五份文件的检出状态。两份 locale 保持检出 CRLF，构建没有把 `dist/`、`DSHbundle/`、`host-patch/` 或 ElecKoi 源码纳入提交。

试演检查的提示词面板展示按参数和入站交接渲染后的作者提示词。实际激活所带的上下文、宿主追加指令和旧扩展的运行时分段由宿主生成。原生工具和状态提交在离线模拟会话中验证。未运行 `pnpm pack:dshbundle`，未推送，未启动 ElecKoi，未调用真实模型或读写真实聊天及 `output/profiles/**`。

## 文件差异清单

以下统计可在两个工作树分别重跑。

```powershell
git diff --stat 9b2c3ac..HEAD
git -C ../../presets diff --stat af93b76..HEAD
```

### 插件仓库

```text
 CHANGELOG.md                                                           |    9 +
 COMPATIBILITY.md                                                       |    6 +-
 README.md                                                              |   12 +-
 docs/convergence/inventory.md                                          |  570 +++
 docs/convergence/stage-1-report.md                                     |  197 +
 docs/install-guide.zh-CN.md                                            |   22 +-
 docs/user-manual.zh-CN.md                                              |   38 +-
 locale/en.json                                                         |   37 +
 locale/zh.json                                                         |   37 +
 package.json                                                           |    2 +-
 scripts/check-convergence.mjs                                          |   94 +
 src/client/author-model.js                                             |   25 +-
 src/client/author-pages.jsx                                            |   25 +-
 src/client/draft-state.js                                              |   21 +-
 src/client/editor-model.js                                             |   24 +-
 src/client/handoff-editor.jsx                                          |  220 +-
 src/client/members.jsx                                                 |   26 +-
 src/client/team-page.jsx                                               |   14 +-
 src/client/workspace.jsx                                               |   16 +-
 src/host/agent-context.mjs                                             |  160 +-
 src/host/communication.mjs                                             |  314 +-
 src/host/extensions/index.mjs                                          |    7 +
 src/host/extensions/lived-history/activation-context.mjs               |  132 +
 src/host/extensions/lived-history/activation-tools.mjs                 |   79 +
 src/host/extensions/lived-history/handoff-hooks.mjs                    |   70 +
 src/host/{ => extensions/lived-history}/lived-history-chronicle.mjs    |  132 +-
 src/host/extensions/lived-history/lived-history-clerk-turn.mjs         |   73 +
 src/host/{ => extensions/lived-history}/lived-history-pack.mjs         |  131 +-
 src/host/{ => extensions/lived-history}/lived-history-publication.mjs  |  116 +-
 src/host/{ => extensions/lived-history}/lived-history-review.mjs       |   93 +-
 src/host/{ => extensions/lived-history}/lived-history-sim-evidence.mjs |   19 +-
 src/host/extensions/lived-history/lived-history-simulation.mjs         |   64 +
 src/host/{ => extensions/lived-history}/lived-history-world-turn.mjs   |  167 +-
 src/host/{ => extensions/lived-history}/lived-history-world.mjs        |   76 +-
 src/host/extensions/lived-history/runtime-hooks.mjs                    |  302 ++
 src/host/handoff-redo.mjs                                              |   55 +
 src/host/lived-history-clerk-turn.mjs                                  |   77 -
 src/host/lived-history-simulation.mjs                                  |  158 -
 src/host/memory-tools.mjs                                              |    5 +-
 src/host/preset-library.mjs                                            |   51 +-
 src/host/runtime.mjs                                                   |  311 +-
 src/host/team-tools.mjs                                                |   75 +-
 src/host/trials.mjs                                                    |    2 +-
 src/host/verdicts.mjs                                                  |   65 +
 src/shared/components.mjs                                              |   48 +-
 src/shared/extensions/lived-history.mjs                                |  494 +++
 src/shared/handoff-prompt.mjs                                          |   11 +
 src/shared/migrations/lived-history-flags.mjs                          |  361 ++
 src/shared/schema.mjs                                                  |  276 +-
 src/shared/value-schema.mjs                                            |  132 +-
 test/author-model.test.mjs                                             |  118 +-
 tests/fixtures/lived-history-golden-operations.mjs                     |  162 +
 tests/fixtures/native-turn.mjs                                         |  540 +++
 tests/fixtures/presets/0.8.0/lived-history-plus.rp-team.json           | 4650 ++++++++++++++++++++++++
 tests/fixtures/presets/0.8.0/lived-history.rp-team.json                | 3749 +++++++++++++++++++
 tests/fixtures/presets/lived-history-plus.rp-team.json                 | 3787 +++++++++++++++++++
 tests/fixtures/presets/lived-history.rp-team.json                      | 2963 +++++++++++++++
 tests/golden/lived-history/plus-focused.json                           | 6133 +++++++++++++++++++++++++++++++
 tests/golden/lived-history/plus-full.json                              | 7060 ++++++++++++++++++++++++++++++++++++
 tests/golden/lived-history/standard.json                               | 6118 +++++++++++++++++++++++++++++++
 tests/host-runtime.integration.test.mjs                                |  535 +--
 tests/lived-history-chronicle.test.mjs                                 |    2 +-
 tests/lived-history-clerk-turn.test.mjs                                |    2 +-
 tests/lived-history-golden.test.mjs                                    |  615 ++++
 tests/lived-history-migration.test.mjs                                 |  323 ++
 tests/lived-history-pack.test.mjs                                      |    8 +-
 tests/lived-history-publication.test.mjs                               |    2 +-
 tests/lived-history-review.test.mjs                                    |    2 +-
 tests/lived-history-sim-evidence.test.mjs                              |    2 +-
 tests/lived-history-world-turn.test.mjs                                |    2 +-
 tests/redo-handoffs.test.mjs                                           |  203 ++
 tests/simulation-transaction.test.mjs                                  |   83 +-
 tests/submit-selectors.test.mjs                                        |  208 ++
 tests/verdict-handoffs.test.mjs                                        |  275 ++
 74 files changed, 40993 insertions(+), 2000 deletions(-)
```

### 预设仓库

```text
 CHANGELOG.zh-CN.md              |   10 +-
 LIVED_HISTORY.zh-CN.md          |   28 ++-
 LIVED_HISTORY_DESIGN.zh-CN.md   |    6 +-
 README.md                       |    4 +-
 lived-history-plus.rp-team.json | 1017 +++++++++++++++++++++++++++++++++++++++++++++++++++++++++++++++++++++------
 lived-history.rp-team.json      |  832 +++++++++++++++++++++++++++++++++++++++++++++++++++++++++++--
 lived-history/build.mjs         |  130 ++++++++--
 7 files changed, 1890 insertions(+), 137 deletions(-)
```
