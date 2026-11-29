<p align="right">
  <a href="./README.md">English</a> · <strong>简体中文</strong>
</p>

# Sightline

**同一个仓库，不同的 Agent，不同的规则。**

在同一个仓库、同一个工作目录下，直接比较 DeepSeek Harness 实际加载了哪些工作区指令，以及 Codex 和 Claude Code 按各自规则会加载哪些指令。

**0.2.0 新功能**　可以在 Web 面板或聊天中比较两个目录，查看哪些文件被跳过、哪些只读取了一部分，以及哪些规则尚待触发。

## 为什么需要 Sightline

一个仓库可能同时存在：

- `AGENTS.md`；
- `CLAUDE.md`；
- 嵌套目录中的局部指令；
- 用户级全局指令；
- `.claude/rules/`。

DeepSeek Harness、Codex 和 Claude Code 并不会以完全相同的方式发现和加载这些内容。

结果是：

> 你以为一个仓库只有一套 AI 指令，实际上不同 Coding Agent 看到的可能是三套不同的有效指令面。

Sightline 把这种原本隐藏的差异放到一张表里。

## 你会看到什么

```text
Same repo. Different agents. Different rules.

                    DSH        Codex       Claude
                  Observed    Predicted    Predicted
AGENTS.md             ●           ●
CLAUDE.md              ●                       ●
packages/api/AGENTS.md ●           ●
.claude/rules/always.md                         ●
```

DSH Web 面板在每个 Agent 的列头说明证据来自会话观测、加载规则预测，或当前不可用。文件格单独显示已加载、未加载或加载状态未知。跨目录比较时先显示变化，展开 **Current directory matrix** 即可查看起始目录的逐文件明细。

在 0.2.0 中，面板和 DSH 的工具回答都会在文件旁列出 Codex 优先选择的文件、部分读取的字节数与总字节数，以及 Claude 哪条规则要等到读取匹配文件时才可能生效。即使目前没有 Agent 加载，该条件规则也会独占一行。

共同来源的相对顺序相反时，面板会列出两个 Agent 各自的顺序。DSH 一列按当前会话可见的指令变更排列。Codex 候补文件名与项目字节预算的配置方式见[宿主配置示例](docs/DSH_HOST_TOOL.md#codex-prediction-settings)。

| Agent | 证据类型 |
| --- | --- |
| DeepSeek Harness | 在可用时，从当前 DSH Session 的持久化 typed instruction provenance 中获得 **Observed** 证据 |
| Codex | 根据公开规则与本地文件推导 **Predicted** 结果 |
| Claude Code | 根据公开 memory / rules 语义与本地文件推导 **Predicted** 结果 |

Sightline 不会把预测结果包装成运行时观测事实。

## 安装

Sightline 0.2.1 支持 DSH `0.1.1-rc.2` 和 `0.2.2-rc.5`，后者需要 Node.js 24.9 或更高版本。将[安装包](https://github.com/Charlie-Wang-03/dsh-sightline/releases/download/v0.2.1/dsh-sightline-0.2.1.tgz)和[校验文件 SHA256SUMS](https://github.com/Charlie-Wang-03/dsh-sightline/releases/download/v0.2.1/SHA256SUMS) 下载到同一目录。

在下载目录核对安装包。Linux 用户运行 `sha256sum -c SHA256SUMS`，macOS 用户运行 `shasum -a 256 -c SHA256SUMS`。PowerShell 用户运行 `Get-FileHash ./dsh-sightline-0.2.1.tgz -Algorithm SHA256`，将输出的哈希值与 `SHA256SUMS` 中的值比对。

校验一致后，在同一目录安装插件并启动 DSH Web。

```sh
dsh plugin --profile web add ./dsh-sightline-0.2.1.tgz
dsh web
```

## 使用

在 Web 中选择 Git 仓库里的一个目录，然后问：

```text
用 Sightline 看看，在当前目录工作时，各个 Agent 会读哪些指令文件？
```

面板里每个指令来源占一行，每个 Agent 占一列。安装时如果看到 peer 依赖提示，可以按[安装检查](docs/PACKAGING.md#host-peer-dependency-notice)确认插件是否已加载。

Sightline 会基于同一个实时 Session `cwd` 与同一个仓库根目录解析三列结果。

使用 DSH Web `0.2.2-rc.5` 时，在聊天中展开本轮的耗时摘要（英文界面显示 **Completed in …**），再展开 **Called tools**，即可看到 Sightline 面板。刷新页面后也可以从这里查看已保存的报告。

安装 Sightline 后，可以问「用 Sightline 比较当前目录和仓库里的 `packages/api`」。工具参数为 `{"compareTo":"packages/api"}`，也可以用 `.` 指定仓库根目录。面板和工具回答都会列出各 Agent 的来源增减和共同来源的相对顺序变化。DSH 的观测绑定当前会话，另一个目录显示 `Unavailable`。[目录比较说明](docs/DSH_HOST_TOOL.md#compare-two-directories)

## Sightline 的功能

1. **Discover**：发现与三类 Agent 相关的指令来源；
2. **Resolve**：分别得到三类 Agent 的有效指令面；
3. **Compare**：使用确定性的结构规则比较差异；
4. **Visualize**：在 DSH 中展示一致、分歧与未知状态。

首个版本刻意不做：

- 指令质量评分；
- LLM 语义冲突检测；
- 自动重写或同步 `AGENTS.md` / `CLAUDE.md`；
- token 优化；
- CI drift gate；
- 对模型是否真正遵循某条指令作保证。

## 架构

```text
live DSH tool call + workspace
            |
            +---- exec.agent.session ----> DSH adapter ------ Observed ----+
            |                                                              |
            +---- ctx.fs ---------------> Codex adapter ---- Predicted ----+--> canonical report
            |                                                              |
            +---- ctx.fs ---------------> Claude adapter --- Predicted ----+
                                                                           |
                                                                           +--> model-facing projection
                                                                           +--> DSH Web ToolView
```

不同 Agent 的发现与优先级语义都封装在各自 adapter 中；比较层本身保持纯函数、与具体 Agent 无关。DSH Hosted 模式下的文件系统读取通过公开 `ctx.fs` capability 完成。

## 隐私与信任边界

Sightline 是 local-first、read-only 工具，但 **local-first 并不意味着所有 DSH Tool Result 永远不会离开本机**。

- Sightline 自身不会调用任何 Sightline 自有的远程服务；
- Sightline 不会修改工作区指令文件；
- 完整 canonical report 会作为 DSH Tool metadata 保留，供 Web ToolView 与 replay 使用，其中包含 `repositoryRoot` / `cwd` 等工作区身份信息；ToolView 可能显示绝对 Session `cwd` 与完整 diagnostic message。任何能够访问该 DSH Web Session 的人都可能看到这些信息，其访问控制由 DSH Web 自身负责；
- 发送给模型的文本包含来源、证据类型、加载状态、逐文件的选择原因与字节数，以及诊断代码。默认省略绝对工作区路径和完整诊断消息；
- 这部分 model-facing output 与其他 DSH Tool output 一样，由当前 Session 配置的模型 / Provider 处理；
- Sightline 不会把指令文件正文上传到 Sightline 自有服务。

完整边界见 [`docs/PRODUCT_CONTRACT.md`](https://github.com/Charlie-Wang-03/dsh-sightline/blob/main/docs/PRODUCT_CONTRACT.md) 与 [`SECURITY.md`](https://github.com/Charlie-Wang-03/dsh-sightline/blob/main/SECURITY.md)。

## 兼容性

Sightline 0.2.1 支持以下宿主版本。

- DeepSeek Harness `0.1.1-rc.2`；
- DeepSeek Harness `0.2.2-rc.5`，需要 Node `>=24.9.0`；
- 旧版宿主支持 Node `^22.19.0 || >=24.0.0`；
- pnpm `11.7.0`。

DSH 仍处于 Developer Preview，因此 Sightline 只声明**实际验证过的版本兼容性**，不对未验证的新版本做宽泛承诺。

Codex 与 Claude Code adapter 同样保留独立的 compatibility identity。对于 Claude path-scoped rules，如果仅凭 `cwd` 不能确定规则已经激活，Sightline 会保守地标记为 deferred，而不是猜测。

详见 [`docs/COMPATIBILITY.md`](docs/COMPATIBILITY.md)。

## 验证

当前自动化覆盖包括：

- package / bundle / client surface；
- Codex 全局、项目、嵌套、override、fallback 与 byte budget；
- Claude user / project memory 与 always-loaded rules；
- Claude path-scoped rule 的 fail-closed 行为；
- DSH durable provenance folding；
- 真实 `ToolRuntime + SessionStore + dsh-fs-local` Host 集成；
- canonical 三列表生成；
- clean-profile packed-artifact 安装与导出解析；
- browser ToolView 注册 / 渲染 smoke；
- Windows / POSIX 路径归一化。

本地验证命令：

```sh
pnpm run check
```

在开发仓库中运行 `pnpm run check:runtime` 可单独启动三套 CLI 的隔离兼容性检查。所需程序、路径配置及测试场景见[实测说明](docs/COMPATIBILITY.md#isolated-cli-check)。

## 文档

| 文档 | 作用 |
| --- | --- |
| [`docs/PRODUCT_CONTRACT.md`](https://github.com/Charlie-Wang-03/dsh-sightline/blob/main/docs/PRODUCT_CONTRACT.md) | v0.1 产品、证据、隐私与非目标边界 |
| [`docs/ARCHITECTURE.md`](https://github.com/Charlie-Wang-03/dsh-sightline/blob/main/docs/ARCHITECTURE.md) | 系统边界与数据模型 |
| [`docs/DSH_RUNTIME_SEAM.md`](https://github.com/Charlie-Wang-03/dsh-sightline/blob/main/docs/DSH_RUNTIME_SEAM.md) | DSH authoritative provenance seam |
| [`docs/DSH_HOST_TOOL.md`](docs/DSH_HOST_TOOL.md) | live Session ownership 与文件系统绑定 |
| [`docs/COMPATIBILITY.md`](docs/COMPATIBILITY.md) | resolver / runtime compatibility identity |
| [`docs/PACKAGING.md`](docs/PACKAGING.md) | npm / bundle 打包与 clean-profile 验证 |
| [`docs/RELEASE_CHECKLIST.md`](https://github.com/Charlie-Wang-03/dsh-sightline/blob/main/docs/RELEASE_CHECKLIST.md) | v0.1 公开发布 Gate |

## 贡献

欢迎高质量 Issue 和聚焦的 Pull Request。进行非小型修改前，请先阅读 [`CONTRIBUTING.md`](https://github.com/Charlie-Wang-03/dsh-sightline/blob/main/CONTRIBUTING.md) 与 [`AGENTS.md`](https://github.com/Charlie-Wang-03/dsh-sightline/blob/main/AGENTS.md)。

安全问题请按 [`SECURITY.md`](https://github.com/Charlie-Wang-03/dsh-sightline/blob/main/SECURITY.md) 的方式报告。

## License

MIT，见 [`LICENSE`](LICENSE)。

## 项目关系

Sightline 是 DeepSeek Harness 生态中的独立社区项目，并非 DeepSeek 官方产品；除非 DeepSeek 官方明确说明，否则不代表任何官方认可或背书。
