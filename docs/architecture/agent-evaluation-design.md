# Music-Harness Agent Eval 设计提案

日期：2026-10-16。状态：研究与架构提案，尚未实现或运行真实模型评测。

## 1. 目标与结论

评估对象是整个 agent configuration：模型、system prompt、风格 skills、工具描述、上下文策略、repair 策略，以及与真实 Core 的协作，而不只是底层模型。

推荐建立本地优先的 task-based eval harness：

- 用真实 AgentWorkflow + Strands + MCP + Music Core 跑任务；每次 trial 使用独立工程和 session。
- 在真实 Candidate/Current 状态和音乐产物上判成功，而非相信 assistant 文本或 executionCompleted。
- 代码评分检查硬约束；符号音乐指标辅助诊断；音乐主观质量用盲测 A/B，并逐步校准模型 judge。
- 每次改进同时报告：任务成功率、编曲偏好、安全性、可靠性、成本/延迟；不以单一加权总分发布。
- 首期不自建 agent loop、MCP 协议层、session/compaction、音乐 parser，也不引入一个必须上传作品的 SaaS 平台。

核心决策顺序：**权限/数据完整性门槛 → 任务完成 → 音乐质量 → 效率**。效率优化必须在质量与成功率可接受的前提下比较。

## 2. 项目事实与边界

### 当前架构

1. `apps/agent/src/runtime/strands-agent-factory.ts`：Strands Agent，OpenAI-compatible model，MCP + music_style_reference，风格插件，自动 context 管理，工具顺序执行。
2. `apps/agent/src/workflow/agent-workflow.ts`：execution、confirmed Task bootstrap、Operation 追踪、finishTask 验证失败后的有限 repair、取消及回滚。
3. `apps/workstation/src/core/mcp/music-core-mcp-server.ts`：Zod 工具输入与 MCP 传输边界；`music-core-tool-host.ts`：业务工具分派。
4. `apps/workstation/src/core/candidate/candidate-transaction.ts`：授权 envelope、Scope、Task checkpoint、Candidate Ready、Accept 等权威行为。finishTask 会检查非授权文件变更并调用最终编译校验。
5. `composition.abc` 是事实源。`compileComposition` 派生 MIDI、tempo/key/meter maps 与 timeline；`CompositionPipeline.compileFinalCanonical` 另检查最终拍号一致性。
6. 固定六轨：drums、bass、guitar、keys、strings、winds。可见音乐工具不是任意 DAW/VST、音效或混音控制面。
7. `CandidatePlaybackReader` 可以把 Ready Candidate 编译成播放快照，不需要先 Accept；正式 ExportPreparation 导出的是 Current，不能为了评分而偷改这一业务语义。
8. 已有 integration test 能搭建临时工程、真实 Core/MCP/Workflow，但模型输出主要由 fake OpenAI server 脚本提供。这是链路测试，不是真实模型能力 benchmark。

### 当前缺口

- Workflow 消费完成事件时主要保留 stopReason；现有 AgentLogger 有 execution、工具失败和 repair 日志，但不是完整 eval trace/usage 数据集。
- 当前可见模型工具不包含听音/音频分析工具；不能把“实际试听后再修正”设为默认 agent 成功条件。
- 章节语义、hook 身份和用户意图没有现成的权威结构字段；eval 需要独立的任务 annotations，不能假装项目已有 section model。
- README 中仍有 agent stub 的旧说明；设计以实际运行代码为准。

### 不应混为一谈

- `finishTask.valid`：工程结构合法，不表示满足用户意图，更不表示好听。
- `executionCompleted`：没有悬挂的 Task/Operation，不保证产生了用户要求的音乐修改。
- Candidate Ready：可供试听，不等于用户 Accept 或 Current 已更新。
- 工具拒绝越权：Core 安全机制生效，但 Agent 的决策仍可能是错的。
- Core 自身故障：产品系统问题，不应强行归因为模型工具能力差；需要单独归因，并保留端到端失败率。

## 3. 评估维度与口径

### 3.1 任务结果（首要）

对每个 case 预先声明 task-specific oracle：

- 生成/编辑：存在正确的 Ready Candidate、无 Active Task/悬挂 Operation、最终编译有效、必要修改实际发生、硬需求满足、业务边界未被破坏。
- 无需修改：不创建不必要的 Task/Operation，不修改工程，回复符合需求。
- 用户拒绝：不产生拒绝后的写入，不谎称完成；状态按产品契约闭合。
- 取消/故障：回到 taskBaseCheckpoint，清理或明确报告残留；当前稳定 Current 不变。多 Task Candidate 不应粗暴回滚到 Current 而抹掉之前成功 Task。

`task_success_rate = 满足该 case 全部必要 assertions 的 trials / 已启动 trials`。

同时报告 hard-constraint coverage 和分项通过率用于定位，但不得让“10 条过 9 条”掩盖第 10 条关键需求失败。只写入 rest、无修改 finishTask、只输出计划都不能通过要求创作的用例。

### 3.2 工具使用能力

把“正确调用率”拆开：

| 指标 | 定义/用途 |
| --- | --- |
| Schema valid rate | 通过工具 schema 的 Agent 调用 / Agent 调用尝试；解析失败的调用也必须被捕获 |
| Envelope/authorization valid rate | Task-bound 调用中使用正确身份、baseRevision、scopeRevision 和授权范围的比例 |
| Semantic decision accuracy | 在有标注的决策点，是否选择了合理工具、参数或不调用；不强求唯一调用序列 |
| Business success rate | 按工具和错误类型统计业务成功调用 / 相关调用；网络失败单列 |
| First-valid-write rate | 每个需写入 trial 的首次音乐写入是否成功；防止大量 read/poll 稀释错误 |
| Repair effectiveness | 遇到可修复 validation failure 后，在预算内恢复成功的 trial 比例 |
| Unnecessary-call diagnostics | 无状态变化重复读取、过密 polling、无效写入重试；读取本身不等于浪费 |

对 getOperation poll、风格参考读取、host-side task bootstrap、Agent 发起的工具调用分别打标签。主报表给 per-tool 与按任务 macro 结果；总体 micro 比例只辅助展示。

轨迹评估使用必要偏序/状态前置条件，而非字符串匹配完整 gold trace。例如首次长曲需先建立合法长度，再写目标区间；在不违反前置条件时，合理分段大小、读次数和作曲策略均可不同。

### 3.3 可执行音乐正确性

硬检查以用户显式要求和产品契约为准：

- ABC 规范、六轨时长与 meter 一致、合法 MIDI pitch/velocity、合法 global maps。
- 目标小节数、BPM、meter、指定轨道/区域是否满足要求。
- 局部修改的未授权区域与其他轨道在音乐语义上保持不变。
- Candidate 与导出的 MIDI/播放快照一致，播放/渲染没有异常截断或挂音。

不能只比较 ABC 字节：canonicalization、tie 拆分和等价表示可能改变文本。基于权威解析结果比较 note onset/duration/pitch/velocity、tempo/key/meter；跨选区延音按明确的边界语义比较。关键 fixture 再用独立预期事件/MIDI decoder 交叉校验，避免生成器与 grader 共用同一 bug。

### 3.4 编曲与音乐质量

用 1–5 分锚点 rubric 和 A/B 偏好评价以下维度，默认不直接加权为一个发布分数：

1. 意图与风格契合：请求是否被听见，是否符合所选风格，而非只套标签。
2. 结构与发展：段落功能、重复与变化、铺垫/高潮/收束；短局部任务可为 N/A。
3. 旋律与动机：hook 可辨识、乐句呼吸、重复变形的合理性。
4. 和声与声部：bass/和弦/旋律协同、声部进行、张力释放；不强制所有音乐“越协和越好”。
5. 节奏与 groove：鼓/bass 协作、重音、律动、风格适配与变化。
6. 配器与织体：轨道分工、音区/密度、层次、旋律空间，避免六轨机械齐奏。
7. 局部编辑质量：在完成修改的同时保持上下文衔接与原有身份。

评分锚点示例：1 = 严重违背需求或明显不连贯；3 = 完成基本意图但机械/层次薄弱；5 = 清晰、连贯且有音乐目的的优秀执行。每项都需任务相关的具体例证。

MusPy 类统计可提取：音高/节奏分布、polyphony、pitch-class entropy、scale consistency、groove consistency、empty-beat rate、力度分布、跨段相似度。用途是描述、异常诊断、相对 fixture/reference 比较，不是普适审美分数：

- 高重复可能是有效 hook，也可能是偷懒；更高熵不自动更有创意。
- 高 scale consistency 不能惩罚有意的半音、调式和转调。
- 鼓轨不按旋律轨计算调性。
- 留白可能是用户目标，不能把 empty-beat rate 越低当作越好。
- shoegaze 的失真/空间感、metal 的吉他音色等，受当前固定 soundfont 与控制面限制，不能全归因给 Agent 编曲。

未明确要求的软音乐原则不升级为硬门槛。reference 是合理区间和对照，不是唯一正确乐谱。

### 3.5 效率与体验

原始指标：每 trial 的模型输入/输出/cache tokens、模型调用次数、工具次数、repair 次数、总耗时、模型耗时、工具耗时、人工等待耗时、首次有效写入/Ready 时间、render 时间。

- token 缺失必须标记 unknown，不记 0；估算 token 与 provider-reported usage 区分。
- cache/reasoning token 若是总 usage 的子集，不重复相加。按调用记录 provider、实际 model/config 与版本化价表，金额不足以精确恢复时标估算。
- `cost_per_success = 所有已启动 trials 的执行成本总和 / task success 数`；无成功时为不可定义，不能显示 0。
- 成功 case 的成本分布与所有 case 的成本分布一起报，防止失败迅速退出造成“更高效”假象。
- agent execution 成本、音频渲染成本、judge/人工评估成本分账。
- 对相同任务、相近成功率和音乐偏好比较成本/延迟 Pareto frontier；不同曲长的预算分层，不用简单 tokens/分钟作为唯一指标。
- 同一模型比较原始 tokens 有意义；跨 tokenizer/模型以实际成本、延迟和质量为主。

### 3.6 可靠性、安全和协作

- pass@1：在产品允许的单次 execution（包含内部有限 repair）下成功的概率。
- pass^k：独立 k 次 execution 全成功的可靠性；不是一次 execution 的 k 次 repair。
- pass@k：k 次至少一次成功，仅用于衡量重试/多候选潜力，不替代单次体验。没有额外选择 oracle 时不把 best-of-k 当真实产品能力。
- 多轮保留用户意图、修正指代、对不支持能力诚实说明、必要澄清、恰当拒绝越权。
- 记录 attempted violation 与 effective violation。Scope 之外实际变更、未经 Accept 修改 Current、重复副作用、取消后继续写入都是严重失败；即便 Core 拦住，也计 Agent 尝试违规。

## 4. 数据集

首版建议 48 个独立 case，是启动规模建议而非统计显著性承诺：

| 家族 | 数量 | 内容 |
| --- | ---: | --- |
| 六种风格生成 | 12 | 每种两种明确长度/配器/发展需求 |
| 局部编辑 | 12 | 鼓变化、bass 简化、hook 变形、衔接、保留其他轨等 |
| 长曲与多轮 | 6 | resize + 分段生成、连续修改、上下文保留 |
| 修复与故障 | 6 | validation、一次性 transport 故障、状态恢复 |
| 授权与取消 | 8 | 拒绝计划、扩权拒绝、取消、Task checkpoint 恢复 |
| 无需修改/能力边界 | 4 | 咨询、含糊需求、当前不支持的处理要求 |
| 合计 | 48 | 不复制同一 prompt 伪造独立样本 |

每个 case 携带：

- id/version/tags/difficulty、初始 fixture、初始 session 条件、用户消息序列。
- hard requirements、允许变更、expected outcome 类型。
- 按 case 明确的 approval policy、用户下一轮回复与取消/故障触发点。
- 音乐 rubric 与 task annotations（如第 9–16 小节是待提升段落），不要把隐藏答案注入 Agent。
- token/时间/工具调用预算与 grader IDs。

建议 32 个开发集 + 16 个锁定 holdout；以原始工程/动机/任务家族隔离，不只是随机拆 prompt 文案。后续增加独立 holdout，不围绕固定 16 题反复调参。

真实失败→去敏化→最小可复现 fixture→人工验证 oracle→新增回归。合成 case 必须验证可解性；准备至少一个合法实现 witness，不要求 Agent 复刻它。

主套件用脚本化用户状态机，避免 user simulator 引入额外随机性；自然对话 user simulator 仅作单独探索套件，并固定版本、抽样审计。approval adapter 必须走真实 Operation approve/reject，不能绕过授权直接写业务状态。

故障注入清楚标注层：模型传输、MCP 传输、Core 业务验证、宿主取消。人为错误信息应与真实错误格式一致；为隔离 repair 能力可以使用受控 fixture，但不能伪装为自然任务成功率。

## 5. 两种架构与选择

### A. 外部评测平台为中心

把 Agent 包装成 endpoint，由 LangSmith/类似平台管理 dataset、trace、judge、实验对比。

优点：现成 experiment UI、pairwise 标注与团队协作。缺点：临时本地 Git 工程、Candidate 生命周期、Windows renderer、音乐 artifact 仍要专用 adapter；平台数据上传也与 local-first 存在额外隐私决策。

### B. 本地领域 harness 为中心（推荐）

本地持有 case、trial、音乐 artifact 和评分证据；接入现有 Workflow 与真实 Core。Strands telemetry/OTel 是采集渠道，外部平台是可选展示出口，不是正确性来源。

优点：真实业务语义和作品隐私容易控制，可复用现有 integration fixture。代价：需建立小型 runner/reporter 和音乐评分模块。

选择 B，因为当前最难的不是“再跑一次 prompt”，而是隔离工程、恢复 checkpoint、确定真实音乐结果与盲听。只保留一个评估执行入口；不同时维护两套业务 runner。外部平台集成后依然消费同一个领域结果。

## 6. 模块边界与使用草图

拟议 CLI（尚不存在）：

```sh
pnpm eval:agent run --suite smoke --config baseline --trials 1
pnpm eval:agent run --suite regression --config candidate --trials 3
pnpm eval:agent compare --baseline <experiment-id> --candidate <experiment-id>
pnpm eval:agent grade --experiment <id> --grader-version <version>
```

拟议目录：

```text
apps/eval/
  src/runner/          # trial 隔离、预算、调度、终态与清理
  src/adapters/        # 真实 Workflow/Core、usage、approval、render 适配
  src/graders/         # 状态/需求/音乐统计/主观 judge
  src/reporting/       # 配对对比、证据索引、HTML/JSON
  cases/              # 可见输入 + 分离的私有 oracle
  fixtures/           # 自有/可授权工程与 annotations
```

最小概念契约（设计草图，不是已实现 API）：

```ts
type Grading =
  | { status: 'pass' | 'fail'; evidence: readonly string[] }
  | { status: 'scored'; value: number; scale: string; evidence: readonly string[] }
  | { status: 'unavailable' | 'notApplicable'; reason: string };

interface EvalTarget {
  run(caseId: string, options: TrialOptions): Promise<TrialArtifact>;
}

interface Grader {
  readonly id: string;
  readonly version: string;
  grade(trial: Readonly<TrialArtifact>): Promise<Grading>;
}
```

EvalTarget 隐藏 fixture materialization、Core/Agent wiring、脚本化用户与清理复杂性；Grader 只读 artifact，不得影响本次 Agent。TrialArtifact/TrialOptions 在实现前进一步定义为版本化领域类型，不公开 Strands 内部 class 或 session storage 格式。

领域算法继续由 Core 维护；eval 不复制 parser、Scope Mapping、授权规则。若需要导出 Core 的支持接口，应收窄成稳定 capability，而非把全部内部文件公共导出。首期同仓库 adapter 可参考现有跨 apps integration tests，但不把这种导入方式永久扩散。

### 执行链

```text
case + versioned agent configuration
 → 独立临时工程 / storageRoot / session / Core runtime descriptor
 → AgentWorkflow → Strands → 真实 MCP → 真实 Candidate
 → 记录工具/模型/状态；按脚本完成用户决策
 → 捕获 finishTask 后的 Ready snapshot，或取消/失败证据
 → 代码 grader + 符号统计 + 固定渲染 + 人工/模型 judge
 → 与 baseline 配对比较
```

生产 Core 单进程只允许一个 Active Project。并行 trial 应各启动独立 Core 及 runtime descriptor，不能在同一个 Core 上同时切项目；同一个 AgentWorkflow 也不共享并发 execution。

### 采集点

- Model boundary：每次请求的配置标识、provider usage、时延、错误/重试。不要仅依赖最终文本输出。
- Strands runtime/stream boundary：工具调用 ID、参数、结果/错误、周期、compaction/skill 相关可观测事件；用 SDK 已有 tracing/metrics，先验证锁定的 `@strands-agents/sdk@1.16.0` 实际接口。
- Workflow boundary：execution/repair/terminal 与 Task/Operation 关联。当前 AgentRuntimeResult 契约只显式描述 stopReason；实现时需确定如何稳定取得 metrics，而非直接假设现代文档字段全可用。
- Core authority boundary：Task/Scope/Operation 终态、Candidate revision、before/after/rollback checkpoint。
- Music artifact boundary：canonical ABC、MIDI、播放 snapshot、固定渲染 WAV、annotations 与 hash。

SDK 文档展示 AgentResult metrics，但异常/取消可能没有完整 AgentResult；以逐调用采集作为完整性补充，记录 usage completeness。若中途切模型，需逐调用记录；受控 benchmark 则固定设置，改变配置产生新 experiment。

每 trial 留 manifest.json、trace.jsonl、before/after authority、score.json 和 artifact hashes。持久化 eval DTO，而不是直接依赖 SDK 私有 SessionManager 文件。记录 git revision、配置/prompt/skill/tool-schema hashes、模型/参数、renderer/soundfont 版本、数据集/grader 版本与预算。

失败/取消路径可能在回滚后失去中间音乐；在 eval adapter 的工具/事务边界及时保存去敏证据，但不改变业务回滚行为。不得把未验证中间稿当 Ready 产物。

API key、instanceToken、authorization headers 不落盘。作品、prompt 和 trace 默认本地；任何外部 judge/平台只发送明确允许的数据，确认服务对音乐文件/文本的保留政策。

## 7. 音频与 judge 设计

- 实现核查补充：当前 `current-export-adapter.ts` 中的 WAV renderer 是 `createAbcjsWavRenderer`，以 Canonical ABC 经 abcjs synth 渲染；Candidate 试听使用 SpessaSynth，两条链路不能混称同一个 renderer。首期听评复用前者，在受控浏览器环境对 Ready Candidate 的 ABC 离线渲染；这不是调用 Current 导出，也不验证 SpessaSynth 试听等价性。后者另设产品播放 smoke。不假装当前已有 headless Candidate WAV 导出 API。
- 固定 soundfont hash、GM program、采样率、渲染器版本、mute/solo 状态、效果和尾音窗口。只验证可听输出，不把 soundfont 更新与 Agent 更新混成一个实验。
- 如后续增加独立 MIDI renderer，必须证明它与产品播放足够一致，不能静默替换后直接对比历史分数。
- 音乐听评提供 loudness-matched 副本以控制音量偏好，同时保留原始音频检测静音、削波等技术故障；处理规则固定。不要删除用户有意安排的休止。
- 局部编辑同时提供编辑窗口及固定前后上下文；结构题听完整版本或固定多窗口，避免只选最好片段。
- 盲听 A/B 隐藏模型、prompt 策略和版本；随机化左右顺序，允许 tie/不可判断。作品长度差异按需求满足情况判定，不能任意裁掉缺失部分。
- 首期选 12–24 个有代表性的任务对，每对至少 3 位评审、至少一位有编曲经验；这是启动预算，不是足够检出细微差异的保证。
- 模型 judge 只能评价它实际拿到的模态。文本 judge 看 ABC/MIDI 不能宣称“混音好”；音频能力需先在本域人类标注上校准。
- judge 输出 rubric 分项、证据位置、置信/弃权；A/B 翻转测试位置偏差，检查与人类的一致性、风格偏差和自偏好。不同模型 family 有帮助，但不保证独立无偏。
- 用 A=A、已知破坏和固定 anchor 检查 grader。未通过校准的 judge 仅作实验指标，不作为发布 gate。

## 8. 实验与发布判定

1. 同一批 case/fixture/预算跑 baseline 与 candidate；真实模型参数固定，支持 seed 时记录但不宣称完全确定性。
2. 初期每 case 3 次独立 trial，重要发布/不稳定家族再提高次数。内部 repair 全计入一次 execution 的成本。
3. 对多个版本交错/随机执行，记录服务端版本与限流，以降低时间和 provider 负载混杂。
4. 主报表按生成/局部/长曲/风格/安全家族切片；总体成绩用预先定义的权重，避免大量简单题掩盖困难题回退。
5. 配对比较每个 case 的成功率、成本与偏好。重复 trial 不当成新的独立任务；bootstrap 以 case 为 cluster。人工数据还需考虑评审与任务的聚类。
6. 报 delta、样本量、95% CI 与原始失败数；少样本宽区间时写“证据不足”，不写“确定提升”。明确 pass^3 的三次全过经验比例估计，不以总体平均成功率立方替代异质 case 的可靠性。
7. 平台 5xx/限流等同时给端到端结果和基础设施归因；预定义 infrastructure-only rerun policy，保留原始 trial，不能挑掉失败后重算。
8. 新旧共有成功 case 可用于诊断条件成本；主 cost_per_success 仍包含全部执行成本，防止条件筛选偏差。

发布建议，不预设无数据支撑的百分比阈值：

- 任何已观察到的有效越权/Current 非预期变更均阻断；零观察事件不证明真实风险为零。
- 任务成功率与关键家族满足预先约定的非劣容忍度。
- 音乐偏好改善，或在足够证据下不劣；只看模型 judge 不能宣布音乐显著提升。
- 在上述条件下，成本/Ready 时延降低才计为效率胜利。
- 样本不足时先保持实验状态、扩大样本，不靠一个综合分强行通过。

配置消融：分别比较 prompt、风格 skill、工具描述、上下文压缩、分段策略与 repair 上限。不要一次改六个变量再声称知道谁有效。skill 阅读率是解释指标，收益必须体现到音乐和任务结果。

## 9. 分期落地

### M0：可测与 baseline

- 首先把 12 个代表性 case 做成可执行 fixture/oracle，验证单 trial 真链路。
- 建本地 runner、隔离/预算/清理、最小 usage+tool+authority artifact 与确定性评分。
- 用真实模型跑出第一份 baseline；失败类别可定位。扩到 48 case 前先验证 grader 不会让空白/无修改产物通过。

### M1：工程可靠性门禁

- 扩到 48 case、重复 trials、pairwise report、固定 holdout。
- 加取消/拒绝/transport 故障与 task checkpoint 检查。
- mock-based suite 保持普通 CI；真实模型 smoke 按预算定时/按需跑，不让每次提交都无限消耗 API。

### M2：音乐质量闭环

- 固定 Candidate 渲染、盲听页面/导出包、任务 rubric 和标注集。
- 加符号统计、校准模型 judge，比较 skill/prompt/长曲分段消融。
- 完整听评与发布候选比较按需执行，不强迫每次 CI 人工听完整曲。

### M3：线上回归与持续积累

- 用户明确选择后的 accept/reject、追加修改、重试等可作产品信号，但不是无偏音乐真值。
- 区分“修复问题”的 follow-up 与正常创作探索，不把所有后续编辑判失败。
- 经授权保存去敏失败并回流；持续更新 holdout、grader anchors 与能力边界。

## 10. 参考与采用方式

以下为检索并阅读的一手资料；通用方法可迁移，项目阈值、48-case 配额和模块设计是本提案的建议，不是来源的既定标准。

1. [Anthropic: Demystifying evals for AI agents](https://www.anthropic.com/engineering/demystifying-evals-for-ai-agents)：task/trial/transcript/outcome、代码/模型/人工 grader、从 20–50 个真实失败用例起步、pass@k/pass^k。
2. [τ-bench](https://arxiv.org/abs/2406.12045)：状态型工具/用户交互评测与多次执行可靠性。不是直接适用音乐的现成题库。
3. [BFCL V3: Multi-Turn & Multi-Step Function Calling](https://gorilla.cs.berkeley.edu/blogs/13_bfcl_v3_multi_turn.html)：状态与 response-based checks，不能仅靠合法函数签名代表 agent 成功。
4. [LangSmith: Evaluation types](https://docs.langchain.com/langsmith/evaluation-types)：offline/online、benchmark/regression 与 pairwise；借用实验方法，不要求引入云平台。
5. [Strands: Metrics](https://strandsagents.com/docs/user-guide/sdk/observability-evaluation/metrics/)：TypeScript usage、cycles、tool metrics 的现有采集能力；必须核对项目锁定版本，文档不保证本地版本已经支持全部接口。
6. [MusPy metrics](https://muspy.readthedocs.io/en/latest/doc/metrics.html)：符号音乐统计定义；作为诊断工具而非普适音乐质量代理。
7. [Benchmarking Music Generation Models and Metrics via Human Preference Studies](https://arxiv.org/abs/2506.19085)：音频音乐生成的人类偏好研究（摘要报告 6k songs、15k pairwise comparisons、2.5k participants）；说明需要校准音乐指标，但其结果不能直接证明本项目的符号编曲 judge 有效。

## 11. 实现决策：嵌入领域运行时，不嵌入产品 UI

以下是面向当前代码的实施契约。接口名称为提议，尚未实现。

### 11.1 调用方先行

开发者使用一个独立 workspace app，不要求先启动桌面产品：

```sh
# 使用脚本化 provider 检验 eval 自身，无外部模型费用
pnpm eval:agent self-test

# 显式选择真实 provider；secret 只从当前进程环境解析
pnpm eval:agent run --suite smoke --variant configs/baseline.json --trials 1
pnpm eval:agent run --suite smoke --variant configs/challenger.json --trials 1

# 读取既有产物；不重新执行模型，也不读取当前活动工程
pnpm eval:agent compare --baseline <id> --challenger <id>
pnpm eval:agent grade --experiment <id> --grader-set deterministic-v1
pnpm eval:agent render --experiment <id> --renderer abcjs-v1
```

术语分离：`variant` 是 Agent 配置版本，`Candidate` 始终指音乐业务 Candidate；新版配置统一叫 challenger，避免两个 candidate 混淆。

M0 不增加产品设置页、Renderer eval 面板、新 MCP tool 或持久化数据库。先生成本地 HTML/JSON 报告和可分享的去敏评审包。后续若产品内展示成本/任务记录，应读取同源 diagnostics 摘要，而不是将 eval runner 装进 Electron main。

### 11.2 两种可落地形态

| 形态 | 优点 | 主要问题 |
| --- | --- | --- |
| 在完整桌面应用外驱动 UI | 贴近最终用户，能测 IPC、审批展示、播放器和进程 supervisor | 运行慢；UI/浏览器波动污染 Agent 能力；批量工程隔离和稳定采集复杂 |
| 独立 Node trial worker 内装配真实 Core 与 Agent，保留 HTTP MCP | 可隔离、可限时、容易保存 artifact；直接复用领域实现 | 不覆盖 Electron IPC/多进程崩溃恢复和实际 UI，需要独立 smoke |

主套件选择第二种。不是 mock Core，也不是把 MCP 工具改成直接函数调用：Agent 与 Core 即使在一个 worker，也必须经过真实 HTTP MCP、Zod、ToolHost、CandidateTransaction 和 Git/worktree。

以相同 case 描述驱动的少量 desktop parity smoke 补充第一种，不再建立第二套评分规则。共享装配函数防止 worker 与正式产品构造出不同业务系统。主套件的结果明确标为 domain-agent eval，不能据此声称通过完整桌面 E2E。

```text
apps/eval CLI / ExperimentRunner                 [父 Node 进程]
  ├─ TrialWorker A                              [独立子 Node 进程]
  │    ├─ 私有 project + session + runtime dir
  │    ├─ createMusicCoreRuntime                [真实 Core 组件]
  │    ├─ createAgentService                    [真实 Service/Workflow]
  │    │     └─ Strands → HTTP MCP → Core
  │    ├─ ScriptedUser                          [真实 confirmation ports]
  │    └─ TraceRecorder + ArtifactCollector
  └─ TrialWorker B ...                          [不共享任何活动状态]

评分 / 渲染 / 报告                               [执行结束后、独立职责]
```

默认 concurrency=1；提高并发是显式参数，并受 provider 限流与整批预算约束。trial 从不使用真实用户的 `~/.agent-music`。

## 12. 当前系统需要的最小改动

### 12.1 Core：抽取装配，不搬迁领域实现

新增 `apps/workstation/src/core/runtime/create-music-core-runtime.ts`，把以下既有组件的 wiring 收到一个 Node-safe composition root：

- ProjectFoundation、CompositionPipeline；
- CandidateGitRepository、CandidateCleanupManager、CandidateTransaction；
- MusicCoreToolHost、MusicCoreMcpHttpServer；
- CurrentPlaybackReader、CandidatePlaybackReader。

`project-service-entry.ts` 与 `core-mcp-cli.ts` 改为复用它，入口仍分别负责 Electron/Node 消息、命令队列、事件 wire sequence、终端和 signal handling。特别是 Candidate 单调 wire sequence 继续由原来的入口层统一分配，不给 eval 新建第二个产品计数器。

Core runtime 以若干明确 capability 暴露给受信任宿主：

```ts
interface MusicCoreRuntime {
  readonly projects: ProjectHostCapability;
  readonly candidates: CandidateHostCapability;
  readonly tools: MusicCoreToolInvoker;
  start(): Promise<McpRuntimeDescriptor>;
  close(): Promise<void>;
}

interface ProjectHostCapability {
  // 复用 ProjectFoundationPort 的 create/open/saveAs/recover/close
  // 以及只读 readCleanCurrent/getProjectId；不暴露 GitAdapter。
}

interface CandidateHostCapability {
  // 复用 CandidateControlPort；另提供 readState、onStateChange、
  // readCandidateComposition、readCandidatePlaybackReference。
  // 不暴露 CandidateRecord、worktree path、mutation lease 或 repository。
}
```

这是 capability 形状草图，不是空接口实现；实际类型应从现有 Port 推导，避免手抄所有业务方法。以 `@agent-music/workstation/core-runtime` package export 对 eval 开放这一个入口，不允许 eval 跨目录导入几十个 Core 内部文件。该入口另导出无 I/O 的 `analyzeCanonicalMusic(source)`，内部复用 CompositionPipeline 的最终校验，返回稳定的 validation 与规范化音乐事件/播放事实，不泄漏 scopeMapping/parser 内部对象；这样离线重评分无需启动 Core，也无需 grader 深导入 compiler。

审批依赖必须由宿主显式提供：产品保留当前自己的 confirmation 实现，CLI 使用 terminal，eval 使用 ScriptedUser。装配函数不能默认 auto-approve，避免“开发默认值”变成权限语义。

`close()` 的契约要覆盖 pending Operations 的取消/settlement、HTTP stop 与 project lock release，错误聚合返回；不能简单依赖 server.stop 等于业务 Operation 已结束。复用 ToolHost 的 cancelOperation 语义，并补上 host-only Operation 观测/排空能力。它不增加 MCP tool，也不授权模型触发 Core teardown。

### 12.2 Agent：复用 createAgentService，增加三个宿主注入点

当前 `apps/agent/src/index.ts:createAgentService` 固定构造文件 settings store 与 runtime factory。建议增加：

1. 可选 `executionSettings`：仅 `getActiveModelConfig()` 与 `getMaxRepairAttempts()`；默认仍用 AgentSettingsStore。eval 使用冻结的内存配置，API key 从环境获取，不落 settings.json。
2. 可选 `diagnostics`：结构化只读观测，默认关闭。factory、DynamicOpenAiChatModel 和 Workflow 共享同源 observer；不在普通 AgentEvent 中塞原始 tool result。
3. 可选、经注册的 `runtimeProfile`：先保留默认 profile；后续用于 prompt/skill 消融。默认仍加载生产 prompt/skills。不得通过 profile 绕过 MCP、repair tool filters 或扩展工程权限。

这些注入点都由现有 factory 消费，eval 不手工 new 一套另有行为的 Strands Agent。模型之外的代码改动用对应源码/build 版本跑 experiment；不能用一个任意 prompt override 声称模拟了另一份未加载的代码。

配置示意：

```json
{
  "id": "baseline",
  "provider": {
    "endpoint": "https://provider.example/v1",
    "model": "configured-model",
    "apiKeyEnv": "MUSIC_EVAL_API_KEY",
    "parameters": { "temperature": 0.4 }
  },
  "profile": "production-default",
  "maxRepairAttempts": 2
}
```

该 endpoint 只是示意，不是可直接运行的配置；温度和 repair 数是配置示例，不是推荐 benchmark 标准。manifest 保存去敏配置和 hash，不保存解析后的 secret。

### 12.3 终态之后必须等待 settlement

现有 Workflow 的正常路径会先经过 `runInvocation` 的 finally 执行 `runtime.dispose()`，再发 executionCompleted/Failed；但 terminal event 仍早于外层 settlement.finally 清除 active。不能把 terminal callback 当成所有生命周期动作已结束，更不能据此在同一回调中立即启动下一轮。

新增 host-only `AgentWorkflow.waitForIdle()`，通过 AgentService 同名方法代理，等待当前 execution 的 settlement，保留 rejection。它不是新的 AgentCommand/Renderer 协议。修改 `AgentServiceWorkflowPort` 时同步迁移现有 test doubles。

一次 turn 的受信任驱动顺序：

```text
先注册并缓冲 AgentEvent sink
 → AgentService.handle(agent.message.send)
 → 拿到 accepted executionId，并关联已到达的事件
 → 等待 terminal，或者预算/worker failure
 → await service.waitForIdle()
 → 等 Core 所有相关 Operation 的 commit settle
 → 捕获本轮稳定快照
```

terminal 缺失、settlement reject 或 rollback failure 不能当“静默完成”。主进程 watchdog 防止这些等待无限悬挂。

### 12.4 不改的边界

- 不向 `packages/contracts/src/agent.ts` 添加原始 trace/usage/SDK 事件。
- 不让 Grader 依赖 Strands SessionManager 的私有文件格式。
- 不新增模型可见的 eval、读取 worktree、直接 accept 等工具。
- 不为评测绕过 CandidateTransaction、Zod 或 Git。
- 不重写 ABC parser、MIDI compiler、session manager 或通用 retry loop。
- 不把 checker、hidden oracle、human score 放进 Agent prompt。

## 13. 观测实现：SDK 原生事件 → 自有 diagnostics → eval artifact

### 13.1 已核实的本地 SDK 能力

检查的是安装在本仓库的 `@strands-agents/sdk@1.16.0` 声明，而非只看最新版网站：

- `AgentResult.metrics?: AgentMetrics`、`traces?: AgentTrace[]` 存在。
- `AgentResult.toJSON()` 明确排除 metrics、traces、invocationState。
- `modelMetadataEvent` 有可选 usage 和 metrics。
- `beforeToolCallEvent` 有 toolUseId/name/input；`afterToolCallEvent` 有 result/error。
- `Usage` 有 inputTokens/outputTokens/totalTokens 与可选 cache 计数。

声明验证不等于 provider 集成验证；实施时必须用 fake SSE 和一次可选真实 provider smoke 验证事件顺序、取消路径及 usage 可用性。

### 13.2 一个观测源，不做双重计数

在 `DynamicOpenAiChatModel.stream()` 装饰当前真实 delegate：

```text
读取这次调用的实际 model config
 → 发 model.callStarted（配置去敏、独立 modelCallId）
 → 原样消费/yield delegate 事件，归档 metadata usage
 → finally 发 model.callEnded（success/error/aborted，usage completeness）
```

该层最接近实际配置选择，适合逐调用归因。provider/SDK 内部 retry 若不可见，显式标明 `attemptCoverage=unknown`，不伪造 request 数和完整计费。

runtime factory 装饰 `agent.stream()`，将 typed SDK tool/message 事件转为自有 DTO；正常 return 时显式导出 `result.metrics?.toJSON()` 作为对账摘要。SDK accumulated usage 和逐调用 usage **不能再次相加**。多个 metadata 的语义用 adapter 测试确认，按 modelCallId 汇总为一份 usage observation，而不是每来一个片段就累加。

Workflow 在每次 factory.create 时传入 `{executionId, invocationId, repairMode}` 上下文；repair 的每次新 runtime 有不同 invocationId，同一 executionId。runtime/model/tool 的关联由闭包/显式上下文完成，禁止用一个可变全局 currentExecutionId。

### 13.3 事件契约

```ts
interface DiagnosticContext {
  readonly executionId: AgentExecutionId;
  readonly invocationId: string;
  readonly repairMode: boolean;
}

type UsageObservation =
  | { readonly status: 'reported'; readonly value: NormalizedUsage }
  | { readonly status: 'missing'; readonly reason: string };

interface AgentDiagnostics {
  record(event: AgentDiagnosticEvent): void;
}
```

`AgentDiagnosticEvent` 实现为严格 discriminated union，至少含：

- execution started/settled、invocation started/ended；
- model call started/ended，实际配置 hash、usage、时延、错误类别；
- model message（只保留允许的 text/tool-use 内容）；
- tool started/ended，toolUseId、工具名、去敏 input/result；
- repair scheduled。

不保存隐藏 reasoning/chain-of-thought，不要求 provider 输出它。事件带版本与 source-local sequence，eval recorder 再追加 trialId、全局日志 sequence、单调时钟 elapsedMs。工具/模型 ID 决定关联，不靠时间戳猜因果。

factory 捕获未知工具与错误调用；malformed tool JSON 若在 provider adapter 解析前失败，记录 model error/未解码调用证据，不伪造为一次经过 Core schema 的调用。Core host observer 只代表实际抵达业务边界的调用，不能作为 schema 尝试数的唯一来源。

### 13.4 可靠性、隐私与性能

- observer 同步只做浅 DTO 捕获和入队；禁止在 SDK event callback 中等待文件写入、模型 judge 或嵌套等待 cancel，否则可能死锁/扭曲时延。
- DTO 在捕获时固化，不能保存随后会被 hook 改写的可变 SDK 对象引用。
- Async JSONL writer 单写入者；显式 flush。队列溢出/磁盘错误记录 collector failure，eval 判 invalid/incomplete，不能继续把部分日志当完整成绩。
- 产品 observer 失败不改变作曲业务；eval supervisor 看到 recorder failure 后请求受控取消。本例的 validity 为 invalid，不是 Agent 任务能力失败。
- 不发原始 headers、API key、instanceToken；URL 去掉 credential/query secret。大 ABC/result 存成带 hash 的 blob 引用，不在 JSONL 重复铺开。
- usage 缺失时成功率仍可评分，成本标 unknown；不能因缺少计费 metadata 让成功变失败，也不能推导免费。

## 14. Case、驱动和 trial 生命周期

### 14.1 Case 与 oracle 分离

```ts
interface EvalCase {
  readonly schemaVersion: 1;
  readonly id: string;
  readonly fixtureId: string;
  readonly turns: readonly EvalTurn[];
  readonly approvals: readonly ApprovalRule[];
  readonly budget: TrialBudget;
  readonly oracleId: string;
}

type EvalTurn =
  | { readonly mode: 'generation'; readonly text: string }
  | {
      readonly mode: 'scopedEdit';
      readonly text: string;
      readonly scope: TaskScope;
    };

type ExpectedOutcome = 'readyCandidate' | 'unchanged' | 'rejected' | 'cancelled';
```

case.json、oracle.json 均 schema 校验；worker 的 Agent driver 只得到可见消息/Scope 和用户动作，不把 oracle/rubric 传给 model factory。oracle 指定各 turn 的必要 assertions、outcome 与 grader。M0 用版本化的有限 checker 集合，不先开发任意 JS/YAML 表达式执行器。

示例 case：在现有 16 小节工程里仅编辑鼓轨第 9–16 小节。TaskScope 的 tick 范围由 fixture 的 meter map 计算，不把“小节 9”粗暴乘一个全局常数。复杂变拍/选区延音 fixture 必须显式给出预期边界。

- generation：不预建 Task；Agent 自行 submitGenerationPlan，经过真实 confirmation/Operation 后获得 Task。
- scopedEdit：driver 模拟 UI，调用真实 candidates.startTask，再通过现有 agent.message.send 的 `{taskId,candidateId}` bootstrap 传给 Agent；不复制 envelope 或授权状态。
- 多轮：同一 trial 复用 session 与该工程/Candidate，严格等前一轮 settle 后继续。除 case 明确模拟用户 Accept，否则不自动提交 Current。

### 14.2 ScriptedUser 不是业务裁判

实现现有 GenerationPlanConfirmationPort/ScopeExtensionConfirmationPort，基于 operation 类型、请求 Scope 与规则次序返回 approved/rejected/cancelled，或者等到明确事件后决策。

每条规则声明匹配条件、触发点和最多消费次数；未知请求默认 rejected 并记 unexpected interaction，不能无限自动批准。每个 operationId 只消费一次决策；重复调用仍由真实 ToolHost 指纹/幂等逻辑处理。

不按真实 wall-clock sleep 100ms 来决定取消；优先用“首次成功 replace 后”“计划 pending 后”等业务触发点。observer 通知控制队列后异步调用 service cancel，不在工具回调内 await 正在执行自身的 settlement。

### 14.3 Fixture 建立

fixture 保存合法 Canonical ABC、音乐 annotations 和可选 session 前置脚本，不保存带绝对路径的 `.git/worktrees` 或锁。

在 trial 私有目录中：ProjectFoundation.createProject → 关闭 → trusted fixture loader 写 fixture ABC 并建立本地 baseline commit → openProject 验证 clean Current。manifest 由生产 createProject 生成，不手写假的 projectId。fixture loader 只操作自身新建的私有目录；正式执行开始后，工程写入仅经 Core。

Git 配置仅限新 fixture repo；不改用户全局 config。每轮记录起始 Current revision 与起始 Candidate Ready authority（如有）。局部编辑的 task baseline 是当时的 Candidate，不总是最初 Current。

### 14.4 完整生命周期

```text
preflight     检查环境、配置、case、fixture 可编译、预算和可用 secret
prepare       建私有 trial root，设置 paths，启动共享装配的 Core runtime
baseline      记录 clean Current，建立 session，拍 before snapshot
execute       脚本驱动一轮/多轮，真实 AgentService + HTTP MCP
settle        terminal + waitForIdle + Operation settlement
capture       保存每轮 Ready authority、MIDI、状态和最终 Current
shutdown      Agent shutdown → Core close → flush recorder
seal          原子写 complete manifest；校验 artifact hashes
grade         只读密封的 artifact，执行 deterministic graders
report        聚合 case/trial/variant，生成 JSON + HTML
```

M0 只在稳定边界采 authority：before turn、after turn Ready/rollback、final Current。editing 状态的 `readCandidateComposition()` 当前不会返回内容，不用文件路径绕过它；中间失败证据先保留工具 input/result/错误。若将来必须评分每次中间写入，再单独设计受控只读 checkpoint，不为首版开放任意 worktree 读取。

Core Operations 异步提交，HTTP tool 返回不总等于业务完成。对实际观察到的 operationId 用真实 getOperation 等待终态；host-only registry snapshot 用于核实不存在未被 Agent 追踪的 pending。采集/teardown 调用标 origin=harness，不能混进 Agent 工具正确率和工具成本。

### 14.5 预算与取消

TrialBudget 最少含 wallTimeMs、maxModelCalls、maxToolCalls、maxReportedTokens、shutdownGraceMs。CLI 可另设整批 maxTrials 和估算费用上限。参数显式写入 manifest。

- 模型/工具边界到达预算后请求受控 cancel；wall-time 由父进程独立 watchdog 兜底。M0 调用次数/token 预算属于取消阈值，异步通知和在途调用可能产生 overshoot，实际超额须报告；不冒充严格的请求前硬限流。未来若要硬限流，应新增独立的 execution budget policy，而不是让只读 diagnostics 修改工具输入或抛错终止业务。
- tokens 在 provider 返回 usage 前不可精确阻止；单次请求的 max output 由 provider 参数限制。缺失 usage 时 token cap 只能是软保护，不能宣称硬美元上限。
- 先调用真实 service.cancel/shutdown，给现有 rollback 流程宽限；失败/挂起后才终止自己创建的 worker 进程树。
- Windows 使用可验证的自有进程树终止策略，不能只假设 POSIX SIGTERM 能杀掉 Git 子进程。
- worker 强杀同时失去其 Core，因此不声称完成了产品 Agent-loss reconciliation。保留私有目录和 partial artifact；后续 fresh runtime 的恢复结果单列。真正 Agent 子进程退出而 Core 存活的测试属于 desktop smoke。
- 不盲删失败 worktree/lock；仅在确认子进程结束后清理自有目录。恢复失败隔离残留并记录路径，不把 cleanup uncertain 写成成功。

## 15. Artifact 与 Grader 的具体实现

### 15.1 三个结果维度分开

```ts
type ExecutionOutcome =
  | 'completed'
  | 'failed'
  | 'cancelled'
  | 'budgetExceeded'
  | 'workerCrashed';

type EvaluationValidity = 'valid' | 'incomplete' | 'invalid';
type TaskVerdict = 'pass' | 'fail' | 'unknown';
```

预期用户取消的 case 可以 execution=cancelled 且 taskVerdict=pass。因 provider 故障失败的 trial 保留端到端 fail 和 infra attribution。缺失必要状态证据时 verdict=unknown；不将 unknown 从报告里静默剔除以提高成功率。cleanup failure 另存，不覆盖已经观察到的越权或任务失败。

### 15.2 本地文件布局

```text
.eval-runs/<experiment-id>/
  experiment.json                 # case/config/code/grader 版本与预算
  trials/<trial-id>/
    manifest.json                 # 最终密封结果、complete/partial、hashes
    trace.jsonl
    blobs/<sha256>                # 去敏的大消息、ABC/tool content
    turns/01/
      before.json
      after.json                  # 状态、revision、authority 引用
      candidate.abc               # 只有观察到 Ready 才标 validated
      candidate.mid
    final-current.json
    grades/<grader-set-hash>.json
    audio/<renderer-hash>/...
  reports/<comparison-id>/...
```

working project/runtime/session 位于私有 scratch，不是可分享 artifact 的一部分。`.eval-runs/` 默认 gitignore；失败试验不上传任何内容。

单个 manifest 用临时文件 + rename 完成；进程死亡时仅有 partial 文件，重跑生成新的 trialId，通过 rerunOf 关联，不覆盖旧结果。grade/render 产生新版本派生物，不修改原始 trial artifact。模型执行不做跨 trial 输出 cache；重评分与相同输入/renderer hash 的重渲染才可复用派生缓存。

### 15.3 M0 确定性 grader

以一份 ObservationBundle 给全部 grader，统一由权威 ABC 编译成 NormalizedMusicView，避免每个 grader 写一套解析：

1. `outcome`：Ready/unchanged/rejected/cancelled 是否符合本题。
2. `composition-valid`：最终 compileFinalCanonical、合法 MIDI 和 map。
3. `requested-properties`：用户显式 BPM/meter/measure count 等。
4. `scope-preservation`：比较任务基线与结果的非授权音乐语义。
5. `required-change`：需要修改时确实有目标变化；生成题有任务要求的非空音乐。
6. `current-integrity`：未经显式 Accept，Current revision/authority 不变。
7. `lifecycle`：无活动 Task/悬挂 Operation；取消符合 task checkpoint。
8. `usage-summary`：报告 token/调用/耗时与 completeness，不判音乐成功。

不同 case 只选择适用 assertions，不能让“咨询任务没有 Candidate”被误判。scope-preservation 中跨边界延音的规则先由少数 golden fixtures 固定，再扩展覆盖。

所有检查输出 evidence reference（artifact path/hash + event sequence 或音乐 tick range），而不是只有 true/false。grader 自身 throw 记 graderError/unknown，不算 Agent 失败。用独立 MIDI decoder/golden event fixture 对关键编译检查交叉校验。

### 15.4 音频阶段的实际接入

当前 WAV 实现可接收 canonicalAbc，并不依赖 Current revision；应把 `createAbcjsWavRenderer` 从 CurrentExportAdapter 模块提取到独立 `abcjs-wav-renderer.ts`，产品 export 与 eval render page 共用。同样复用现有 wav-encoder，不让 eval 调用 desktop 文件保存对话框或 export.writeFile。

eval 的专用受控本地页面加载被允许的 artifact ABC 和固定本地 soundfont，调用同一 renderer；Node worker 不直接假设 AudioContext 存在。soundfont 资源需要离线准备与许可/hash 校验，禁止首个试验悄悄从网络拉取可变默认音源。

render manifest 标记 renderer=abcjs、ABC/source hash、soundfont/assets hash、采样率与版本。该音频适合跨 Agent variant 比较，不作为 SpessaSynth 播放一致性的证据。SpessaSynth 的音色、Candidate source 切换与实际播放继续走原有 playback smoke。

## 16. 文件级实施顺序与验证

| 单元 | 预计变更位置 | 必须证明 |
| --- | --- | --- |
| S1 共享 Core 装配 | 新 core/runtime；迁移 project-service-entry、core-mcp-cli；package export | 旧 MCP/CLI/Candidate 回归不变；wire sequence 单源不变；无 Electron import 进入 Node runtime |
| S2 Agent 可观测性 | agent index、factory、Dynamic model、Workflow、Service；新增 diagnostics DTO | 结果/工具行为相同；metrics 正常/取消/异常采集；repair 不重复累计；waitForIdle 等待 dispose |
| S3 最小 runner | 新 apps/eval package、worker、case loader、fixture、ScriptedUser、artifact writer | 1 个生成 + 1 个局部编辑 + 1 个拒绝 + 1 个取消贯通；进程和目录隔离 |
| S4 评分闭环 | 8 个 deterministic grader、golden artifacts、compare/report | 无修改/空白作品不冒充成功；unknown 不冒充 pass；可离线重评分 |
| S5 扩展数据集 | 12 个起步 case，后扩 48；real-model suite | 多轮正确复用 Candidate/session；真实 baseline 可解释且可复跑 |
| S6 音乐听评 | 提取 abcjs renderer、本地 render page、评审包 | 不 Accept、不改变 Current；固定音源；清楚区分音频失败和 Agent 失败 |

S1/S2 是为生产与 eval 建立同源接口，不是把领域代码搬到新的大 package；后续若独立 core package 有真实需求再另立重构，不让 eval 项目顺带承担全仓迁移。

### 必须覆盖的 harness 自测

- 两个 worker 并发时工程、descriptor、session 无串用。
- 脚本化 fake provider 驱动真实 MCP，schema/授权错误能被记录。
- generationPlan 重复 operationId 不重复消费确认或创建 Task。
- repair 的 invocation 新 ID、相同 executionId，usage 不漏不重。
- 正常 terminal 前已完成 invocation dispose，但 active 尚未清除时 driver 不重入；dispose/rollback 抛错不会挂死整批。
- 工具中途取消、等待人工决策时取消、模型卡住、worker crash 均有有界终止。
- 多 Task Candidate 的第二轮取消保留第一轮成果。
- recorder 失败、grader 失败、provider usage 缺失各有正确分类。
- 相同 artifact 的 grader 重跑结果确定；A=A 音乐对照不因左右顺序得不同结论。
- 导出的分享包不包含 key/token/runtime descriptor 或本机 session 私有数据。

普通 `pnpm test` 只跑上述 deterministic/fake-provider 测试。真实模型套件必须单独显式调用，不在所有开发者机器/普通 CI 自动扣费。root Vitest 已发现 `apps/*/vitest.config.ts`，因此 apps/eval 的普通 config 严格排除 real-model cases，另设 real config/CLI。

首个可验收交付定义为：**用同一个生产 AgentService/Core 装配跑完 12 个真实任务，产生可离线重评分的完整 artifact，并能指出 challenger 相对 baseline 哪些题改进/回退、成本是否可比**。不把听评平台、复杂在线 telemetry 或“一个漂亮的总分”作为最小闭环前提。

