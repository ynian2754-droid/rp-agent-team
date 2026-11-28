# RP Agent Team 收敛阶段二设计

本设计对应 S2-T0。插件以阶段一验收提交 `f1ebff61fec379d85227f105d2178df1e2878042` 为起点，预设以 `1c0789d808b464b88b1d80893bf9d0ea04738194` 为起点。[阶段一报告](stage-1-report.md)

K1–K5 使用第 3.3 节所列声明和固定规则。新声明的最低插件版本为 **0.9.0**。现行配置格式保持 `schemaVersion: 2`。源配置、作者参数有效配置、预设导入/导出和运行/试演加载继续通过 `normalizeTeamConfig`。未声明这些能力的配置继续走原入口。配置错误使用 `RP_TEAM_INVALID_CONFIG`，报出成员或交接的数组位置和字段路径。运行错误优先沿用状态、写权限和交接的既有错误码。

位置示例以 JSON Pointer 表达。声明引用的集合、状态位置和成员是在有效配置中解析的。允许 JSON Pointer、原有选择器的数组通配和 K2 指定位置的 `{actor}`。条件用精确 JSON 值、明确的字符串集合或指定规则类型。实现不接收表达式、配置正则、脚本或自定义执行器。

## 实施顺序

| 任务 | 实现入口与独立验证 |
| --- | --- |
| S2-T1 · K5 | 原生 `rp_team_submit_internal`，`StateStore.writeBatch`、暂存与发布回执。验证原子批次和重试候选隔离。 |
| S2-T2 · K1 | 激活上下文、记忆读取和材料包装配。验证相同记录在不同成员/知情组下的视图。 |
| S2-T3 · K2 | 交接材料、原生工具参数、接受提交和判定预检。验证同一目录、同一索引和同一结论。 |
| S2-T4 · K3 | 草稿送审的证明和既有正文发布事务。验证账本按实际终稿更新。 |
| S2-T5 · K4 | 提交绑定、激活时的已发布历史和 K5 批次验证。验证出处、去重、状态及归档。 |
| S2-T6 | 用无扩展的 `knowledge-ledger-minimal` 走五项真实入口。 |
| S2-T7 | 编辑器及同一宿主预览路径。验证保存、删除和中英文键。 |
| S2-T8 / S2-T9 | 生成预设 0.3.21 / 0.3.19 并跑模式 ii，准备插件 0.9.0 文档及残留报告。 |

## K5 · 事务提交与临时键

`submitTool: true` 的交接原生输入由 `submitSchema` 声明。独立提交沿用 `execution.submitSchema`。原始入参明确列出以下属性才启用对应步骤，属性可以在模式中配置为可选。没有声明的属性即使被开放参数表接受，也不能触发写入。原生参数推导的 `summary`、`data` 默认形状和既有回执模式保持原样。

```json
{
  "summary": "批次完成",
  "data": { "result": "accepted" },
  "writes": [
    { "namespace": "shared", "path": "/notes/latest", "value": { "$local": "note" }, "expectedVersion": 0 }
  ],
  "appends": [
    { "collectionId": "ledger", "key": "note", "record": { "content": "阅览桌贴上归还日期。" } }
  ]
}
```

`writes[]` 使用原状态写入的命名空间、绝对路径、JSON 值和非负整数 CAS 版本。`appends[]` 使用已登记的记忆集合，记录沿用原记忆结构和权限规则。宿主生成 ID 和时间。声明了出处规则的提交还可以在 `appends[]` 的操作对象上声明相应的出处字段，见 K4。临时键以单批为作用域，是唯一的非空字符串。收集全部已声明的键后，递归展开形如 `{"$local":"note"}` 的单键对象，支持前向引用。只替换值，键名、路径、期望版本及带其他字段的字面对象照常处理。批次的值和回执 `data` 可引用本次分配的 ID。回执 `responseSchema` 检查展开后结果。批次写入参数本身不进入交接回执。

在 `runtime.submitInternal` 收集权限、展开引用、校验回执和批次后，统一导出叶级写目标。`memory-tools.mjs` 已按当前数组尾部追加，K5 也按提交内的顺序确定追加下标，避免整集合覆盖。显式状态写入使用提交中的 CAS，追加使用目标叶最新版本。一次同步调用链中先做完整 `validateOnly`，再用同一权限和 CAS 路径整体暂存。其中包括保护子路径、声明的 valueSchema、同批交叠检查和失败时零写入。成功时沿用现有通知、状态周期和发布回执。不同成员的批次继续依赖 StateStore 的现有 CAS 次序，无整体覆盖或额外锁。

配置了核验的通用 `redo` 候选在提交时完成 schema 和批次预检。以当前请求 ID 保留已分配的追加 ID、写目标和追加计划，等判定通过后才落入轮次暂存。通过时先按原提交成员重新检查权限、固定写 CAS 和收尾字段，再按实际尾部追加，原预检分配的 ID 不变。暂存成功后才由 `communication.requestWithRedo` 标记候选通过、发回执并开放结果引用。失败、退回、超时、取消和无可恢复运行的候选会被丢弃。现有请求持久化不会复用未批准结果。独立的状态/记忆工具仍按自己原有规则运行。需要跟着候选成败的变更应放入这份 K5 批次。

扩展接入包含 `lived-history-world-turn.mjs`、`lived-history-chronicle.mjs` 和 `lived-history-simulation.mjs`。转换器只将原始工具数据和领域约束变成共享计划。世事旧 `$event` 仍保留先出现的局部事件和旧简写约束，编年保留同批前向 `$event` 与原错误文本。推演 `stateOps` 保留分组写权限和返回 `wrote` 的语义。单组调卷沿用既有通过后提取写入的时机，与通用候选共用批次预检和暂存。已有追踪的事件类型、相对次序和触发行为按金标准维持。

## K1 · 知情范围

```json
{
  "knowledge": {
    "scopes": [{
      "id": "shared-ledger",
      "collection": "ledger",
      "knowers": [{ "list": "/known_to" }, { "list": "/perceivers", "who": "/who", "mode": "/how", "view": "/what" }],
      "knowingModes": ["亲历", "目击", "听说"],
      "conditionalModes": [{ "mode": "可察觉", "requires": "view" }],
      "sameView": true,
      "activeWhen": { "/status": "open" },
      "subjectMaps": [{ "path": "/selves", "privateField": "/private", "doneField": "/done" }]
    }]
  }
}
```

`id` 在队伍中唯一。`collection` 引用记忆集合 ID，记录和 `subjectMaps[].path` 使用该集合所在的命名空间。后一位置必须声明为按人名索引的对象。`knowers` 非空，列表模式匹配字符串主体，结构模式使用列表、成员、感知方式和视图的局部指针。`knowingModes` 与 `conditionalModes` 的方式不重复。条件模式只支持 `requires:"view"`，需要非空的可读视图文本。普通感知记录可在缺少具体视图时使用记忆记录的 `content`。没有知情证据或权限遮蔽了相关字段时，记录不合格。归档记录按现有记忆语义排除。`activeWhen` 的每条字段都必须存在且精确等于声明值。

上下文来源 `{type:"scoped_records",scope:"shared-ledger",subjects:{…}}` 要求主体方式恰好选一。`{fixed:[…]}` 使用作者给出的非空名字列表。`{fromRequest:"/group"}` 取本次已授权入站交接投影后 JSON 中的名字或非空名字列表。`{character:true}` 使用本次快照的角色名。主体按原顺序去重。缺少有效主体、来源、或角色名时不产生记录，并标出未解析原因。`knowers` 的多个条目用于为每名主体提供知情证据。每个主体都要有证据。开启 `sameView` 时逐字比较各自实际视图，发生冲突则整条排除。

先用现有状态权限投影取得有权查看的集合和个人状态，再应用知情范围。输出为 `{scope,subjects,records,subjectMaps}`。集合结果保留原记录顺序和 ID，主体视图使用获准文本，剔除其他主体或不可见的视图字段。个人对象只取所选主体。私密标志真时仅对单人组保留，完成标志按现有记录语义排除。多处同类上下文来源沿用现有来源合并规则。预览和运行都不得把角色名或原始交接当作权限。K1 约束声明的上下文来源和显式调用共享过滤的材料包。模型通过其他工具能读取的字段仍由原工具及状态权限决定。

材料包仍负责知情分组、直接发言的来源例外、刺激/接力、选取和格式。共享过滤接收已授权行和明确主体，只返回资格、合规视图及私密条目过滤结果。旧包装配把这些结果转换回原字段和可见上下文次序。参考 `lived-history-pack.mjs` 的 `selectStimulus`、`personMaterial` 与 `filterPersonal`，运行与预览衔接 `agent-context.mjs`、`context-policy.mjs` 和 `author-tools.mjs`。

## K2 · 依据核对

```json
{
  "citations": {
    "field": "/beats/*/grounds/*/ref",
    "actor": "/beats/*/who",
    "catalog": {
      "perActor": "/people/{actor}",
      "entries": [{ "from": "/evidence", "id": "/id", "time": "/when", "historical": true }],
      "fixed": ["此刻场面"],
      "shared": [{ "from": "/stimulus", "id": "/event", "time": "/when" }]
    },
    "choices": true,
    "forbidActor": { "field": "/player", "issueKind": "替用户角色写" },
    "rules": [{
      "when": "/beats/*/departs",
      "count": 2,
      "historicalOnly": true,
      "excludeShared": true,
      "issueKind": "背离缺依据",
      "note": "至少引用两个不同时间的材料。"
    }]
  }
}
```

`citations` 位于有结构化回执的等待式交接上。`field`、`actor` 和 `rules[].when` 相对回执 `data`。带通配的路径沿同一数组坐标绑定人物和条件，引用路径可在人物坐标下继续遍历其依据列表。`when` 在该人物位置取非空字符串或布尔真时触发，仅有一种 `minDistinctTimes` 规则形状，`count` 为正整数。规则不执行传入文本。`forbidActor.field`、`catalog.perActor` 和共享条目的来源路径相对已授权请求 `data`。每人入口只接受一个完整的 `{actor}` 路径段，替换为经 JSON Pointer 转义的主体名。每人条目的 `from` 相对该人物对象，`id`、`time` 相对条目本身。共享条目按声明视为本轮公共材料。`note` 中的说明仅为文案。

目录冻结在交接数据引用展开、ACL 和投影之后，从接收者实际获准的材料建立。人物按投影对象顺序、条目按声明和源数组顺序访问。对同一人物的重复引用保留同一来源身份。出现相同 ID 指向相冲突的来源时将它标为歧义。固定引用用确定的声明顺序补齐。规则按去重后的非空时间文本计数，无需解析成日历日期。`historicalOnly` 排除非历史项，`excludeShared` 排除公共刺激，即使它与个人条目共享同一来源身份。旧推演适配器保留现有的来源别名、无时间来源身份、个人项、共享刺激排除及原错误顺序。

`choices:true` 要求可编译的原生类型化提交，让宿主按目录顺序为整次交接生成 `G1…`，并为引用字段挂原生 enum。宿主在接收提交后按人物目录还原，跨人物的编号即使通过全体 enum 也无法使用。未知、歧义、跨人物和禁止代写由共享检查指出。目标回执在状态写入前检查，已认可的数据持久化原始引用。发起判定交接时，使用当前发送者对本轮候选结果的有效交接引用取得同一冻结目录和候选。结构字段 `precheck` 由宿主生成，覆盖调用方自填同名字段。缺少已捕获的来源时标明无法核对，相应目录不会生成虚构编号。

`lived-history-sim-evidence.mjs` 和 `lived-history-simulation.mjs` 以共享目录取代自己的编号和还原。激活上下文继续展示现有字段顺序和目录标签。`lived-history-review.mjs` 的 `prepareReviewData` 继续按组配对材料包和推演结果、保有既有输入布局，在裁剪前调用共享检查并装入 `precheck`。共享检查返回定位过的发现。旧提交仅在原本启用了依据校验的路线将发现作为原样的 `RP_TEAM_SIMULATION_EVIDENCE_INVALID` 拒绝，旧核验预检则将发现交给核验并按原规则合入判定。这个区分保留旧提交硬拒绝与下游提示的时机。通用声明对显式启用的提交规则照常执行校验。普通交接从真实请求及结果引用绑定，扩展不需要通用机制理解 `packs` 或 `beats` 的上游关系。

## K3 · 呈现追踪

```json
{
  "presentation": {
    "collection": "ledger",
    "statusField": "/shown",
    "candidates": { "statusIn": ["pending", "shown"] },
    "values": { "full": "shown", "partial": "trace", "none": "unshown", "keepPending": "pending" },
    "excludeSources": { "field": "/source", "values": ["internal"] },
    "proof": "writer",
    "downgradeIssueKinds": ["unsupported-fact"]
  }
}
```

`collection` 是记忆集合 ID，`statusField` 和 `excludeSources.field` 相对记录。`candidates.statusIn` 是候选状态集合。候选固定来自本轮成功暂存的真实新记录，过滤归档、声明排除的来源和不在指定状态的行。从同一轮写入的来源关联定位归属，保留原记录顺序。四种 `values` 明确区分并须符合该字段 schema。宿主在发布事务内按实际新增记录的写入者权限、叶级版本和状态写回。账本历史行不在候选中。

`writer` 证明复用 `rp_team_request` 送审时的 `presentation` 凭据。`review` 证明来自绑定判定交接的 `data.presentation`。凭据使用现有事件 ID、覆盖程度、逐字引文和经宿主绑定的草稿位置。送审请求必须属于当前发布执行，`bodyRef` 沿原授权路径绑定；正文直接发布时，只能使用该执行中明确关联的同一份稿和核验凭据。多路核验不全或不能唯一关联时保留待呈现。只接受候选内可见 ID 和确切引文，不从任意历史回执推断证据。

终稿以 `run.publication.body` 为准。对可信候选的唯一完整匹配可自动作为全量证明。其他证明按终稿仍存在且不会与核验已退回引文重叠的逐字片段计数。保留全部且为完整覆盖时为 `full`，只保留一部分或声明部分覆盖时为 `partial`，已具备判断条件但没有有效片段时为 `none`。配置的降级问题类型使非确定的完整证明降为部分，确定的独立完整命中可保留。未能充分核验且候选仍未决时为 `keepPending`。既有请求通过、正文发布授权和单一发布收据继续工作。只有整个发布事务成功，账本状态才提交。

`runtime.mjs` 在 `stateStore.stage` 前调用共享状态计算。`publicationLedgerTargets` 继续把具体世界裁定的 outcome IDs、当前发布执行、精确送审关系和原生扩展凭据装成共享输入。编号片段、作者或核验旧形态和幕外记录例外在扩展适配。旧幕外事件可以从自动证明候选中省略，同时仍按原行为结算，不能直接解释为上方通用的来源排除配置。无现行使用者的旧变体保持原兼容路径。

## K4 · 摘录出处与归档

```json
{
  "provenance": {
    "sourceField": "/source",
    "transcriptSources": ["transcript"],
    "summarySource": "summary",
    "quoteField": "/quote",
    "sourceIdField": "/sourceId",
    "contentFrom": "quote",
    "dedupeBy": ["/storyTime", "/content"],
    "maxOps": 8,
    "archive": {
      "requireCoveringSummary": { "coversField": "/covers" },
      "forbidWhen": [{ "field": "/weight", "equals": "turning" }],
      "requireStatusIn": { "field": "/shown", "values": ["shown", "trace"] }
    }
  }
}
```

`provenance` 属于类型化提交绑定。独立成员使用 `execution.provenance`，回答型成员使用该交接的 `provenance`。两者共用契约，优先使用实际激活绑定。仅当有效原生入参声明相应 K5 批次字段时启用。`quoteField`、`sourceIdField` 相对 `appends[]` 的操作对象，其余指针相对集合记录。集合由操作所指向的已授权记忆集合确定。来源值为非空、互不重叠的固定字符串。`contentFrom` 固定为 `quote`。`dedupeBy` 是非空的记录相对路径序列。`maxOps` 是正整数，包含追加、符合该提交约束的集合记录状态修改和归档，普通状态写入不计入此上限。

出处表在激活时冻结，取现有上下文中该成员实际获准读取的已提交助理消息，使用稳定的 `published-N` 和精确文本。未提交草稿、当前用户文本、未获授权的历史和模型自造出处均不能作为来源。引用须为匹配该 ID 的非空逐字片段，宿主用它填写记录 `content`。去重用配置字段构成 JSON 元组，对照当前有效的已有记录和同批已接受记录。重复转录给出定位错误。摘要使用普通受 schema 约束的内容，摘要的覆盖关系必须指向实际存在、有权看见的有效记录。写入时按物理索引及 ID 检查当前行，保留原顺序与 CAS。

带归档策略的提交只接受对具体可见记录的 `active:false` 叶级写入。整行或整集合替换不能规避归档条件。归档须同时满足三项。

1. 记录不存在 `forbidWhen` 中任一匹配。
2. 状态属于 `requireStatusIn`，使用同一批次内受校验的最新状态。
3. 存在有效且仍保留的覆盖摘要，来源是声明的摘要类型。这可以是未变更且未被本批归档的旧摘要，也可以是同批合法新摘要。

任何失败都在 K5 暂存前返回。同批状态更新、摘录、摘要及归档按同一候选叠加层验证。编年的 `lived-history-chronicle.mjs` 继续转换旧 `events[]`、`state` 和业务上限，保留对旧输出形状、词汇、错误及顺序的适配。原 ACL 历史投影和开卷没有已发布出处的限制从 `activation-context.mjs` 接入共享出处表。

## 错误契约与测试

静态形状、路径和依赖错误在保存、导入和作者参数解析时使用 `RP_TEAM_INVALID_CONFIG`。下表中的路径为可定位诊断。动态失败按既有工具和交接阶段拒绝，保留旧预设适配器的原有错误码与文案。每组新增一份不使用「经历」的定向测试，正常成功与失败后状态都检查。

| 能力 | 配置错误位置和用例 | 运行或预览用例 |
| --- | --- | --- |
| K5 | `agents[i].communication.handoffs[j].submitSchema.properties.writes` 或 `.appends` 声明类型不符，缺失单项必填字段，未开启原生提交。独立绑定使用 `agents[i].execution.submitSchema` 对应路径。 | 正常追加及前向键、循环值中只替换确切单键对象、不同容器内的局部键、未声明字段不能写。重复或未知键报 `RP_TEAM_INVALID_REQUEST`，带批次项位置。过期项、越权项、非法值和交叠项沿用 `RP_TEAM_STATE_CONFLICT`、`RP_TEAM_STATE_FORBIDDEN`、状态 schema 与 `RP_TEAM_STATE_BATCH_OVERLAP`。检查任一失败时原日志、版本、记录和通知没有新增，复试成功只写一次。重放并发追加与旧记录叶更新。经 `redo` 退回、超时和通过分别验证零写、零写及只写获准候选。 |
| K1 | `knowledge.scopes[i].id` 重复，`.collection` 不存在，`.knowers[j]` 半套结构或指针错误，`.conditionalModes[j].requires` 不是 `view`，两类感知方式重叠，`.subjectMaps[j].path` 无对应对象定义。`agents[i].context.sources[j].scope / .subjects` 检查未声明或多种主体选择。 | 字符串列表、结构感知、可察觉但无视图、视图缺省、同组表述不同、`activeWhen` 不符或字段缺失。验证私密 item 单人可见、多人去除，完成 item 排除，未授权集合和被遮蔽子路径不泄漏。没有入站请求时返回未解析原因。 |
| K2 | `agents[i].communication.handoffs[j].citations.field / .actor / .rules[k].when` 检查不同坐标及无效指针。`.catalog.perActor` 检查无完整 `{actor}` 段或出现第二个变量。`.rules[k].count` 必须为正整数，未知规则字段或无结构化回执拒绝。 | 未定义 ID、编号属于另一人、固定选择顺序、无输入不生成编号、同一来源别名、日期相同和不同、剔除本轮共享刺激、禁止用户角色。提交失败以 `RP_TEAM_HANDOFF_RESPONSE_INVALID` 定位引用位置，未写状态。成功回执里保留还原后的引用。判定前用宿主生成的同序 `precheck`，调用方自填数据无法替代。 |
| K3 | `presentation.collection / .statusField` 需引用现有集合及记录字段。`.candidates.statusIn` 不能为空，`.values` 四值需兼容 schema，`.proof` 只收 `writer` 或 `review`。 | 本轮新行、历史行、排除来源、唯一完整命中、部分命中、删除、重复出现的歧义、与拒绝原句重叠、按问题类型降级、多路不完整保留待呈现。非法证明走现有可定位交接或发布拒绝。最终发布失败时状态保持未提交。 |
| K4 | `execution.provenance` 或交接的 `.provenance` 检查缺少提交绑定、来源互相重叠、指针或 `.maxOps` 非法，`.contentFrom` 只支持 `quote`，`.archive.requireStatusIn.values` 非空。 | 已发布出处、同一出处逐字片段、来源不一致、伪造 ID、ACL 排除、同时间同内容去重、实际输入的上限。分别阻断三种违规归档，验证同批状态变更和同批摘要，以及旧行曾归档时仍从物理正确位置写。无权用整行或整集合替换绕过归档。通用批次错误用 `RP_TEAM_INVALID_REQUEST` 定位项，编年适配保留 `RP_TEAM_CHRONICLE_INVALID`。 |

通用运行步骤顺序固定为权限与引用解析、冻结本次材料、原生参数编译、收到工具调用并验证输入、依据及批次检查、候选暂存或等待核验、完成交接、发布并提交状态。相同配置与冻结材料得到确定的目录和写入顺序，不因服务商、回包拆分方式或并发核验完成顺序改变。服务商重试仍由原 DSH 策略处理。工具输出和状态写失败共用现有错误与取消机制。

## 无扩展示例预设

S2-T6 新建 `examples/knowledge-ledger-minimal.json`。三名成员用普通工具和声明完成一次社区阅览室短场景。示例配置没有 `extensions`。夹具使用虚构历史、明确的已提交回执和合成状态。

| 成员 | 启动与权限 | 本轮动作 |
| --- | --- | --- |
| `writer` | 每轮，唯一发布者，可读 `ledger` 和普通上下文。有权发起 `collect`、`review` 并接收回执。 | 以固定主体看到 K1 过滤结果，按材料向归档员请求，只采用可用的出处和片段。送审带同稿逐字证明，最后使用普通发布工具。 |
| `archivist` | 只响应 `writer` 的 `collect`。可读限定的助理历史、当前两人共同知情内容，可写账本和 `/notes/latest`。 | 请求投影携带 `group`、`people` 和公用刺激。原生类型化提交用 K2 编号作证，将转录和覆盖摘要按 K4 放进 K5 批次，状态的 `latest` 用 `$local` 指向新行。 |
| `reviewer` | 只接受 `writer` 的 `review`，能读本次稿件和获准证明，无状态写权。 | 走普通 verdict 回执指出具体要删的原句。K3 依据同次送审和终稿裁定哪些账本片段确实呈现。 |

`ledger` 为 `shared:/ledger` 的合法集合。历史有两条不同虚构时间且共享同一视图的条目，另有同时间、不同视图、单人知情、未知方式及已归档的反例。`shared:/selves` 包含私密及完成标记并使用只读权限。`shared:/notes/latest` 有初始字符串及版本 0。已提交助理历史包含「柜台旁挂着借阅牌。阅览桌贴上归还日期。」归档员只看授权窗口。

1. 执笔以同组两人取 `scoped_records`。确认共同记录可见，私密、完成和各类未获准记录均未进入材料。归档员的主体来自 `collect` 投影，实际接收上下文执行同一过滤。
2. `collect` 声明 K2 的 `/beats/*/who` 和 `/beats/*/grounds/*/ref`、两时间规则及 `choices`。归档员从两条不同历史记录选择 `G` 编号。离线原生工具测试读到实际 enum，检查交回恢复的是源 ID。
3. 同一次 `collect` 原生提交按 K4 用 `published-1` 和精确引文追加两条待呈现的摘录，使用真实覆盖关系给旧记录提供摘要，满足条件时将旧行归档。K5 应保留追加顺序，`/notes/latest` 与回执中的引用都解析成首条新记录的实际 ID。测试检查不存在临时键、重复摘录或半批次。
4. `review` 接受送审稿和绑定其中两段的执笔证明。核验退回其中一段，执笔以现有 `rp_team_publish` 提交保留另一段的终稿。K3 把两条新摘录分别标记完整呈现和未呈现。夹具检查宿主发布结果和已提交状态，旧账本与权限约束按预期保留。

示例的集成测试使用普通导入、实际宿主工具注册、模拟原生激活、发布和收据结算。各机制的异常测试使用其正常入口。成功证据来源于得到的回执及状态，声明存在本身不足以通过。

## 编辑与开发者检查

- 队伍设置用现有集合选择与状态路径控件编辑 K1 和 K3。K1 按索引配置知情列表、结构方式、必要视图、状态及个人字段。K3 显示来源、状态映射、证明来源和降级种类。
- 成员上下文增加 `scoped_records`，使用三选一主体形式。交接编辑和独立原生提交编辑可配置 K2 目录、固定规则、K4 出处与归档，以及 K5 的声明字段。沿用原始入参规则与回执规则的分区。扩展角色和剩余声明仍只读。
- 同一段规范化保留新增键并提供定位错误。保存与导入、删除成员/交接、删除集合/状态定义的独立测试须验证无悬挂引用。删除可确定的附属引用时跟随其宿主项。无法判定作者要替换哪个集合或状态字段时显示具体错误，要求修复后保存。
- 保留中英文 locale 键及现有错误/保存标记。阶段二不修改运行预算、前端外观系统或轨迹。

试演 → 检查继续用 `author-tools.previewConfig`，基于同一份规范化草稿、作者参数及锚点匹配的已保存状态，复用 ACL 投影和真实 K1/K2 解析函数。检查结果按成员同时展示 `scoped_records`、依据目录与 `G` 编号、T9 的生效作者提示词。未保存的暂存写入不参与。状态锚点不匹配时沿用既有未知提示，配置默认值只在现有预览规则允许时补入。

`fromRequest` 和依赖请求的依据目录在缺少样本时显示「需入站交接数据」。检查页面可以选一条已配置入站交接并给出本地 JSON 样本。宿主照常校验发送者、目标、ACL、schema 和投影。样本不生成真实交接，不以角色身份调用其他进程。缺少可解析引用时给出未解析及字段位置，不从恢复日志或其他聊天填充。只有得到有效样本和实际可见来源，才显示目录编号或知情结果。K1/K2 安排在各自宿主任务接入已有 `previewConfig` 响应，S2-T7 只消费并展示结果。整个检查不启动试演或模型。

## 扩展余留与开放条件

| 保留在「经历」扩展的部分 | 原因与可评估开放的条件 |
| --- | --- |
| `rp_team_world_start`、`rp_team_world_submit`、开卷的刺激和幕外目标、`[[world:*]]` | 依赖本预设世界裁定协议和现有工具名。另一套预设必须实际需要相同开局/回卷语义，并有兼容原生交卷的独立用例。 |
| 调卷、分组、实际发言例外、材料包格式与组间接力 | 真实主体知情过滤由 K1 提供，材料组织、接力和排序仍为本预设合同。另一套预设应证明通用过滤和普通交接仍不足以表达相同包装需求。 |
| 单组调卷的工具外壳、自动交回和推演 `stateOps` 语法 | 重试执行和事务写入走通用选项。外壳决定领域收据和分组权限，移除会改变现有提示词或回执。另一套预设需采用相同的交卷协议和写入归属。 |
| 独立事实前提检查、具体作品凭据组装、编号正文片段 | K2/K3 处理目录/核验和呈现状态，语义选材、精确片段约定及世事关联专属当前预设。另一套预设需提供可复用的同结构证据和独立验收。 |
| 编年专用输入、业务约束、旧文案，旧配置、旧分段及 `$event` | K4/K5 统一底层校验和事务。迁移、恢复和旧触发仍需旧输入稳定。旧配置路径保持可用。任何通用化需先有独立新使用者与明确的迁移验证。 |

## 金标准与 Gate 2a

每个实现任务按原有顺序跑构建、插件全量测试、`situated-life` 和收敛扫描。冻结的 T1 快照和旧预设夹具逐字节不动。模式 i 验证两份旧预设经迁移的可见输出，持续核对提示词、工具、上下文、实际回执、拒绝原因、账本和状态。改名只接受 D4 的标识替换。D1 继续仅为阶段一已登记的右括号修补移除。模式 ii 比对生成的 0.3.21 / 0.3.19，除既有 D1 之外仍仅允许 D2 的空行和 D3 的工具参数对象键顺序。新增通用机制的拒绝分支分别由上方用例验证。

Gate 2a 复核所列字段均在第 3.3 节范围内、固定规则仅包含约定项、示例逐项走五个真实入口、扩展保留项及开放条件可追溯。此提交只含设计文件，交由主代理独立审核。S2-T1 和其他实现任务等待 Gate 2a 结论。

设计提交验证仍使用阶段一产物。构建通过，插件测试 437/437，实际预设比对的三行 D2 和 D3 均为 0。两份预设构建出的内容与先前产物一致。收敛扫描四项均为 0，`situated-life` 37/37。设计中的五段 JSON 均通过解析。没有启动电子爱、连接真实模型、执行试演或打开真实聊天档案。
