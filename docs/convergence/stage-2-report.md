# RP Agent Team 收敛阶段二验收报告

阶段二准备了插件 **0.9.0**、「经历」增强版 **0.3.21** 和标准版 **0.3.19**。本报告记录本地分支的验证证据，供主代理独立审阅 Gate 2。Gate 1 已由主代理在阶段一终点验收，Gate 2a 已由主代理验收设计提交 `7fa644e6b815628cec8494470d2bda2dba21f294`。 [阶段一报告](stage-1-report.md) · [阶段二设计](stage-2-design.md)

## 仓库和提交

| 仓库 | 原始基线 | 阶段一终点暨阶段二基线 | 阶段二终点 |
| --- | --- | --- | --- |
| 插件 | `9b2c3ac3cb19d6cc33d5da5190d7d7c92dade223` | `f1ebff61fec379d85227f105d2178df1e2878042` | S2-T9 提交 `e8b4e419e96ef7ffb4a9aad5df319e74d6d88e29` 及 Gate 2 换行修正 |
| 预设 | `af93b76788849270df2c4bf89c374a510c592298` | `1c0789d808b464b88b1d80893bf9d0ea04738194` | `181b6a0635e7d509adddb22029435a1d116b6667` |

实现使用两个仓库各自的 `codex/rp-team-convergence` 链接工作树。插件最终提交可用 `git log -1 --format=%H -- docs/convergence/stage-2-report.md` 查看。

| 任务 | 本地提交 | 结果 |
| --- | --- | --- |
| S2-T0 | 插件 `7fa644e` | 记录 K1–K5 字段、错误契约、作者检查覆盖、无扩展示例设计与残留开放条件，由主代理验收 Gate 2a 后开始实现。 |
| S2-T1 | 插件 `60944c4` | K5 原生提交可声明版本化写入和按序追加。宿主生成记录 ID、解析 `$local` 并原子暂存。通过复核的重做候选才落入状态事务。 |
| S2-T2 | 插件 `cd1838f` | K1 支持姓名/结构知情列表、条件感知、一致视图、个人状态筛选及按固定人名、当前角色或入站请求选择主体。 |
| S2-T3 | 插件 `40d80df` | K2 绑定真实请求里的材料目录，生成并还原 `G…` 编号，检查人物、同源与不同时间规则，由宿主生成下游预检。 |
| S2-T4 | 插件 `21ac58b` | K3 用实际终稿与当前送审证据结算本轮新增账本项。保留追加者权限与叶级版本，和发布共用提交事务。 |
| S2-T5 | 插件 `dea307d` | K4 冻结获准的已发布助理原文，宿主核对出处、填入逐字引文、按字段查重，并在同一候选状态检查归档。 |
| S2-T6 | 插件 `ba9c5b6` | 加入社区阅览室示例及离线集成测试。执笔、归档员和核验员在同一轮实际调用 K1–K5。 |
| S2-T7 | 插件 `a41d3ac` | 加入中英文编辑表单、确定性依赖清理和离线检查。检查页显示真实权限投影和宿主生成的编号，并允许选交接样本。 |
| S2-T8 | 插件 `f0dcb1f`，预设 `181b6a0` | 生成两份 0.9 预设，将 K1–K4 声明实际接到既有扩展路线。K5 接收扩展转换后的原生旧入参，保留原生工具参数。新增 0.9 模式 ii 夹具和声明改值验证。 |
| S2-T9 | 插件 `e8b4e41` | 包版本及发布说明更新到 0.9.0，更新兼容表、简介、安装说明和用户手册，汇总验收证据。 |

## 验收证据

| 检查 | 结果 |
| --- | --- |
| `pnpm --config.verify-deps-before-run=ignore build` | 宿主、前端及 Typert 合约构建通过。本地依赖由链接工作树复用。 |
| `pnpm --config.verify-deps-before-run=ignore test` | **470 项通过，0 项失败**。阶段一终点 437 项，阶段二新增 33 项。初始基线 392 项，唯一的 4 项测试删除在阶段一 T8。 |
| `node ../../presets/tools/validate-situated-life.mjs .` | **37 passed, 0 failed**。 |
| `node ../../presets/lived-history/build.mjs .` | 连续生成两次结果一致。两份文件与对应预设提交、插件模式 ii 夹具的原始 Git blob 完全一致。 |
| `node scripts/check-convergence.mjs --expect-zero` | 四类计数均为 0，退出码 0。 |
| 中英文 locale | 各 **1253 个叶子键**，计入对象节点各 **1330 个键**。逐键差集为空，工作树物理换行均为 CRLF。 |

```text
TOTAL {"chineseLiterals":0,"handoffNames":0,"coreIdentifiers":0,"statePathsAndCollections":0}
```

四个精确豁免沿用 [T0 盘点](inventory.md)。阶段二的宿主接线通过既有扩展注册表。S2-T8 在两份实际生成的配置上发现三条声明必须接入旧原生路线，因而补齐 K1 装包、K2 模拟入参和 K3 旧账本的调用。编年原生的出处配置绑定需读取 `submitSchema.properties.data.properties` 中的 `{state,events}`。这些接线在计划第 5 节允许的 `src/host/**` 和 `src/shared/**` 中完成。旧配置信息仍可用，新的生成文件去掉由通用声明替代的 `groundRefs`、`groundChoices` 和 `writerPresentation` 扩展选项。修改真实 0.9 夹具上的知情方式、历史依据阈值和呈现候选条件时，原生运行结果随声明改变。主代理还独立验证了编年原生路线采纳声明中的 `maxOps`。

### 示例与作者检查

[社区阅览室示例](../../examples/knowledge-ledger-minimal.json)由完整预设导入，不依赖 `extensions` 或指定模型。持久化与普通导出往返保持一致。一轮合成原生激活通过实际工具、发布和提交回执验证以下结果。

| 功能 | 同一轮的验证证据 |
| --- | --- |
| K1 | 执笔用固定角色组，归档员从 `collect` 入站数据取得同组主体。两人得到相同的授权记录。组员的私密项、已完成项及知情不一致的记录均被过滤。 |
| K2 | 归档员从实际原生参数枚举中选 `G1`、`G2`。回执恢复 `older-a` 和 `older-b`。把第二条换成同一时点的证据会被拒绝。 |
| K3 | 核验退回第二条引文，终稿只保留第一条。发布回执提交后，新增的两条账本项分别为已呈现和未呈现。 |
| K4 | 宿主从已发布原文填入两条逐字摘录。覆盖摘要有效且旧记录符合条件时，该旧记录从原物理位置归档。 |
| K5 | 过期叶版本使整批失败，暂存不变。通过的批次追加顺序稳定，`$local` 在回执和 `/notes/latest` 恢复成同一个实际 ID，并与正文一起提交。 |

队伍级知识范围和呈现规则、成员的知情主体及通用交接/独立提交表单经过导入、普通编辑、保存和重载验证。删除资源与成员时清理能确定的依赖，编辑器给需重新指定的字段保留诊断。组件导出选择了含 `scoped_records` 的成员时，会得到 `RP_TEAM_COMPONENT_INVALID` 并提示导出完整队伍预设。队伍级知识和集合声明通过完整预设携带。

「试演 → 检查」展示基于已保存状态与权限投影的知情记录和依据目录，也保留已有的生效作者提示词。选择配置好的入站交接并提供本地 JSON 样本时，由宿主按现有投影及校验解析。缺少动态样本或许可材料时给出未解析原因。未保存的暂存状态无法进入检查，运行时追加的完整指导与旧扩展分段仍由实际激活提供。界面用前端构建、表单交互探针和离线宿主测试验证。

### 金标准与原始文件

| 矩阵行 | 模式 i，旧文件经迁移 | 模式 ii，插件 0.8 产物 | 模式 ii，插件 0.9 产物 |
| --- | --- | --- | --- |
| `standard` | 标准版 0.3.17，一致 | 标准版 0.3.18，D2 0，D3 0 | 标准版 0.3.19，D2 0，D3 0 |
| `plus-full` | 增强版 0.3.19，完整协作一致 | 增强版 0.3.20，D2 0，D3 0 | 增强版 0.3.21，D2 0，D3 0 |
| `plus-focused` | 增强版 0.3.19，专注续写及两项剧情选项一致 | 增强版 0.3.20，D2 0，D3 0 | 增强版 0.3.21，D2 0，D3 0 |

D2 只允许提示词空行差异，D3 只允许参数对象键顺序差异。两套生成版本分别用 `RP_TEAM_PRESET_SOURCE` 和 `RP_TEAM_PRESET_SOURCE_09` 比对实际 0.8 归档来源与 0.9 构建来源。D4 改名矩阵在还原成员与交接 ID 后全量一致。模式 i 和 ii 均比较宿主激活提示词、模型可见上下文、实际参数、回执、错误文案、终稿及状态。所有 T1 快照、旧预设夹具和 0.8 产物夹具保留原始 Git 字节。

D1 沿用阶段一 T8 的右括号修补移除登记。以下四项均原位于 `tests/simulation-transaction.test.mjs`。

1. `simulation repair accepts a single extra right brace only after strict payload validation`
2. `simulation stream repairs both canonical and delta-only tool blocks with no changes to other blocks`
3. `simulation stream leaves truncated and non-simulation tool arguments to the native executor`
4. `native malformed-response finish is repaired only when it identifies the single buffered simulator tool and arguments`

| 原始文件 | 原始字节数 | SHA-256 |
| --- | ---: | --- |
| `tests/golden/lived-history/standard.json` | 319882 | `1eba6f06d259c6bf8f811e719d91d1eefe4b4b75eec210112963ee6429df5aca` |
| `tests/golden/lived-history/plus-full.json` | 379228 | `f314d54289e94e588de494e4b509c1e974542bac1d3ed6a3ded1a6c4bc29030b` |
| `tests/golden/lived-history/plus-focused.json` | 351503 | `5fa39d9b6d84a01f94c6853e96393244a00c42b9b0b76ad3510094464d4ff36f` |
| `tests/fixtures/presets/lived-history.rp-team.json` | 148724 | `9a33d9573533ce36316f99488ecb3a90bcecde630a6d0458d52da6b160723305` |
| `tests/fixtures/presets/lived-history-plus.rp-team.json` | 207727 | `2ff24d1dda044d4f29a445b369e38e557859d2e7416f332687c2ee444ea457a3` |

| 模式 ii 产物 | SHA-256 | 0.9 夹具与预设共用的 Git blob |
| --- | --- | --- |
| 0.8 标准版 0.3.18 | `2911f6ab5e40ce177913e5468dfe95aabe91b26ee8a556647899d535cef944df` | 不适用 |
| 0.8 增强版 0.3.20 | `e6da2128e956fff1a2f720118c85abfdd4fcb71a0c95d027341c2de223c38f14` | 不适用 |
| 0.9 标准版 0.3.19 | `a2822764896f1ced5d3bb5bd3b641c6d6073ee32165790febd75df7b060f173b` | `fa7944959eaa949fbbfd7dda620a4bad006d7adb` |
| 0.9 增强版 0.3.21 | `f714f84486c025d7468e0fdce82df900c0ab31d8ec9c14fda8c4e7547ebbc209` | `838346edbdf60a5eaebb42504f7ccefd66852692` |

## 扩展余留与开放条件

| 保留在「经历」扩展中的部分 | 保留原因 | 另一个预设满足什么条件才考虑开放 |
| --- | --- | --- |
| `rp_team_world_start`、`rp_team_world_submit`、开卷刺激和幕外目标、`[[world:*]]` | 世事专用的事实裁定、初始材料、幕外时钟以及现有工具与提示词协议。版本校验和暂存使用 K5。 | 第二套预设需要同样的开局/回卷约束，并以独立原生工具和状态事务用例证明同一合同可复用。 |
| 调卷分组、用户亲口发言例外、材料包构造与组间接力 | K1 提供知情过滤，K2 提供依据目录与检查。谁分到一组、哪些材料按时序送达和如何接力仍依据这份预设的规则。 | 第二套预设提供实际分组和接力案例，并证明通用知情来源及普通交接仍不足以表达同一个装包合同。 |
| 单组调卷的工具外壳、自动交回、原生推演的 `stateOps` 与复用 `typedSimulation` | 重做执行和事务写入由通用功能完成。原生外壳决定模型可见的专用入参、分组权限和回执格式。 | 第二套预设需要相同的单组调卷调用、回执及写入归属，且能与普通 `redo` 和 K5 做确定性对照。 |
| 独立事实前提检查、跨世事及送审关联、正文编号片段、幕外记账 | K2/K3 完成证据核验及状态结算。事实材料选择、正文段落的编号及幕外特例仍和这份预设的叙事协议有关。 | 第二套预设提供同形态的事实、草稿和发布关联，并证明编号、降级及暗线处理可用同一套外壳表达。 |
| 编年业务、`chronicleProvenance` 专用上下文、旧 `{state,events}` 入参、文案和 `$event` | K4/K5 处理原文出处、归档和事务。开卷、周期激活、旧工具与故事笔记约束仍依照编年自己的协议。 | 第二套预设需要相同类型的编年业务、历史来源和生命周期，并验证旧入参迁移、开卷和回执可复用。 |
| 历史配置键、旧提示词分段、旧路线、恢复与重试适配 | 已保存的队伍和运行记录还需解析，旧别名和可见输出仍由冻结夹具验证。 | 先有确实需要共享此兼容合同的第二套预设和公开迁移样本，再评估是否抽取对应适配。 |

## 文件范围与交付边界

| 比较范围 | 文件数 | 增加行 | 删除行 |
| --- | ---: | ---: | ---: |
| 插件阶段二 `f1ebff6..HEAD` | 60 | 15399 | 508 |
| 插件两阶段 `9b2c3ac..HEAD` | 100 | 56269 | 2385 |
| 预设阶段二 `1c0789d..181b6a0` | 7 | 578 | 33 |
| 预设两阶段 `af93b76..181b6a0` | 7 | 2436 | 138 |

插件仅修改计划允许的宿主、共享规范、编辑器和检查页、双语 locale、合成测试、示例、版本及文档。预设仓库仅修改 `lived-history/build.mjs`、两份「经历」JSON、README、更新说明及两份「经历」文档。`situated-life`、`local-aliveness`、预算默认、ElecKoi 源码和宿主补丁均保持原样。逐文件统计可在插件工作树重新运行。

```powershell
git diff --numstat f1ebff6..HEAD
git -C ../../presets diff --numstat 1c0789d..181b6a0
```

构建产生的五份 `lib/typert.*` 物理换行改动先与 Git 内容核对，再仅还原检出状态。`dist/` 和 `DSHbundle/` 未纳入提交。验证使用中性合成状态、模拟原生工具、模拟发布回执及离线作者检查。工作没有启动电子爱、运行真实试演或模型、读取真实聊天或 `output/profiles/**`、制作 `.dshbundle` 或推送。Gate 2 的结论由主代理另行记录。
