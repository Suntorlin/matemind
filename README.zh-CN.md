<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/brand/assets/matemind-lockup-dark.svg">
  <img alt="Matemind" src="docs/brand/assets/matemind-lockup.svg" width="360">
</picture>

[English](README.md) | 简体中文

# Many sessions. One agency.

**你只管说要什么。你的 AI 员工去做，要你拿主意的再来找你。**

你的 AI 编程团队的大副。

**[在线体验演示 →](https://suntorlin.github.io/matemind/)** 在浏览器里直接运行，使用演示数据，不用安装，也不调用 AI。 <!-- public-safety: allow -->

[![播放宣传片：Many sessions. One agency.（12 秒，有声音）](docs/assets/film/cover.png)](https://suntorlin.github.io/matemind/film/matemind.mp4) <!-- public-safety: allow -->

<sub>点图片播放宣传片：12 秒，有声音。</sub>

> **中文和英文。** Matemind 第一次打开时用浏览器的语言，在 我 → 设置 → 语言 里改。英文还有两处没做好：只有写出员工的名字，才会直接派给他，其余的先给主管，由他再分；手机通知还是中文。

## Matemind 是什么

你面对的是一小队 AI 员工。每位员工都在你自己的机器上跑真实的 agent 会话（Claude Code、Codex 或 Gemini）。
你只看两头：一个输入框，说你要什么；一个收件箱，放着需要你的事。

Matemind 跑在你自己的机器上。你用手机或浏览器控制它。

![说一句，马上开工，再过一遍要你定的](docs/assets/screenshots/demo.gif)

<sub>录自在线演示，数据都是编的。</sub>

## 什么时候用得上

<table>
<tr><td width="50%" valign="top">

**想到一件事，不想自己盯**

一句话说完就走，马上开工。提示里写着交给了谁，点一下就能换人或撤回。

<img alt="收件箱上面的输入框，提示里写着交给了谁" src="docs/assets/screenshots/scene-say.png">

</td><td width="50%" valign="top">

**想挑，不想写**

员工把几个选项、理由和推荐一起交上来。你点一下；都不合适，就自己说一句。

<img alt="左边是报告，右边是要你定的" src="docs/assets/screenshots/scene-review.png">

</td></tr>
<tr><td width="50%" valign="top">

**干了一晚上，你只有五分钟**

交班告诉你：做完了什么，卡在哪，哪些没来问你，哪些退回重做。

<img alt="昨晚的交班" src="docs/assets/screenshots/scene-handover.png">

</td><td width="50%" valign="top">

**同样的事每周都要做**

写清谁在什么时候做什么。哪次没做成，页面上会写原因。

<img alt="定时，带上一次的结果" src="docs/assets/screenshots/scene-schedules.png">

</td></tr>
</table>

**人不在电脑前。** 手机上是同一个收件箱：看报告，做决定，写批注发回去。

![手机上的 Matemind：收件箱、一件要你定的事、昨晚的交班](docs/assets/screenshots/phones.png)

### 可以这样说

| 你说 | 会发生什么 |
|---|---|
| 把登录那个 bug 修了，测试结果给我看 | 员工在自己的目录里干活，交一份报告 |
| 在「定时」里写：每周一早上 9 点，汇总上周的注册人数 | 到点自己跑，有负责人和时区 |
| 横幅做三版，推荐一版 | 一份报告放三版，一个要你定的 |
| 以后花钱之前都要先问我 | 记成规矩，附上你的原话 |
| ⌘K：现在有什么卡住了？ | 小哈看过所有员工的工作，再回答你 |

## 功能

| 你想要 | Matemind 怎么做 |
|---|---|
| 少操心 | 什么事都写进一个输入框。每件事有一个负责人，没人对得上的归主管。 |
| 少被问 | 只有四类东西进收件箱。每个问题都写清在说什么、每个选项的代价。 |
| 结果信得过 | 报告里带依据。划一段写批注，发回去重做。 |
| 活不断 | 卡住了它先修一次；没修好，只提醒你一次。 |
| 不用重复交代 | 规矩附着你的原话，可以管全队、某位员工或某个主题。 |
| 模型自己选 | 每位员工、每件事都能选 Claude、Codex 或 Gemini，支持多个账号和多台机器。 |
| 数据在自己手里 | hub、文件和数据库都在你的机器上。模型跑在各家服务商那边。 |

<details>
<summary><b>全部功能</b></summary>

#### 你只管说

- **一个输入框。** 一句话是一件事，交给一位员工，马上开工。提示里写着交给了谁，可以换人，也可以撤回。想让一句话拆成几件、先看怎么分再开工，启动 hub 时设 `MATEMIND_V2_SPLIT_WORK=1`。
- **事项。** 每件事有一个负责人。可以先记下、暂停，或者换一位员工。
- **主管。** 没指定员工的事都归主管。它自己做，或者交给合适的员工。
- **员工。** 起个名字，写一句职责，就能新建。每位员工有自己的目录、规矩和记忆。员工可以开分身，同时做几件事。
- **小哈。** 替你盯着所有人。按 ⌘K 问它进展，它看过所有员工的工作再回答你。它自己不接活。

#### 少做决定

- **收件箱。** 只有四类东西会来找你：要你定的、做完的、违反了你说过的话、修不好的故障。故障过去了，卡片自己收掉。
- **带选项的提问。** agent 用 `ask_user` 工具问你。你能看到在说哪件事、要看的图、每个选项的好处和代价，可以带推荐；都不合适，就自己写一句。你的回答会送回正在等的会话。只是反问一句，题还开着。报告里的新题先等 15 分钟再来找你，因为 agent 常常刚交就改。
- **过一遍。** 一件一件处理所有要你定的事：左边是报告，右边是决定。
- **报告和批注。** agent 写报告。你可以划一段写批注，再一次发回去。报告可以生成公开分享链接，不用登录就能看。
- **交班。** 早上看昨晚做完了什么、哪些没来问你、哪些退回重做。
- **叫停。** 在事项里发一句「停」开头的话。员工做完手上这一步就停，先读你的话。
- **操作记录。** 我 → 运行情况里列着 agent 跑过的推送、上线、合并等危险命令，没写理由的会标出来。
- **展厅。** 把好的报告挂上墙，用分享链接给别人看。

#### 帮你盯

- **会自己修的规则。** 事情卡住、会话掉了、定时没跑，Matemind 会先修一次。没修好，只提醒你一次。
- **运行情况。** 看哪些会话在跑、在哪台机器、在等什么。可以暂停，也可以打开它的终端和文件。空闲的会话会休眠，你说下一句话它就醒。
- **定时。** 写清谁在什么时候做什么，比如「每周一 9 点」。也支持 cron。每个定时有自己的时区。
- **任务总览。** 按员工看：等你的、在做的、近 7 天交付的。

#### 记得住

- 说一句「以后都这样」，Matemind 就记下这条规矩，并附上你的原话。
- 每条记忆都有地址：全队、某位员工，或某个主题。员工开工时会带上和这件事有关的规矩。
- agent 提的只是候选，用得上才转正。候选 30 天作废。
- 记忆页能看哪些被用上、夜里合并了什么，也能撤回。
- 其余的，员工干活时自己查（`memory_search`）：全队的、自己的、各个主题的都能查到，看不到别的员工自己的。
- 员工说「这是用户说的」，会去核对你真打过的字。
- 可选的判断模型会帮忙归类（`JEV_API_KEY` 或 `OPENROUTER_API_KEY`）。它会把记忆文字发给对应服务商，并产生费用。没有 key 时，只有带「以后」「永远」「一律」这类词的话才会记成规矩。

#### 模型、账号、机器

- **Claude、Codex、Gemini。** 可以给员工、某件事或这一次输入选模型和思考强度。
- **多个 Claude 账号。** 每台机器各自加账号，看剩余额度，排先后。一个用完了可以自动换下一个。
- **多台机器。** 每台机器跑自己的 runner，都连同一个 hub。每台机器要用自己的 `MATEMIND_HOME`；复制来的目录机器 ID 相同。
- **用量。** 设置里能看本机 Claude 和 Codex 日志的 token 总数和费用估算。

#### 其他

- **终端会话。** `matemind`、`matemind codex`、`matemind cursor`、`matemind gemini`、`matemind opencode` 会启动官方 CLI，并把会话连到 hub。可以在手机上接着做，回到终端连按两次空格切回。员工只用 Claude、Codex 和 Gemini。
- **手机上当 App 用。** 可以装成 PWA（渐进式 Web 应用），并打开通知。
- **语音，可选。** 在浏览器里和小哈说话。要自己准备 Gemini API key，见[语音助手](docs/guide/voice-assistant.md)。
- **备份，可选。** 每天把数据加密后存到你自己的 S3 存储，例如 Cloudflare R2。报告正文还可以放进你的私有 GitHub 仓库，见[备份](docs/guide/backup.md)。
- **Telegram，可选。** 在 Telegram 里收通知、处理权限请求。

</details>

## 开始之前：权限

员工默认不用等你批准就能用工具。开关在 设置 → 员工开工。关掉以后，Claude 会话会停下来等批准，而网页现在还不能批准，只有 Telegram 可以。请在你能接受这一点的机器和目录里使用。`MATEMIND_ALLOWED_WORKDIRS` 可以限定员工能在哪些目录干活。

## 快速开始

Matemind 还没有发到 npm，先从源码构建。需要 [Bun](https://bun.sh) 和至少一个 agent CLI（比如 [Claude Code](https://claude.com/claude-code)）。

1. 拿代码并构建。

   ```bash
   git clone https://github.com/Suntorlin/matemind.git # public-safety: allow
   cd matemind
   bun install
   bun run build:single-exe
   ```

   程序在 `cli/dist-exe/bun-<os>-<arch>/matemind`，把它放进 `PATH`。

2. 启动 hub。

   ```bash
   matemind hub
   ```

   终端会显示网址和访问令牌。要从外面访问，用自己的隧道，或者 `matemind hub --relay`。见[安装说明](docs/guide/installation.md)。

3. 在同一台机器上另开一个终端，启动 runner。

   ```bash
   matemind runner start
   ```

   第一台机器连上后，Matemind 会自动建好主管和小哈。

4. 打开网址，用访问令牌登录。

5. 到 我 → 设置 → 账号 加一个 Claude 账号。员工不用机器自己的登录，所以没加账号前，用 Claude 的员工开不了工。

6. 回到收件箱，说你要什么。

员工的文件放在 `~/.matemind/vault`，工作目录是 `~/Matemind/<名字>`。想用别的目录（比如 Obsidian 库），设 `MATEMIND_VAULT_ROOT`。

其他命令：`matemind auth status|login|logout`、`matemind runner status|list|logs|stop`、`matemind doctor`、`matemind mcp`。`matemind server` 是 `matemind hub` 的别名。

## 从 HAQI 或 hapi 迁移

| 项目 | 旧 | 新 | 旧数据怎么处理 |
|---|---|---|---|
| 命令 | `haqi`、`hapi` | `matemind` | — |
| npm 包 | `@jasonczc/haqi` | `matemind` | — |
| 主目录 | `~/.hapi` | `~/.matemind` | 如果 `~/.matemind` 不存在而 `~/.hapi` 存在，就直接用 `~/.hapi`。不复制，不移动。 |
| 数据库文件 | `hapi.db` | `matemind.db` | 用旧主目录时，继续用 `hapi.db`。 |
| 环境变量 | `HAPI_*`、`HAQI_*` | `MATEMIND_*` | 启动时，如果 `MATEMIND_X` 没设置，就用旧的 `HAPI_X` 或 `HAQI_X` 填上。 |
| MCP 工具 | `mcp__haqi__*`、`mcp__hapi__*` | `mcp__matemind__*` | — |
| agent 规则文件 | `HAQI-Agent.md` | `MATEMIND-Agent.md` | 找不到新文件时，读 `HAQI-Agent.md`。 |
| 网页设置 | `hapi-*` 键 | `matemind-*` 键 | 网页第一次加载时，复制一次旧键。 |
| 员工、记忆、报告、定时 | 第一版的表 | 新版的表 | `bun hub/scripts/v2-migrate.ts` 读旧库，写一个新库。旧库不动。搬来的定时默认关着。 |

## 文档

- [Quick Start](docs/guide/quick-start.md)
- [Installation](docs/guide/installation.md)
- [How it Works](docs/guide/how-it-works.md)
- [App (PWA)](docs/guide/pwa.md)
- [Cursor Agent](docs/guide/cursor.md)
- [Voice Assistant](docs/guide/voice-assistant.md)
- [Backup](docs/guide/backup.md)
- [Why Matemind](docs/guide/why-matemind.md)
- [FAQ](docs/guide/faq.md)

文档目前只有英文。

## 从源码构建

`bun run build:single-exe` 会把单文件程序（CLI + hub + 网页）写到 `cli/dist-exe/bun-<os>-<arch>/matemind`。

开发说明见 [AGENTS.md](AGENTS.md)、[架构](docs/v2/ARCHITECTURE.md)、[界面规范](docs/v2/UI.md)，以及各包的 README：[cli](cli/README.md)、[hub](hub/README.md)、[web](web/README.md)。

不开 hub 只看网页，可以打演示包：`bun run --cwd web build:demo`。

## 发布

`Release` 工作流发布 `matemind` 和各平台包 `@matemind/cli-<os>-<arch>`。

1. 改 `cli/package.json` 里的版本号。它必须和 tag 一致。
2. 推送 tag，例如 `v0.16.0`。
3. GitHub Actions 构建所有二进制，发布 npm 包，并创建 GitHub Release。

每个 npm 包都要配置 Trusted Publishing（OIDC）。

## 致谢

Matemind 派生自以下项目。感谢它们的作者。

- **hapi**，作者 weishu（tiann）：https://github.com/tiann/hapi（AGPL-3.0）
- **haqi**，作者 jasonczc：https://github.com/jasonczc/haqi（AGPL-3.0）
- **happy-cli**，作者 Kirill Dubovitskiy：https://github.com/slopus/happy-cli（MIT）

hapi 的名字来自「哈皮」，是 [Happy](https://github.com/slopus/happy) 的音译。完整声明见 [NOTICE](NOTICE)。

## 许可证

[AGPL-3.0](LICENSE)。仓库：https://github.com/Suntorlin/matemind <!-- public-safety: allow -->
