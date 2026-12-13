# Effect Library 音色方案

## E1 至 E3 的实现

每条轨道的 `sound-config.json` 配置可以包含 `effects`。数组按信号流顺序排列，最多 8 个插槽，允许同类效果重复出现。旧工程缺少该字段时按空链处理。`id` 包含版本号，`params` 仅保存绝对整数值，省略参数使用该版本的默认值。`bypass` 默认为 `false`。示例：

```json
{
  "effects": [
    { "id": "chorus@1", "params": { "depth": 6 } },
    { "id": "reverb@1", "params": { "mix": 18 } }
  ]
}
```

- 内置 EQ、压缩、混响、延迟、合唱、饱和、失真和滤波。参数范围和六组预设见 `packages/contracts/src/effects.ts`。混响使用 [Freeverb 1.1.2](https://github.com/livejs/freeverb)，随应用分发 MIT 许可。其他处理用 Chromium 的 Web Audio 节点组合。
- 个人预设保存在本机应用的 `localStorage`。选择预设会把整条链复制到草稿。覆盖或删除库中的预设不影响已接受的工程。预设库不保存乐器、音符或混音控制，也不随工程同步。
- `listEffectOptions` 列出内置效果、控制范围和工厂预设。`getTrackSound` 读取目标轨。`setTrackEffects` 只允许在 `wholeProject` 授权的目标轨上替换完整数组，空数组清空链。只调效果时使用 `soundOnly: true`。不接受任意代码、模型或文件路径。
- 实时播放仅替换对应 MIDI 通道的直通信号，保留 SpessaSynth 原有的公共效果返回。WAV 从已接受版本读取同一组参数，使用 `processSplit` 分离有活动插槽的轨道，再通过 `OfflineAudioContext` 运行同一效果图。未启用效果时，直接把合成的立体声块编码为 PCM16。共享返回与合唱调制的相位可能不同，不保证逐采样一致。
- 每块最多 131072 帧，每个立体声浮点分轨每块最多 1 MiB。分块间保留合成器和效果器状态。启用效果时，Chromium 仍需为离线上下文分配一条全长静音单声道目标缓冲。除音源的两秒释放时间外，延迟链最多额外渲染 30 秒，其他链最多额外渲染 5 秒，末尾静音会裁掉。Standard MIDI 不包含音频效果。

## 产品概念

音色系统由 **Instrument** 和 **Effect Chain** 两部分组成。

- **Instrument** 决定音轨如何发声，例如钢琴、贝斯、鼓或合成器。它表示音源及其自身配置，可以对应 SoundFont、采样器或合成器预设。
- **Effect Chain** 决定 Instrument 产生的声音随后经过哪些处理。Effect Chain 按顺序引用 Effect Library 中的一个或多个 Effect。

例如：

```text
Bass Instrument
→ Compressor
→ Saturation
→ EQ
```

## Effect Library

**Effect Library（效果器库）** 保存可跨项目复用的效果器资产。

每个 Effect 包含：

- 音频处理逻辑；
- 可调参数定义；
- 默认参数值；
- 不可变的版本标识。

例如 Reverb 可以定义 decay、pre-delay、damping、wet 等参数；Compressor 可以定义 threshold、ratio、attack、release 等参数。

Effect 独立于具体项目，可以被不同项目和音轨复用。项目引用明确的 Effect 版本，以保证旧项目能够稳定复现原有声音。

Effect 可以由系统内置，也可以在后续由 Agent 创建。Agent 创建新的 Effect 时，可以编写新的 DSP 处理逻辑、定义参数并设置默认值；验证通过后进入 Effect Library，并可以像内置效果器一样挂载到任意音轨。

## 项目中的音色配置

项目文件只保存每条音轨的 **Instrument 配置** 和 **Effect Chain**，不复制完整的 Effect 实现。

```text
Effect Library
├── Reverb A@1
├── Compressor B@1
├── Chorus C@2
└── Agent Effect D@1

Project
└── Track
    ├── Instrument: Bass Preset A
    └── Effect Chain
        ├── Compressor B@1
        └── Agent Effect D@1
```

项目保存的是“这条轨道使用什么音源，以及声音经过哪些效果器”；Effect Library 保存的是“效果器本身如何处理音频”。

## Audio Runtime

Instrument 和 Effect Chain 都属于项目的音色配置，不直接等同于底层音频引擎参数。

播放时由 Audio Compiler / Runtime Adapter 根据项目配置加载对应 Instrument 和 Effect，并构建底层 Runtime Audio Graph：

```text
Track Music Events
        ↓
Instrument
        ↓
Effect Chain
        ↓
Audio Compiler / Runtime Adapter
        ↓
Runtime Audio Graph
        ↓
Audio Output
```

因此项目层不依赖某个具体音频引擎的内部对象或参数格式，底层 Runtime 可以独立替换。

## 长期扩展

音色能力可以从选择 Instrument 和组合现有效果器，逐步扩展到 Agent 自主创建效果器。最终 Agent 可以通过真实 DSP 参数和新的处理算法完成 sound design，并把生成的 Effect 作为新的可复用资产沉淀到 Effect Library。
