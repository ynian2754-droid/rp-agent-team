# RP Agent Team 收敛盘点（T0）

插件基线 `9b2c3ac3cb19d6cc33d5da5190d7d7c92dade223`（0.7.19）。预设基线 `af93b76788849270df2c4bf89c374a510c592298`（增强版 0.3.19、标准版 0.3.17）。下文位置以插件基线为准。T0 只记录依赖和数据契约。

## 核心接入点及钩子归属

| 调用点 | 当前行为 | 隔离边界 |
|---|---|---|
| `src/shared/schema.mjs:460–503,540–560,729–777` | 识别旧交接选项，规范化旧成员开关和阶段，给预设计算最低插件版本 | 扩展配置规范化、保有旧版本检测。核心继续处理 `autoPublish`、`memoryAppend`、引用、回执和并发 |
| `src/shared/components.mjs:2,182`、`src/host/preset-library.mjs:4,138–150` | 组件导出和可移植预设各自重复计算扩展最低插件版本 | 与 `exportPreset` 共享版本计算入口。各入口保有当前快照的版本优先序 |
| `src/host/runtime.mjs:232–246` | 在选中的推演激活上修正多余右括号后交给原生工具解析，记录修补证据 | 注册表提供流转换，T8 移除 |
| `src/host/runtime.mjs:433–445`、`:1968–2002` | 执笔意外结束时查找当前稿，补交核验并向该执行回传修改或降级说明。专用激活仅暴露提交类工具 | 结束回调判定与稿件恢复，保有现行调用时机 |
| `src/host/runtime.mjs:688–706,1260–1316,1374` | 交接前构建材料包；激活时读取编年阶段和公开摘录源；把扩展模式传给待启动成员 | 预处理出站数据及激活模式，核心仍管理成员生命周期 |
| `src/host/runtime.mjs:1703–1717` | 按选中的实际推演结果追加材料包日志 | 交回后的扩展写入制作，核心仍负责通用暂存 |
| `src/host/runtime.mjs:1719–1755` | 决定本次扩展工具、G 编号参数表、是否隐藏普通工具。将三个扩展工具绑定到当前执行 | 扩展工具注册和工具可用性策略 |
| `src/host/runtime.mjs:1757–1818` | 世事开始、重用失败裁定已记刺激、并行准备幕外事实与查调卷、回卷写入 | 扩展执行三个阶段的判断和目标构造，核心只负责统一交接、写入和持久化 |
| `src/host/runtime.mjs:1820–1842` | 单人调卷自动请求、取通过结果的暂存写入、代该成员交回 | 单人调卷事务，T7 将重试与重推交给通用执行器 |
| `src/host/runtime.mjs:1884–1924` | 校验核验回执、解编呈现凭据、绑定事件候选；推演依据还原和 `stateOps`，编年批量 | 扩展提交预检、提交数据处理、写目标。核心仍走通用权限、CAS 和完成逻辑 |
| `src/host/runtime.mjs:2004–2049,2059–2064,2090,2105` | 双路核验和合并判定、维护世界裁定候选、正文拒绝原句和发布账本 | 核验分组与发布前后钩子，通用 `autoPublish` 和正文事务保持原入口 |
| `src/host/agent-context.mjs:92–135` | 只给核验当前交接、按核验路裁剪数据、附授权事实及独立前提和可见线索、生成旧版呈现编号 | 增补和裁剪核验上下文 |
| `src/host/agent-context.mjs:137–184` | 选择推演材料、准备调卷状态、取世界简况、提供编年上下文 | 增补扩展上下文，保持原类别/插入顺序和字段的发放权限 |
| `src/host/agent-context.mjs:186–220` | 替换世事和核验提示词分段，叠加专用工具说明 | 扩展提示词解析和工具指导，维持回执示例与工具描述字面值 |
| `src/host/communication.mjs:9–22,107–168,634–653` | 确认双路配对、同源裁定和稿件、并发等待、合并及排序去重 | 旧核验配对、判定合并，T6 替换为通用 `group` |
| `src/host/communication.mjs:181–274,308–313,365–370,403,519–534` | 核验预检与请求投影、传递回执上下文和呈现信息、定位本轮裁定用的调卷、消费合并结果 | 扩展交接请求和结果补充，旁路通用复用、引用和发布许可 |
| `src/host/team-tools.mjs:26–81,105–113` | 推演、编年、正文核验专用参数表，注册并分派 `rp_team_world_start`、`rp_team_world_submit`、`rp_team_clerk_single_group` | 保留工具名、参数形状、描述、注册顺序和提前退出条件，T5 才迁移静态参数表 |
| `src/host/memory-tools.mjs:6–8,51–56` | 世事裁定激活禁止通过普通记忆工具向事件集合追加用户刺激 | 调用扩展写入校验，依据声明的事件集合路径识别目标 |
| `src/host/request-persistence.mjs:88–99`、`src/host/runtime.mjs:3044` | 保存、还原 `publicationReview` 等现行回执元数据 | 记录现行通道。通用持久化完全转交元数据即可，无需令持久层加载扩展 |

迁移入口统一在 `normalizeTeamConfig`。存档配置、运行配置快照、试演、预设库与预设导入均经过该入口。T2 保留原始配置输出和原版本判定，T3 才切换规范化结果。

## 旧成员开关与阶段映射

`normalizeAgentExecution` 有 19 个布尔键。`memoryAppend` 本来就是通用项，另外 18 个键属于扩展，其中 17 个使用 `livedHistory` 前缀。两份现行预设合计使用 17 个布尔键，包括 `memoryAppend`，其余两个旧变体保留迁移语义。下面的选项位于 `execution.extension.options`，省略值沿用原行为。

| 原键 | 角色 | 新选项或通用位置 |
|---|---|---|
| `memoryAppend` | 任意 | `execution.memoryAppend` 原位保留 |
| `livedHistoryWorldTurn` | `adjudicator` | `turnTools` |
| `livedHistorySingleGroup` | `clerk` | `singleGroup`，T7 使用交接 `redo` |
| `recoverSkippedDraftReview` | `writer` | `recoverDraftReview` |
| `livedHistoryGroundRefs` | `simulator` | `groundRefs` |
| `livedHistoryFocusedWorld` | `adjudicator` | `focused` |
| `livedHistoryDirectDraftReview` | `reviewer` | `directDraftReview`，T6 迁出判定并保留旧工具适配 |
| `livedHistoryTypedSimulation` | `simulator` | `typedSimulation`，T5 迁出工具静态参数表 |
| `livedHistoryDialoguePremises` | `reviewer` | `dialoguePremises` |
| `livedHistorySceneCues` | `adjudicator` | `sceneCues` |
| `livedHistoryPreparedWorldClose` | `adjudicator` | `preparedWorldClose` |
| `livedHistoryReviewPresentation` | `reviewer` | `reviewPresentation`（legacy） |
| `livedHistoryGroundChoices` | `simulator` | `groundChoices` |
| `livedHistoryPassageChoices` | `reviewer` | `passageChoices`（legacy） |
| `livedHistoryIndependentPremises` | `reviewer` | `independentPremises` |
| `livedHistoryWriterPresentation` | `writer` | `writerPresentation` |
| `livedHistoryParallelDraftReview` | `writer` | `parallelDraftReview`，T6 迁为同源的两条交接共用 `group` |
| `livedHistoryDraftFactLane` | `reviewer` | `draftFactLane`，T6 迁出材料投影 |
| `livedHistoryDraftPresentationLane` | `reviewer` | `draftPresentationLane`，T6 迁出材料投影 |
| `livedHistoryPhase: world` | `adjudicator` | 角色本身启用 `world_facts` 和为调卷预读 ACL |
| `livedHistoryPhase: chronicle` | `chronicler` | `legacyChronicle`，保留旧激活和原提交形状 |
| `livedHistoryPhase: chronicleProvenance` | `chronicler` | `chronicleProvenance`，保留出处验证和开卷分流。T5 迁出静态参数表 |

### 交接拓扑和旧语法

| 旧交接 | `extensionRole` | 基线依赖的方向和区分 |
|---|---|---|
| `ask-world` | `adjudicate` | `writer` → `adjudicator` 唯一的正式裁定。正文核验、补交和呈现凭据沿同一执行的世界回执定位 |
| `ask-file` | `file` | `adjudicator` → `clerk`，须为可等待的调卷终结回执。可以从失败裁定复用旧请求中已登记的用户刺激 |
| `ask-sim-1` / `ask-sim-2` | `simulate` | `clerk` → `simulator`。两条 `simulation` / `materialPack` 终结交接都保留，目标 `options.slot` 分别为 `1` / `2`。角色和槽位由迁移建立。单人调卷取槽位 `1`，同一调卷成员不能有重复槽位 |
| `check-sim` | `simulationReview` | `clerk` → `reviewer`，可选，至多一条。有则为 terminal await with references，即原 `compactReview: simulation` / `scopedReview` 行为 |
| `check-draft` / `check-draft-presentation` | `draftReview` | `writer` → `reviewer`。单路旧配置保留，两路时由 `draftFactLane` / `draftPresentationLane` 判定唯一角色，事实路为主路，保有 `autoPublish` 的通用配置。事实核验成员也可接收 `simulationReview` |

`tick-world` 是普通通知，沿用通用行为。旧 `[[world:focused]]` / `[[world:other]]` 仍由扩展选择。`[[review:*]]`、`[[review-lane:*]]`、`[[review-setting:*]]`、`[[review-premises:*]]`、`[[review-presentation:*]]` 继续由 legacy 处理，T6 之后由新预设使用 `[[for-handoff:…]]`。`$event` 保留原临时键语义。预设和运行记录兼容以旧行为覆盖项为准，迁移时不可通过成员显示名来推断角色。

## 队伍声明的命名空间和路径

`namespace` 的旧默认值为 `shared`。`paths` 键按下表固定。`events`、`hidden` 的声明用于按命名空间与路径查找已声明的记忆集合，允许修改集合的配置 id。材料包和回执里的 `events`、`hidden` 字段名仍是当前扩展协议的数据键。推演 `stateOps.area` 中的 `selves` 和 `memories` 是数据键，转成写目标时使用 `paths` 的值。世事写入校验按路径边界比较 `/canon/world`、`/situations`、`/story/settings-log`。发布账本候选须位于 `events` 路径的一层数字索引。

| 键 | 旧默认路径 |
|---|---|
| `world` | `/canon/world` |
| `events` | `/canon/events` |
| `hidden` | `/canon/hidden` |
| `situations` | `/situations` |
| `selves` | `/selves` |
| `memories` | `/memories` |
| `practices` | `/practices` |
| `readings` | `/readings` |
| `storyNotes` | `/story/notes` |
| `direction` | `/story/direction` |
| `packs` | `/story/packs` |
| `settingsLog` | `/story/settings-log` |

## `vocab` 键表

下表一项对应一个键和旧字面值。枚举校验以对应的声明路径和 `valueSchema` 为准。`worldMode.adjudicate` 与 `eventSource.adjudication` 虽同为「裁定」，属于不同的数据字段。材料包的输出标签与知识判定相关，保持原值。本表涵盖宿主实际使用的词表。

| 分组 | 键和值 |
|---|---|
| `perception` | `firsthand` 亲历、`witnessed` 目击、`hearsay` 听说、`perceptible` 可察觉、`unknown` 不知 |
| `shown` | `presented` 已呈现、`trace` 仅痕迹、`unshown` 未呈现、`pending` 待呈现 |
| `eventSource` | `user` 用户、`adjudication` 裁定、`userSpecified` 用户指定、`offstage` 幕外、`reveal` 揭示、`supplement` 补充、`retroactive` 找补、`correction` 更正、`transcript` 正文、`overreach` 正文越权、`summary` 摘要、`opening` 开卷 |
| `eventWeight` | `ordinary` 寻常、`important` 要紧、`turning` 转折 |
| `hiddenStatus` | `hidden` 隐 |
| `worldMode` | `adjudicate` 裁定 |
| `fileMode` | `simulate` 推演、`dossier` 建档、`offstage` 幕外、`relay` 接力 |
| `stimulusTiming` | `now` 现在、`later` 稍后 |
| `fixedRef` | `scene` 此刻场面、`situation` 处境 |
| `issueKind` | `playerControl` 替用户角色写、`missingGround` 依据不在材料包、`departureGrounds` 背离缺依据、`ungroundedFact` 未确立的事 |
| `marker` | `opening` 【开卷】 |

`op` (`add`、`shown`、`archive`)、`stateOps.area`、各类字段名、内部错误码、工具名和分段标记是协议分派符号，用对应字段原值。它们不参与对用户语料枚举的校验。

## `texts` 键表

以下键以 `.` 表示嵌套。分组内每项为 `键@基线行`，行上的文字即默认值。按原代码保留空格、换行、标点和模型可见的说明。模板用简单命名占位符。复杂表达式由调用点先算出字符串传入，例如 `{notes}`、`{issues}`、`{availableKeys}`，不在模板内执行表达式。共享通用错误继续在通用代码中产生。

| 文件 | 分组和键 |
|---|---|
| `src/host/agent-context.mjs` | `guidance`: `focusContext@196`、`directDraftReview@210` (`{fields}`)、`scopedReview@212`、`focusedWorld@213`（把当前调卷 id 格式化成显示在说明里的实际 ref，旧 id 时逐字一致）、`simulation@214`、`chronicle@215`、`singleGroup@217` |
| `src/host/team-tools.mjs` | `tool`: `directReviewLead@32`、`directReviewPassages@32`、`directReviewExcerpts@33`、`directReviewVerdict@33`、`simulationSubmit@34`、`scopedReviewSubmit@35`、`chronicleSubmit@36`、`singleGroup@52`、`worldStart@61`、`backgroundEvents@66`、`backgroundPatch@67`、`worldSubmit@76`、`worldPatch@80`。`review`: `passSummary@43`、`issuesSummary@43` |
| `src/host/lived-history-world.mjs` | `tool`: `worldStartSummary@15`、`stimulusContent@17`、`fileFirst@31`、`sceneCues@42` |
| `src/host/lived-history-world-turn.mjs` | `worldError`: `needStimuliAndFile@16`、`hostFileFields@20`、`stimulusRequired@22`、`stimulusOrder@34`、`stimulusSource@39`、`backgroundShape@69`、`backgroundEvent@74`、`patchFields@94`、`patchObject@102`、`patchNowFields@104`、`patchEmptyKey@107`、`resultData@121`、`resultArrays@123`、`patchRequiresStart@124`、`resultEvent@143`、`localKey@146`、`statePath@170`、`establishedRef@181`（`{index}`、`{availableKeys}`，有可用键时追加 `availableKeys@181`）、`collectionMissing@192`、`collectionUninitialized@194`、`collectionDuplicate@206`、`stateVersion@215`、`unknownLocalKey@224`、`stateAuthority@231` |
| `src/host/lived-history-pack.mjs` | `pack`: `practiceNote@17`、`firstDossier@143`、`noSelf@272`。`packError`: `missingPacket@115`、`unknownSlot@116`、`invalidGroup@120`、`changedGroup@125`、`foreignEvidence@129`、`repeatUnknown@158`、`repeatGroup@160`、`repeatMode@161`、`invalidIndices@173`、`relaySelection@215`、`relayPeer@217`、`relaySpeaker@221`、`evidenceShape@231` |
| `src/host/lived-history-clerk-turn.mjs` | `clerk`: `defaultSummary@26`、`reviewSummary@41`、`retryFailed@57`、`reviewTimeout@62`、`redoFailed@65`、`redoReviewTimeout@67`、`redoRejected@68`、`reviewPassed@75`。`clerkError`: `invalidGroup@14`、`missingSimulation@20`、`alreadyDispatched@22` |
| `src/host/lived-history-sim-evidence.mjs` | `error`: `invalidGroundChoice@64` (`{ref}`、`{who}`) |
| `src/host/lived-history-simulation.mjs` | `tool`: `simulationDeparts@26`。`simulationError`: `invalidDeparts@42`、`incompleteSubmission@127`、`unassignedBeat@133`、`unassignedWrite@140`、`invalidStateOperation@143`。`:117–122` 是 T8 删除的原生格式错误签名 |
| `src/host/lived-history-review.mjs` | `review`: `playerControlNote@188`、`missingGroundNote@197` (`{ref}`、`{who}`)、`departureGroundsNote@208`、`simulationCorrection@218` (`{notes}`)。`reviewError`: `packBeatMismatch@80`、`missingVerdict@168`、`verdictConsistency@171`、`draftQuote@177` |
| `src/host/lived-history-publication.mjs` | `tool`: `writerPresentation@25`。`presentationError`: `missingPassageList@121`（也用在 `:134`）、`outcomeNotUnique@124`、`quoteNotVerbatim@126`、`noNumberedPassages@136`、`passageOutcomeNotUnique@140`、`invalidPassageNumber@142` |
| `src/host/lived-history-chronicle.mjs` | `tool`: `chronicleSourceId@36`、`chronicleQuote@37`、`chronicleContent@40`。`chronicleError`: `invalidSubmission@85`、`tooManyEvents@87`、`summaryFields@88`、`clockList@101`、`invalidRecord@108`、`transcriptQuote@113`、`unreadableEvents@119`、`unknownOperation@121`、`invalidKey@131`、`invalidStatus@136`、`repeatedArchive@139`、`eventsUnavailable@144`、`inactiveEvent@149`、`invalidSummary@164`、`nonSummaryCovers@170`、`duplicateTranscript@172`、`archiveConditions@186`、`inaccessibleChanges@192`、`invalidChange@196`、`unknownLocalKey@208` |
| `src/host/runtime.mjs` | `error`: `worldStartAuthority@1760`、`worldSubmitAuthority@1814`、`clerkTerminalCall@1823`、`noSimulationWrites@1834`、`simulationInactive@1903`、`simulationWriteAuthority@1911`、`chronicleWriteAuthority@1919`、`reviewIncomplete@2029`、`draftRejected@2063`。`review`: `recoverRevision@1998` (`{issues}`)、`recoverUnanswered@1999`、`recoveryReceipt@2001` |
| `src/host/memory-tools.mjs` | `error`: `registerUserStimulus@54` |
| `src/shared/schema.mjs` | `error`: `invalidLegacyPhase@548`（迁移产生的原错误） |

字符串之外，原生参数表中 `required`、`description`、`enum`、`nullable` / `oneOf`、`additionalProperties` 的有无同样影响模型可见模式。T5 逐项对照本表及源文件的形状，其中推演的 `departs` 和 `stateOps.value` 是已知需要核实的值模式落差。阶段一不通过删掉原生验收条件换取表面等价。

## 四类扫描和允许名单

运行 `node scripts/check-convergence.mjs --details` 可重建下面的逐位置盘点。坐标是源文件里的字面量、标识符或模板片段起点。计数按出现次数而非去重行数。`chineseLiterals` 包括有汉字的模板片段，不计注释。`handoffNames` 统计手写交接 id 和提示中的 id，包含两条推演路由和两条正文核验路由。`coreIdentifiers` 统计核心的扩展拼写及 `recoverSkippedDraftReview`，其中原先位于 `src/host/` 的九个文件在挪进扩展之前也属核心。`statePathsAndCollections` 匹配状态路径字面量、正则中硬编码的路径及引号内集合键；纯通用命名空间 `shared` 与外部数据字段名不由关键字判定。扩展目录仍检查汉字、交接名和路径三类。

允许名单只有四项：`src/shared/migrations/lived-history-flags.mjs`、`src/host/author-state.mjs` 的通用中文标签、`src/shared/author-examples.mjs` 的通用中文示例、`src/host/agent-context.mjs:262` 的那段交接引用示例。第四项只按完整模板片段的内容精确豁免，保留 `"ask-file#1"` 与 `"/groups"` 示例；同文件 `:213` 的专用工具说明照常计数。基线普通模式退出 0，`--expect-zero` 退出 1，T4 后才要求四类归零。

### 基线逐位置盘点

```text
src/host/agent-context.mjs {"chineseLiterals":2,"handoffNames":3,"coreIdentifiers":27,"statePathsAndCollections":0}
  2:154 coreIdentifiers "./lived-history-review.mjs"
  3:58 coreIdentifiers "./lived-history-publication.mjs"
  7:10 coreIdentifiers "createLivedHistoryPackSource"
  7:40 coreIdentifiers "primeLivedHistoryPackReaders"
  7:76 coreIdentifiers "./lived-history-pack.mjs"
  8:43 coreIdentifiers "./lived-history-sim-evidence.mjs"
  9:10 coreIdentifiers "createLivedHistoryWorldFacts"
  9:40 coreIdentifiers "focusLivedHistoryWorldContext"
  9:97 coreIdentifiers "./lived-history-world.mjs"
  107:58 coreIdentifiers "livedHistoryDialoguePremises"
  114:113 coreIdentifiers "livedHistoryIndependentPremises"
  119:139 coreIdentifiers "livedHistoryReviewPresentation"
  122:27 coreIdentifiers "livedHistoryPassageChoices"
  122:73 coreIdentifiers "livedHistoryDirectDraftReview"
  141:47 coreIdentifiers "livedHistoryGroundChoices"
  149:3 coreIdentifiers "primeLivedHistoryPackReaders"
  150:22 coreIdentifiers "createLivedHistoryWorldFacts"
  155:41 coreIdentifiers "livedHistoryFocusedWorld"
  156:27 handoffNames "ask-world"
  156:74 chineseLiterals "裁定"
  157:21 coreIdentifiers "focusLivedHistoryWorldContext"
  158:22 coreIdentifiers "createLivedHistoryPackSource"
  160:38 coreIdentifiers "livedHistoryPhase"
  161:61 chineseLiterals "【开卷】"
  191:126 coreIdentifiers "livedHistoryDirectDraftReview"
  192:92 coreIdentifiers "livedHistoryIndependentPremises"
  194:26 coreIdentifiers "livedHistoryFocusedWorld"
  208:60 coreIdentifiers "livedHistoryDirectDraftReview"
  209:36 coreIdentifiers "livedHistoryReviewPresentation"
  213:36 handoffNames "Ask-file"
  213:36 handoffNames "ask-file"
  216:24 coreIdentifiers "livedHistorySingleGroup"
src/host/communication.mjs {"chineseLiterals":0,"handoffNames":5,"coreIdentifiers":6,"statePathsAndCollections":0}
  7:35 coreIdentifiers "./lived-history-review.mjs"
  9:27 handoffNames "check-draft"
  9:42 handoffNames "check-draft-presentation"
  12:27 coreIdentifiers "livedHistoryParallelDraftReview"
  212:89 coreIdentifiers "livedHistoryWriterPresentation"
  214:55 coreIdentifiers "livedHistoryDialoguePremises"
  214:108 coreIdentifiers "livedHistoryReviewPresentation"
  215:30 coreIdentifiers "livedHistoryIndependentPremises"
  218:80 handoffNames "ask-world"
  368:30 handoffNames "ask-world"
  369:27 handoffNames "ask-file"
src/host/lived-history-chronicle.mjs {"chineseLiterals":18,"handoffNames":0,"coreIdentifiers":0,"statePathsAndCollections":12}
  6:19 statePathsAndCollections "/canon/events"
  8:29 statePathsAndCollections "/canon/world"
  8:53 statePathsAndCollections "/canon/hidden"
  9:15 statePathsAndCollections "/situations"
  9:38 statePathsAndCollections "/selves"
  9:59 statePathsAndCollections "/memories"
  9:83 statePathsAndCollections "/practices"
  10:13 statePathsAndCollections "/readings"
  10:38 statePathsAndCollections "/story/notes"
  10:65 statePathsAndCollections "/story/direction"
  11:10 statePathsAndCollections "/story/packs"
  11:39 statePathsAndCollections "/story/settings-log"
  15:34 chineseLiterals "已呈现"
  15:41 chineseLiterals "仅痕迹"
  16:32 chineseLiterals "正文"
  16:38 chineseLiterals "正文越权"
  16:46 chineseLiterals "摘要"
  35:41 chineseLiterals "已呈现"
  35:48 chineseLiterals "仅痕迹"
  45:45 chineseLiterals "寻常"
  45:51 chineseLiterals "要紧"
  45:57 chineseLiterals "转折"
  110:68 chineseLiterals "正文"
  110:74 chineseLiterals "正文越权"
  126:30 chineseLiterals "摘要"
  127:18 chineseLiterals "已呈现"
  153:112 chineseLiterals "摘要"
  154:118 chineseLiterals "摘要"
  162:28 chineseLiterals "摘要"
  185:26 chineseLiterals "转折"
src/host/lived-history-clerk-turn.mjs {"chineseLiterals":8,"handoffNames":2,"coreIdentifiers":0,"statePathsAndCollections":0}
  17:17 handoffNames "ask-sim-1"
  19:17 handoffNames "check-sim"
  26:78 chineseLiterals "调卷交回本拍材料"
  41:84 chineseLiterals "核验本组实际材料与回执"
  57:44 chineseLiterals "推演重试失败"
  62:32 chineseLiterals "核验超时"
  65:37 chineseLiterals "核验要求重推，重推失败"
  67:34 chineseLiterals "重推核验超时"
  68:47 chineseLiterals "重推未通过核验"
  75:53 chineseLiterals "已通过核验"
src/host/lived-history-pack.mjs {"chineseLiterals":16,"handoffNames":0,"coreIdentifiers":6,"statePathsAndCollections":11}
  3:38 coreIdentifiers "./lived-history-sim-evidence.mjs"
  6:17 statePathsAndCollections "/story/packs"
  8:10 statePathsAndCollections "/canon/world"
  9:11 statePathsAndCollections "/canon/events"
  10:11 statePathsAndCollections "/canon/hidden"
  11:15 statePathsAndCollections "/situations"
  12:11 statePathsAndCollections "/selves"
  13:13 statePathsAndCollections "/memories"
  14:14 statePathsAndCollections "/practices"
  17:22 chineseLiterals "这是你过去在类似处境里实际做过的事，不是你必须做的事；习惯的力量来自省力，不来自正确。"
  25:5 chineseLiterals "亲历"
  25:11 chineseLiterals "目击"
  25:17 chineseLiterals "听说"
  25:57 chineseLiterals "可察觉"
  32:17 coreIdentifiers "primeLivedHistoryPackReaders"
  33:24 coreIdentifiers "livedHistoryPhase"
  56:17 statePathsAndCollections "events"
  56:37 statePathsAndCollections "hidden"
  77:14 statePathsAndCollections "hidden"
  77:41 chineseLiterals "隐"
  81:17 coreIdentifiers "createLivedHistoryPackSource"
  114:17 coreIdentifiers "buildLivedHistoryPack"
  143:22 chineseLiterals "建档"
  143:29 chineseLiterals "写下你的第一版自述"
  143:83 chineseLiterals "现在"
  161:48 chineseLiterals "接力"
  197:55 chineseLiterals "现在"
  201:71 chineseLiterals "稍后"
  207:24 chineseLiterals "用户"
  207:73 chineseLiterals "亲历"
  207:79 chineseLiterals "目击"
  272:19 chineseLiterals "此人尚无自述"
  292:17 coreIdentifiers "livedHistoryPackLog"
src/host/lived-history-publication.mjs {"chineseLiterals":13,"handoffNames":4,"coreIdentifiers":7,"statePathsAndCollections":3}
  7:20 statePathsAndCollections "/canon/events"
  8:29 chineseLiterals "待呈现"
  8:36 chineseLiterals "已呈现"
  30:5 statePathsAndCollections "/canon/events"
  30:75 chineseLiterals "用户"
  35:110 handoffNames "ask-world"
  40:64 coreIdentifiers "livedHistoryReviewPresentation"
  41:21 coreIdentifiers "livedHistoryDirectDraftReview"
  55:42 coreIdentifiers "livedHistoryWriterPresentation"
  56:25 handoffNames "ask-world"
  62:7 chineseLiterals "用户"
  62:13 chineseLiterals "幕外"
  157:90 coreIdentifiers "livedHistoryWriterPresentation"
  158:71 handoffNames "check-draft"
  161:24 coreIdentifiers "livedHistoryReviewPresentation"
  161:74 coreIdentifiers "livedHistoryDirectDraftReview"
  164:70 handoffNames "ask-world"
  170:89 coreIdentifiers "livedHistoryPassageChoices"
  183:81 statePathsAndCollections "/canon/events"
  187:87 chineseLiterals "未确立的事"
  202:91 chineseLiterals "待呈现"
  202:99 chineseLiterals "待呈现"
  202:107 chineseLiterals "未呈现"
  203:92 chineseLiterals "幕外"
  205:31 chineseLiterals "已呈现"
  208:24 chineseLiterals "已呈现"
  208:32 chineseLiterals "仅痕迹"
src/host/lived-history-review.mjs {"chineseLiterals":17,"handoffNames":4,"coreIdentifiers":7,"statePathsAndCollections":2}
  4:43 coreIdentifiers "./lived-history-sim-evidence.mjs"
  41:63 coreIdentifiers "livedHistoryDirectDraftReview"
  42:29 handoffNames "check-draft"
  42:62 coreIdentifiers "livedHistoryDraftFactLane"
  43:29 handoffNames "check-draft-presentation"
  43:75 coreIdentifiers "livedHistoryDraftPresentationLane"
  98:85 statePathsAndCollections "events"
  109:45 coreIdentifiers "livedHistoryDialoguePremises"
  109:93 coreIdentifiers "livedHistoryIndependentPremises"
  113:23 chineseLiterals "已呈现"
  123:25 coreIdentifiers "livedHistoryIndependentPremises"
  128:85 statePathsAndCollections "events"
  137:7 chineseLiterals "正文越权"
  137:15 chineseLiterals "摘要"
  138:22 chineseLiterals "已呈现"
  138:49 chineseLiterals "开卷"
  138:73 chineseLiterals "未呈现"
  139:56 chineseLiterals "亲历"
  139:80 chineseLiterals "目击"
  153:102 handoffNames "ask-world"
  156:54 handoffNames "ask-file"
  188:22 chineseLiterals "替用户角色写"
  188:32 chineseLiterals "回执把用户角色列成了推演行动者。"
  197:48 chineseLiterals "依据不在材料包"
  197:59 chineseLiterals "依据 "
  197:68 chineseLiterals " 不在 "
  197:78 chineseLiterals " 的授权材料里。"
  208:58 chineseLiterals "背离缺依据"
  208:67 chineseLiterals "背离需要来自至少两个时期的在先记录，本轮刺激不能充作先例。"
  218:51 chineseLiterals " 只改 grounds 和依赖无效依据的部分，使用该人物材料包中的 ground_refs。"
src/host/lived-history-sim-evidence.mjs {"chineseLiterals":5,"handoffNames":0,"coreIdentifiers":0,"statePathsAndCollections":0}
  1:20 chineseLiterals "此刻场面"
  1:28 chineseLiterals "处境"
  64:64 chineseLiterals "依据选项 "
  64:82 chineseLiterals " 不在 "
  64:97 chineseLiterals " 的 ground_choices 中。请选择该人物自己的编号。"
src/host/lived-history-world-turn.mjs {"chineseLiterals":15,"handoffNames":0,"coreIdentifiers":6,"statePathsAndCollections":18}
  6:22 statePathsAndCollections "/story/settings-log"
  7:35 statePathsAndCollections "/canon/events"
  7:60 statePathsAndCollections "/canon/hidden"
  8:33 chineseLiterals "裁定"
  8:39 chineseLiterals "用户指定"
  8:47 chineseLiterals "幕外"
  8:53 chineseLiterals "揭示"
  8:59 chineseLiterals "补充"
  8:65 chineseLiterals "找补"
  8:71 chineseLiterals "更正"
  13:17 coreIdentifiers "prepareLivedHistoryWorldStart"
  25:79 statePathsAndCollections "events"
  26:74 statePathsAndCollections "events"
  27:36 coreIdentifiers "livedHistoryFocusedWorld"
  38:80 chineseLiterals "用户"
  39:15 chineseLiterals "Each stimulus needs a user event record, with source 用户"
  43:48 chineseLiterals "用户"
  51:69 chineseLiterals "推演"
  55:104 chineseLiterals "用户"
  64:17 coreIdentifiers "validateLivedHistoryWorldBackground"
  68:78 statePathsAndCollections "events"
  73:9 chineseLiterals "幕外"
  73:15 chineseLiterals "补充"
  74:13 chineseLiterals "Give each independent background event a unique key and source 幕外 or 补充"
  78:24 coreIdentifiers "prepareLivedHistoryWorldSubmission"
  85:17 coreIdentifiers "prepareLivedHistoryWorldClose"
  108:38 statePathsAndCollections "/canon/world"
  108:59 statePathsAndCollections "/situations"
  112:11 statePathsAndCollections "/canon/world"
  119:17 coreIdentifiers "prepareLivedHistoryWorldSubmission"
  129:107 statePathsAndCollections "events"
  139:64 statePathsAndCollections "events"
  160:64 statePathsAndCollections "hidden"
  169:38 statePathsAndCollections "/canon/world"
  169:38 statePathsAndCollections "/situations"
  169:38 statePathsAndCollections "/story/settings-log"
  170:15 statePathsAndCollections "/canon/world"
  170:15 statePathsAndCollections "/situations"
  170:15 statePathsAndCollections "/story/settings-log"
src/host/lived-history-world.mjs {"chineseLiterals":13,"handoffNames":0,"coreIdentifiers":3,"statePathsAndCollections":5}
  20:33 chineseLiterals "用户"
  22:40 chineseLiterals "亲历"
  22:46 chineseLiterals "目击"
  22:52 chineseLiterals "听说"
  22:58 chineseLiterals "可察觉"
  22:65 chineseLiterals "不知"
  23:41 chineseLiterals "寻常"
  23:47 chineseLiterals "要紧"
  23:53 chineseLiterals "转折"
  24:40 chineseLiterals "已呈现"
  24:47 chineseLiterals "仅痕迹"
  24:54 chineseLiterals "未呈现"
  24:61 chineseLiterals "待呈现"
  46:10 statePathsAndCollections "/canon/world"
  47:15 statePathsAndCollections "/situations"
  48:17 statePathsAndCollections "/story/settings-log"
  49:11 statePathsAndCollections "/canon/events"
  50:11 statePathsAndCollections "/canon/hidden"
  54:17 coreIdentifiers "createLivedHistoryWorldFacts"
  55:24 coreIdentifiers "livedHistoryPhase"
  73:17 coreIdentifiers "focusLivedHistoryWorldContext"
src/host/memory-tools.mjs {"chineseLiterals":1,"handoffNames":0,"coreIdentifiers":0,"statePathsAndCollections":1}
  53:46 statePathsAndCollections "events"
  53:82 chineseLiterals "用户"
src/host/preset-library.mjs {"chineseLiterals":0,"handoffNames":0,"coreIdentifiers":18,"statePathsAndCollections":0}
  4:135 coreIdentifiers "usesLivedHistoryFocusedHandoffs"
  4:168 coreIdentifiers "usesLivedHistoryGroundRefs"
  4:196 coreIdentifiers "usesLivedHistoryIndependentReview"
  4:231 coreIdentifiers "usesLivedHistoryParallelReview"
  4:263 coreIdentifiers "usesLivedHistoryPreparedPublication"
  4:300 coreIdentifiers "usesLivedHistoryRefChoices"
  4:328 coreIdentifiers "usesLivedHistoryTypedTurns"
  4:356 coreIdentifiers "usesLivedHistoryTurnTools"
  4:430 coreIdentifiers "usesPreparedLivedHistory"
  139:12 coreIdentifiers "usesLivedHistoryParallelReview"
  140:12 coreIdentifiers "usesLivedHistoryIndependentReview"
  141:12 coreIdentifiers "usesLivedHistoryRefChoices"
  142:12 coreIdentifiers "usesLivedHistoryPreparedPublication"
  143:12 coreIdentifiers "usesLivedHistoryTypedTurns"
  144:12 coreIdentifiers "usesLivedHistoryFocusedHandoffs"
  145:12 coreIdentifiers "usesLivedHistoryGroundRefs"
  146:12 coreIdentifiers "usesLivedHistoryTurnTools"
  149:12 coreIdentifiers "usesPreparedLivedHistory"
src/host/runtime.mjs {"chineseLiterals":7,"handoffNames":9,"coreIdentifiers":40,"statePathsAndCollections":0}
  20:90 coreIdentifiers "./lived-history-simulation.mjs"
  21:72 coreIdentifiers "./lived-history-sim-evidence.mjs"
  22:40 coreIdentifiers "./lived-history-clerk-turn.mjs"
  23:10 coreIdentifiers "prepareLivedHistoryWorldClose"
  23:41 coreIdentifiers "prepareLivedHistoryWorldStart"
  23:72 coreIdentifiers "prepareLivedHistoryWorldSubmission"
  24:3 coreIdentifiers "validateLivedHistoryWorldBackground"
  24:46 coreIdentifiers "./lived-history-world-turn.mjs"
  32:98 coreIdentifiers "./lived-history-review.mjs"
  34:39 coreIdentifiers "./lived-history-publication.mjs"
  35:57 coreIdentifiers "./lived-history-chronicle.mjs"
  37:10 coreIdentifiers "buildLivedHistoryPack"
  37:33 coreIdentifiers "livedHistoryPackLog"
  37:60 coreIdentifiers "./lived-history-pack.mjs"
  239:34 coreIdentifiers "livedHistoryTypedSimulation"
  433:41 coreIdentifiers "recoverSkippedDraftReview"
  435:25 handoffNames "check-draft"
  436:80 coreIdentifiers "recoverSkippedDraftReview"
  698:22 coreIdentifiers "buildLivedHistoryPack"
  699:34 coreIdentifiers "livedHistoryGroundRefs"
  699:93 coreIdentifiers "livedHistoryGroundChoices"
  1276:44 coreIdentifiers "livedHistoryPhase"
  1707:20 coreIdentifiers "livedHistoryPackLog"
  1723:40 coreIdentifiers "livedHistoryGroundChoices"
  1729:42 coreIdentifiers "livedHistorySingleGroup"
  1730:40 coreIdentifiers "livedHistoryWorldTurn"
  1730:138 chineseLiterals "裁定"
  1742:54 coreIdentifiers "livedHistoryWriterPresentation"
  1762:58 coreIdentifiers "livedHistoryFocusedWorld"
  1763:40 handoffNames "ask-world"
  1763:134 chineseLiterals "裁定"
  1765:79 handoffNames "ask-file"
  1768:59 coreIdentifiers "prepareLivedHistoryWorldStart"
  1769:42 coreIdentifiers "livedHistoryPreparedWorldClose"
  1770:39 coreIdentifiers "validateLivedHistoryWorldBackground"
  1773:24 coreIdentifiers "prepareLivedHistoryWorldClose"
  1786:73 handoffNames "ask-file"
  1787:63 handoffNames "ask-file"
  1816:30 coreIdentifiers "prepareLivedHistoryWorldSubmission"
  1887:24 coreIdentifiers "livedHistoryDirectDraftReview"
  1887:74 coreIdentifiers "livedHistoryReviewPresentation"
  1890:44 coreIdentifiers "livedHistoryPassageChoices"
  1893:39 handoffNames "ask-world"
  1894:56 coreIdentifiers "livedHistoryWriterPresentation"
  1895:58 coreIdentifiers "livedHistoryReviewPresentation"
  1909:28 coreIdentifiers "livedHistoryGroundRefs"
  1968:18 coreIdentifiers "recoverSkippedDraftReview"
  1982:99 handoffNames "ask-world"
  1998:9 chineseLiterals "宿主已补交刚才的正文，核验要求修改。仅按下列问题修一次，直接用 rp_team_publish 的 body 提交修订稿。\n"
  1999:9 chineseLiterals "宿主补交了刚才的正文，但正文核验未返回。按预设用 rp_team_publish 的 body 提交刚才的原稿。"
  2001:65 chineseLiterals "正文核验回执"
  2021:30 handoffNames "check-draft"
  2029:60 chineseLiterals "正文未取得两路核验回执，请按正文核验失败流程处理。"
  2061:27 handoffNames "check-draft"
  2063:58 chineseLiterals "正式稿仍包含核验指出的原句。请先修正这些原句再发布。"
  2090:38 coreIdentifiers "livedHistoryWriterPresentation"
src/host/team-tools.mjs {"chineseLiterals":2,"handoffNames":1,"coreIdentifiers":14,"statePathsAndCollections":0}
  4:41 coreIdentifiers "./lived-history-chronicle.mjs"
  5:45 coreIdentifiers "./lived-history-review.mjs"
  6:73 coreIdentifiers "./lived-history-publication.mjs"
  7:87 coreIdentifiers "./lived-history-world.mjs"
  8:74 coreIdentifiers "./lived-history-simulation.mjs"
  26:75 coreIdentifiers "livedHistoryDirectDraftReview"
  27:68 coreIdentifiers "livedHistoryReviewPresentation"
  28:65 coreIdentifiers "livedHistoryPassageChoices"
  29:91 coreIdentifiers "livedHistoryTypedSimulation"
  40:43 coreIdentifiers "livedHistoryPhase"
  43:84 chineseLiterals "核验通过"
  43:93 chineseLiterals "核验发现问题"
  58:43 coreIdentifiers "livedHistoryPreparedWorldClose"
  62:35 coreIdentifiers "livedHistoryFocusedWorld"
  64:30 coreIdentifiers "livedHistorySceneCues"
  105:29 coreIdentifiers "livedHistoryWriterPresentation"
  110:30 handoffNames "ask-world"
src/shared/components.mjs {"chineseLiterals":0,"handoffNames":0,"coreIdentifiers":18,"statePathsAndCollections":0}
  2:108 coreIdentifiers "usesLivedHistoryFocusedHandoffs"
  2:141 coreIdentifiers "usesLivedHistoryGroundRefs"
  2:169 coreIdentifiers "usesLivedHistoryIndependentReview"
  2:204 coreIdentifiers "usesLivedHistoryParallelReview"
  2:236 coreIdentifiers "usesLivedHistoryPreparedPublication"
  2:273 coreIdentifiers "usesLivedHistoryRefChoices"
  2:301 coreIdentifiers "usesLivedHistoryTypedTurns"
  2:329 coreIdentifiers "usesLivedHistoryTurnTools"
  2:403 coreIdentifiers "usesPreparedLivedHistory"
  182:100 coreIdentifiers "usesLivedHistoryParallelReview"
  182:166 coreIdentifiers "usesLivedHistoryIndependentReview"
  182:235 coreIdentifiers "usesLivedHistoryRefChoices"
  182:297 coreIdentifiers "usesLivedHistoryPreparedPublication"
  182:368 coreIdentifiers "usesLivedHistoryTypedTurns"
  182:430 coreIdentifiers "usesLivedHistoryFocusedHandoffs"
  182:497 coreIdentifiers "usesLivedHistoryGroundRefs"
  182:559 coreIdentifiers "usesLivedHistoryTurnTools"
  182:737 coreIdentifiers "usesPreparedLivedHistory"
src/shared/schema.mjs {"chineseLiterals":0,"handoffNames":0,"coreIdentifiers":61,"statePathsAndCollections":0}
  542:34 coreIdentifiers "livedHistoryWorldTurn"
  542:59 coreIdentifiers "livedHistorySingleGroup"
  542:86 coreIdentifiers "recoverSkippedDraftReview"
  542:115 coreIdentifiers "livedHistoryGroundRefs"
  542:141 coreIdentifiers "livedHistoryFocusedWorld"
  542:169 coreIdentifiers "livedHistoryDirectDraftReview"
  542:202 coreIdentifiers "livedHistoryTypedSimulation"
  542:233 coreIdentifiers "livedHistoryDialoguePremises"
  542:265 coreIdentifiers "livedHistorySceneCues"
  542:290 coreIdentifiers "livedHistoryPreparedWorldClose"
  542:324 coreIdentifiers "livedHistoryReviewPresentation"
  542:358 coreIdentifiers "livedHistoryGroundChoices"
  542:387 coreIdentifiers "livedHistoryPassageChoices"
  542:417 coreIdentifiers "livedHistoryIndependentPremises"
  542:452 coreIdentifiers "livedHistoryWriterPresentation"
  542:486 coreIdentifiers "livedHistoryParallelDraftReview"
  542:521 coreIdentifiers "livedHistoryDraftFactLane"
  542:550 coreIdentifiers "livedHistoryDraftPresentationLane"
  543:63 coreIdentifiers "livedHistoryPhase"
  546:23 coreIdentifiers "livedHistoryPhase"
  548:47 coreIdentifiers "Invalid Lived History execution phase"
  559:38 coreIdentifiers "livedHistoryPhase"
  729:17 coreIdentifiers "usesPreparedLivedHistory"
  730:55 coreIdentifiers "livedHistoryPhase"
  735:55 coreIdentifiers "livedHistoryPhase"
  742:17 coreIdentifiers "usesLivedHistoryTurnTools"
  744:16 coreIdentifiers "livedHistoryWorldTurn"
  744:52 coreIdentifiers "livedHistorySingleGroup"
  744:90 coreIdentifiers "recoverSkippedDraftReview"
  747:17 coreIdentifiers "usesLivedHistoryTypedTurns"
  748:59 coreIdentifiers "livedHistoryTypedSimulation"
  748:101 coreIdentifiers "livedHistoryDialoguePremises"
  749:16 coreIdentifiers "livedHistoryFocusedWorld"
  749:55 coreIdentifiers "livedHistorySceneCues"
  752:17 coreIdentifiers "usesLivedHistoryParallelReview"
  753:59 coreIdentifiers "livedHistoryParallelDraftReview"
  754:16 coreIdentifiers "livedHistoryDraftFactLane"
  754:56 coreIdentifiers "livedHistoryDraftPresentationLane"
  757:17 coreIdentifiers "usesLivedHistoryIndependentReview"
  758:59 coreIdentifiers "livedHistoryIndependentPremises"
  758:105 coreIdentifiers "livedHistoryWriterPresentation"
  761:17 coreIdentifiers "usesLivedHistoryRefChoices"
  762:59 coreIdentifiers "livedHistoryGroundChoices"
  762:99 coreIdentifiers "livedHistoryPassageChoices"
  765:17 coreIdentifiers "usesLivedHistoryPreparedPublication"
  766:59 coreIdentifiers "livedHistoryPreparedWorldClose"
  766:104 coreIdentifiers "livedHistoryReviewPresentation"
  769:17 coreIdentifiers "usesLivedHistoryFocusedHandoffs"
  770:59 coreIdentifiers "livedHistoryFocusedWorld"
  770:98 coreIdentifiers "livedHistoryDirectDraftReview"
  773:17 coreIdentifiers "usesLivedHistoryGroundRefs"
  774:59 coreIdentifiers "livedHistoryGroundRefs"
  780:100 coreIdentifiers "usesLivedHistoryParallelReview"
  780:182 coreIdentifiers "usesLivedHistoryIndependentReview"
  780:267 coreIdentifiers "usesLivedHistoryRefChoices"
  780:345 coreIdentifiers "usesLivedHistoryPreparedPublication"
  780:432 coreIdentifiers "usesLivedHistoryTypedTurns"
  780:510 coreIdentifiers "usesLivedHistoryFocusedHandoffs"
  780:593 coreIdentifiers "usesLivedHistoryGroundRefs"
  780:671 coreIdentifiers "usesLivedHistoryTurnTools"
  780:897 coreIdentifiers "usesPreparedLivedHistory"
TOTAL {"chineseLiterals":117,"handoffNames":28,"coreIdentifiers":213,"statePathsAndCollections":52}
```
