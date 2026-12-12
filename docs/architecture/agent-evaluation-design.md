# Music-Harness evaluation 开发计划

更新日期：2026-10-22。

状态：生产接口级执行链已实现。当前下一阶段接入 Langfuse 观测与评分导出。真实模型 baseline、长对话能力评测和音乐听评尚未完成。

本文替代早期的进程内 Agent/Core 装配方案。使用方法见 [eval README](../../apps/eval/README.md)。文中的后续接口和配置均为计划，不表示已经可用。

## 1. 目标与不变边界

评估对象是 Music Harness 的实际执行行为，包括模型、prompt、skills、上下文管理、工具、权限、MCP、Electron 进程和消息传输。模型能编曲但工具结果未正确返回，或 Candidate Ready 事件未抵达生产接口，都不能算产品任务成功。

主 eval 只通过正常桌面应用的 `window.agentMusic` 发送命令和接收结果。它不创建另一套 AgentService/Core，不直接调用 Workflow，不改变生产审批策略。每个 trial 使用独立的本地目录、工程和 session。隔离数据不等于替换执行实现。

覆盖边界是 preload 及以下的生产接口。React 控件、文本投影、焦点、可访问性和实际听音不属于这一层。Renderer 契约测试和少量 UI E2E 单独覆盖这些职责，不要求每个编曲用例操作 UI。

Langfuse 接入放在当前阶段，用于 trace、session、scores 和实验结果查看。生产执行、本地音乐产物和领域 grader 继续由本仓库负责。Langfuse 不作为作曲或本地评分成功的前置依赖。

## 2. 已完成状态与已知限制

### 2.1 已完成

| 能力 | 当前实现 |
| --- | --- |
| 生产接口驱动 | `apps/eval/src/runner/desktop-driver.ts` 启动正常 Electron 构建，通过 DesktopBridge 请求与订阅事件 |
| 真实进程 | Main、ServiceSupervisor、Agent 子进程、Core Utility Process、HTTP MCP 保留生产实现 |
| 数据隔离 | 每 trial 独立 `AGENT_MUSIC_HOME`、工程、浏览器数据和 session，不使用用户真实工程 |
| 生产诊断 | `AGENT_MUSIC_DIAGNOSTICS=1` 显式启用 Agent 本地 JSONL，默认关闭 |
| 多轮执行 | 同 trial 复用 session 和 Candidate，收到终态后查询生产执行状态，等待 idle 再继续 |
| 证据 | v2 manifest、Agent 诊断、preload 收到的事件、逐轮音乐事实、Candidate MIDI、进程 ID、部分构建文件 hash |
| 确定性评分 | outcome、Current 完整性、Scope 保持、必要修改、受保护轨道、tempo/meter、回滚、事件传播和 usage 摘要 |
| 预算 | wall time、模型调用数、工具调用数达到阈值后，通过生产取消接口停止 |
| 本地 CLI | `run` 和 `compare`，支持 case 过滤与重复 trials |

最近一轮验证通过 6 项真实桌面集成测试、11 项 eval 单元测试和 83 项 Agent 测试。桌面测试使用本地脚本模型端点，不证明真实模型能力。复现验证使用：

```sh
pnpm --filter @agent-music/eval test
pnpm --filter @agent-music/eval test:desktop
pnpm --filter @agent-music/agent test
```

现有 smoke suite 有 `generation-one-bar` 和 `cancel-during-edit`。工具错误、预算取消和两轮连续会话另有桌面集成测试。生产目前自动批准计划和扩权，eval 保持相同策略。旧的 `ScriptedUser` 和 `reject-plan` 主评测用例已移除。

### 2.2 尚未完成

- 没有真实模型 baseline。脚本模型的 token 数和工具决策不代表实际模型表现。
- 没有 Langfuse exporter，也没有完整的跨进程 OpenTelemetry trace。
- 多轮执行已可用，但没有逐轮期望、用户反馈标注、长上下文压缩评测或自适应用户模拟器。
- `compare` 仍是基础比较，重复 trials 的聚合、缺失项处理和统计置信区间需要完善。
- 没有单独的离线 `grade` 命令、版本化重评分记录、HTML 评审页面或完整 artifact hash 清单。
- 当前构建 hash 只覆盖选定入口，不是完整发布包身份。平台接入前补充源码 revision、dirty 状态、配置与 case/oracle/grader hash。
- 本地 JSONL recorder 同步追加文件，写入失败不影响业务。还需完善完整性校验、丢失报告、体积限制与异常退出证据。
- 预算是取消阈值，不是硬 token 或美元上限。在途调用可能超出阈值。
- 桌面设置接口当前固定 `maxRepairAttempts=2`，其他值由 eval 拒绝。
- 没有音乐质量 judge、固定音源渲染或盲听结果。

## 3. 当前架构与 Langfuse 职责

```text
真人输入 / eval 自动化 driver
                |
                v
window.agentMusic → preload → Electron IPC → Main / Supervisor
                                              |
                                     Agent 子进程 → 模型
                                              |
                                           HTTP MCP
                                              |
                                      Core Utility Process
                                              |
                                      Candidate / Current

生产诊断 + 接口收到的事件 + 权威音乐快照
                |
                +→ 本地证据与领域 grader
                |
                +→ 可选 Langfuse 导出
                     session / trace / observation / score
```

Langfuse 接入不增加新的 Agent loop、工具执行器或审批实现。若将来使用 Langfuse Experiments，task 函数调用同一个 DesktopBridge runner，不能在平台任务中另建 Agent。

平台负责追踪查看、过滤、标注和 scores 汇总。本地负责工程隔离、正常应用启动、MIDI 事实、Scope 与回滚校验。完整作品默认只在本地保存。

## 4. 更新后的交付顺序

| 阶段 | 状态与优先级 | 交付 | 完成条件 |
| --- | --- | --- | --- |
| P0 生产接口级执行 | 已完成基础链路 | 正常 Electron、DesktopBridge、真实进程、领域评分 | 已有桌面测试和本地证据可复现，不宣称覆盖 React UI |
| P1 Langfuse 接入 | **当前阶段，优先实施** | 版本兼容验证、身份关联、可选 exporter、session、scores、故障隔离 | 在 Langfuse 看见真实生产 execution，能回查本地 trial；关闭或断网不影响业务与本地评分 |
| P2 真实模型 baseline 与实验可信度 | P1 之后 | 12 个代表任务、重复 trials、完整版本记录、正确聚合、离线重评分 | 真实模型结果可解释，unknown 不当作成功，报告不混入脚本自测成绩 |
| P3 真实会话、多轮与长上下文 | P2 后扩展，P1 先准备 session 关联 | 可选本地会话采集、逐轮规则、反馈关联、压缩压力用例 | 早期约束、修正要求、连续修改和第二轮取消能被定位与评价 |
| P4 音乐质量评价 | 确定性与会话证据稳定后 | 任务 rubric、符号统计、固定音频、盲听与校准 judge | 指标与人类偏好校准，不把结构合法当好听 |
| P5 持续回归 | 逐步推进 | 扩到 48 个任务、holdout、失败回流、按预算定时运行 | 不污染 holdout，不上传未经允许的创作数据，不因平台不可用阻塞开发 |

P1 不以大量音乐 case 或听评完成为前提。接入后立即用于 P2 和 P3 的故障定位。不继续自建与 Langfuse 重复的 trace 浏览器和标注平台。

## 5. P1 当前阶段的 Langfuse 实施计划

### 5.1 L1 验证 TypeScript SDK 与导出方式

检查仓库锁定的 `@strands-agents/sdk@1.16.0` 与准备采用的 Langfuse JavaScript SDK、OTel exporter 的实际兼容性。官方 Strands 示例包含 Python，不能据此认定本项目可直接复制配置。

用现有真实 Electron driver 跑一个受控模型任务。验证模型和工具的 start/end、usage、取消、错误以及进程退出时 flush。核对 SDK 是否已经发出 model/tool spans，避免重复插桩和 token 双重累计。

默认优先采用原生 OTel 加 exporter。若锁定版本缺少必要能力，只在适配层将已有 diagnostics 转成 observations，并明确来源与缺失字段。不为接平台同时更换 Agent 框架或升级一批业务依赖。

验收产物包括版本组合、观测字段映射、实际收到的脱敏 trace，以及未覆盖的 IPC/Core 阶段清单。

### 5.2 L2 固定身份和跨进程关联

| 本地概念 | Langfuse 映射 |
| --- | --- |
| 生产 Agent session | Session，使用安装实例命名空间，避免不同机器 ID 冲突 |
| 一次 execution | Trace，使用稳定的 trace ID 映射 |
| 初次 invocation 与 repair invocation | 同一 trace 下独立 spans |
| 模型调用 | Generation observation，关联实际模型与 provider-reported usage |
| 工具调用 | Observation，关联 invocationId 和 toolUseId |
| case、trial、variant、构建与 grader | 版本化 metadata |
| 确定性 grader 结果 | 与 execution 或 trial 对应的 scores |
| 逐轮与整段对话评价 | 分别关联 execution 和 session，不重复累计相同分数 |

一个 trial 可以包含多个 executions。跨轮汇总不随意绑定到最后一轮，应附到 session 或明确的 trial 汇总 observation。每个执行保留本地 artifact reference 和 hash，不上传机器绝对路径或 runtime descriptor。

生产 requestId、executionId、invocationId、toolUseId 是关联依据。跨进程父子关系使用显式 trace context，不能按时间戳猜测。只在确有传播的边界声明父子 span。未完成传播的 Main/Core 记录保留关联 ID，并显示 coverage=partial。

P1 必须能把 Agent trace、preload 结果和评分关联到同一次 execution。完整 Main、Core 和 MCP 的分布式 span 可逐步补齐，不伪造为已实现。

### 5.3 L3 增加默认关闭的生产 exporter

exporter 位于生产观测接入点，不只挂在 eval runner 上。这样真人与自动化调用相同的观测代码。普通运行默认不启用远端导出，本地 diagnostics 开关保持独立。

配置采用显式启用标记、Langfuse 地址、public key 和 secret key。具体变量名在实现单元确定，本文不把未实现配置列为可用命令。凭据不进入 case、variant、manifest 或 Renderer。

L3 验收要求：

- 正常运行出现模型与工具 observations，并关联 execution 与 session。
- Langfuse 未配置、连接失败、限流或返回 5xx 时，Agent 工具结果和终态不变。
- 网络导出使用有界队列与独立重试，不在 SDK hook、IPC handler 或模型流中等待平台请求。
- 正常退出有有界 flush。超时或异常退出保留导出未完成状态，不因此强制把任务判为失败或成功。
- 本地结果保留 `exportStatus` 与失败原因。平台丢失或不完整不会被解释为零成本。
- exporter 关闭时没有网络发送；同一隐私配置下启用与关闭的生产音乐结果一致。

### 5.4 L4 写入已有 grader scores

先导出当前确定性结果，不先做 LLM judge。每个 score 包含 grader ID、grader 版本、结果、证据 hash，以及 experiment、trial 和 execution 关联。

- `pass` 与 `fail` 可用 Boolean scores。
- `unknown` 与 `notApplicable` 单独保存状态，不转换为数值 0。
- `taskVerdict`、证据完整性、usage 完整性和清理结果分别记录。
- `tokensPerSuccess` 不命名为美元成本。只有价格和 usage 口径可验证时才报货币值。
- 模型 observations 的 usage 是成本统计来源，不能再把同一份 trial usage 作为另一份模型账单累计。
- score ID 由结果关联、grader ID 和版本确定。重试不会制造重复 scores，升级 grader 产生新版本评价。

L4 验收使用同一 artifact 比较本地评分与 Langfuse scores，并验证重复导出、跨轮汇总和部分失败。领域 grader 继续在本地运行，不能依赖平台执行环境安装本项目的 parser 或 renderer。

### 5.5 L5 运行接入验收并交付配置文档

用现有生产桌面测试加以下场景：

1. 单轮生成，Langfuse 显示一次 execution 和对应工具链。
2. 两轮同 session，两个 execution traces 不互相覆盖。
3. repair 在同 trace 下有不同 invocation IDs。
4. 取消发生在 usage 返回前，成本标未知，不记为零。
5. 工具错误、IPC 结果缺失和音乐产物错误能分别归因。
6. exporter 重试和服务重启不造成重复 scores。
7. Langfuse 断网时，本地 run 和 grader 仍完成。
8. 远端接收的数据不包含 API key、instanceToken、绝对路径、隐藏 reasoning 或默认禁止的创作内容。

不要求先创建云项目或部署服务器才能通过普通单元测试。导出协议使用本地受控接收端验证；真实 Langfuse 环境再做单独集成验收。真实服务的地址、凭据与部署位置由用户选择，不在实现时擅自上传。

### 5.6 小步提交安排

| 提交单元 | 变更范围 | 提交前验证 |
| --- | --- | --- |
| L1 兼容性与配置契约 | 锁定依赖、最小观测验证、配置解析 | SDK 实际事件与取消路径测试，不重写执行链 |
| L2 身份映射 | session、execution、invocation、trial 的关联和版本 metadata | 不同 session、不同桌面实例、repair 无串用 |
| L3 exporter | 生产注入、批量导出、失败隔离、隐私过滤 | 关闭无网络，断网不影响任务，有界 flush |
| L4 scores | grader 适配、稳定 score ID、部分导出状态 | 本地与远端一致，unknown 不变 0，重试不重复 |
| L5 验收与文档 | 真实桌面加平台集成、配置与排错说明 | 生产命令、结果、trace 和 score 可相互定位 |

各单元通过后再提交。若 L1 发现原生 OTel 不兼容，先记录适配决策和覆盖限制，再实施 L2，不在中途悄悄切换到评测专用 Agent。

## 6. 隐私与本地事实来源

P1 默认只导出允许的 metadata、时间、状态、模型名、工具名、usage 和 scores。prompt、assistant text、工具参数与结果需要显式开启内容采集。ABC、MIDI、WAV、完整工程和隐藏 oracle 默认不上传。

结构化字段与自由文本分别过滤。错误消息可能包含 key、路径或作品内容，不能只靠字段名删除。需要测试嵌套工具结果和 provider 错误的脱敏行为。隐藏 reasoning 不采集。

部署优先考虑开发用自托管实例。使用 Langfuse Cloud 时明确数据区域、访问权限和内容策略。自托管也有网络传输、保留期限和访问控制要求，不能视为无隐私风险。

本地证据继续保存，平台只保存允许的副本。最小 metadata 不能支持全文 judge 时，明确提示评价不可用，不为方便评分自动扩大采集范围。用户应能关闭导出，并按配置清理本地与远端记录。

## 7. P2 真实模型 baseline 与实验可信度

在 Langfuse 接入验收后，用用户指定的 endpoint、模型和凭据执行第一份真实 baseline。不把脚本模型自测混入能力报告。

首批建立 12 个经验证可解的任务，覆盖生成、局部编辑、分段长曲、修复、取消和无需修改。再逐步扩充到 48 个任务。当前生产自动审批，计划拒绝和扩权拒绝只在对应组件契约测试中出现，不加入生产主套件。

P2 同时补齐：

- 完整 experiment manifest，包括源码 revision、dirty 状态、构建、配置、case/oracle 与 grader hash。
- 重复 trial 的按 case 聚合。当前基础 compare 不能丢弃前几次 trial，只取最后一条。
- 显式 unknown、缺失项和基础设施故障。报告端到端结果，故障归因不静默删除失败。
- 独立离线重评分命令和版本化 grade 记录，不重新执行模型。
- 完整性校验、采集失败和清理失败报告，以及更可靠的异常退出证据。
- case 配对比较、样本量、差值和按 case 聚类的置信区间。样本不足时不宣称显著提升。

每题初期运行 3 次独立 execution。内部 repair 计入同一次执行与成本。pass@1 衡量单次成功，pass^k 衡量重复一致性，pass@k 只表示多次尝试至少成功一次的潜力。

## 8. P3 真实会话、多轮与长上下文

数据采集与对话驱动分别设计。

真人会话从正常生产链路记录。默认关闭内容采集，并取得用户许可。把后续纠正、Accept、Reject、取消和重试关联到对应 execution 与 Candidate revision，但不把用户接受直接当作音乐质量真值。

固定消息序列只用于可复现回归。回放不能在 Agent 偏离原路径后代表真实用户。自适应用户模拟器是另一种实验输入，使用真实会话校准，并单独标注模型、提示词、预算与泄题审计。

P3 的评分补充包括：

- 逐轮局部要求、跨轮保留约束和用户纠正覆盖。
- 早期确定的 tempo、Scope、hook 与轨道保护是否在后续成立。
- 第二轮取消是否保留第一轮已完成 Candidate，而非回到最初 Current。
- 长对话中实际发生 context compaction 后的约束保留。
- 每次模型调用的 input tokens、峰值已知上下文、额外 repair、目标达成轮数。

当前 SDK 没有可用 compaction 事件时，先补观测或将该项标记 unavailable。不能仅根据轮数声称触发压缩，也不能把预先写好的“第 20 轮”当完整长上下文评价。

Langfuse session 用于查看和标注连续会话。评价算法、用户来源与实际生产行为仍需要本项目验证，平台不能替代这些工作。

## 9. P4 音乐质量与评分口径

### 9.1 硬约束与工具行为

任务成功来自真实环境状态和显式需求，不来自 assistant 宣称已完成，也不等同于 `finishTask.valid`。Core 拦住越权与 Agent 没有尝试越权是两个指标。

工具指标分别报告 schema 合法性、授权正确性、语义选择、首次有效写入和 repair 成功率。合理读取和 Operation polling 不按完整 gold 调用序列评分。错误调用、host bootstrap 和 eval 主动查询分开统计。

音乐硬约束包括曲长、tempo、meter、必要轨道、音符与力度合法性、Scope 外语义保持和 Current 完整性。主 grader 读取生产快照，不重新构造执行状态。独立 MIDI decoder 和 golden fixture 用于交叉校验，避免生产 compiler 与 checker 共用同一缺陷。

### 9.2 编曲与听评

rubric 覆盖意图与风格、结构发展、旋律动机、和声声部、groove、配器织体和局部衔接。每项用任务相关的锚点和可定位证据，允许不适用和弃权。

MusPy 类统计用于异常诊断与分布比较，不把音符更多、音阶一致性更高或熵更大直接当更好听。鼓轨不使用旋律轨的调性规则。

音乐质量优先做盲听成对比较。固定音源、renderer、采样率与响度处理，随机化左右顺序，保留原始音频检查静音、削波和截断。局部任务包含前后上下文，结构题不只挑最好片段。

当前 WAV 导出使用 abcjs synth，Candidate 试听使用 SpessaSynth。未来固定渲染器必须标明是哪条链路，不能把两者视为等价。当前未实现 Candidate 音频评审流水线。

文本 judge 不能依据 MIDI 宣称混音质量。模型 judge 先用人类评分校准、检验位置偏差与风格偏差，再决定是否纳入门禁。Langfuse 用于保存评审与分数，不提供未经验证的音乐真值。

### 9.3 成本与发布判断

`tokensPerSuccess` 包含失败和 repair 的已报告 tokens。任一必要 usage 缺失时，不输出假精确总成本。跨模型比较需考虑 tokenizer、缓存与价表。

权限和数据完整性先于成功率，音乐质量先于效率优化。关键家族满足预先约定的非劣范围后，才把成本下降认作改进。音乐进步不能仅由未经校准的 LLM judge 宣布。

## 10. P5 持续回归与平台扩展

在真实 baseline 和会话证据稳定后扩到 48 个任务。开发集与 holdout 按工程、动机和任务家族隔离，不只换 prompt 话术。去敏失败会话经人工验证后转为回归任务。

Langfuse datasets 和 experiments 管理是否接管本地清单，在此阶段再决定。迁移后仍使用同一个生产 driver，保留 case/oracle 版本与本地导出能力。Prompt Management 也不在 P1 引入，避免把观测接入与 prompt 行为迁移绑在一起。

普通测试不访问外部模型或平台。真实模型、真实 Langfuse 和桌面测试都显式启动，并分别报告费用、数据发送和覆盖范围。用户已授权桌面自动化，不等于授权上传作品或部署云服务。

## 11. 参考资料

1. [Anthropic agent evaluation 方法](https://www.anthropic.com/engineering/demystifying-evals-for-ai-agents)。区分 Agent 执行系统与评测系统，检查实际结果，隔离每次 trial。
2. [Langfuse Strands 集成](https://langfuse.com/integrations/frameworks/strands-agents)。原生 OTel 观测与平台映射，具体版本和 TypeScript 支持需本仓库验证。
3. [Langfuse experiments SDK](https://langfuse.com/docs/evaluation/experiments/experiments-via-sdk)。task 可调用已有应用逻辑，自定义 evaluator 产出 scores。
4. [Langfuse evaluation 概念](https://langfuse.com/docs/evaluation/core-concepts)。session、trace、observations、scores、datasets 和 experiments 的职责。
5. [Langfuse code evaluators](https://langfuse.com/docs/evaluation/evaluation-methods/code-evaluators)。平台运行环境有依赖与执行限制，本项目音乐 grader 不直接迁入该环境。
6. [Strands traces](https://strandsagents.com/docs/user-guide/sdk/observability-evaluation/traces)。OTel 配置与导出。网站版本可能高于本仓库，不能替代锁定版本测试。
7. [Playwright Electron](https://playwright.dev/docs/api/class-electron)。自动化驱动真实桌面应用。
8. [τ-bench](https://arxiv.org/abs/2406.12045)。工具、Agent 和用户交互的状态型评价方法，不是本项目可直接套用的音乐题库。
9. [MusPy metrics](https://muspy.readthedocs.io/en/latest/doc/metrics.html)。符号音乐统计与定义。
10. [音乐生成的人类偏好评估研究](https://arxiv.org/abs/2506.19085)。音乐指标需要与人类偏好校准，其结果不能直接证明本项目的符号编曲 judge 有效。
