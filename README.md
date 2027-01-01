<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/brand/assets/matemind-lockup-dark.svg">
  <img alt="Matemind" src="docs/brand/assets/matemind-lockup.svg" width="360">
</picture>

English | [简体中文](README.zh-CN.md)

# Many sessions. One agency.

**Say what you want. Your agents do the work and bring you what needs your call.**

The first mate for your AI coding agents.

**[Try the live demo →](https://suntorlin.github.io/matemind/)** It runs in your browser with demo data; no install, no AI calls. <!-- public-safety: allow -->

[![Play the film: many sessions, one agency (12 seconds, with sound)](docs/assets/film/cover.png)](https://suntorlin.github.io/matemind/film/matemind.mp4) <!-- public-safety: allow -->

<sub>Press the picture to play the film: 12 seconds, with sound.</sub>

> **English and Chinese.** Matemind starts in the language of your browser. Change it in Me → Settings → Language. In English, two parts are not ready yet: Matemind finds an employee only when you write the name (all else goes to the supervisor, who hands it out), and phone notifications are in Chinese.

## What is Matemind

You talk to a small team of AI employees. Each employee runs real agent sessions (Claude Code, Codex or Gemini) on your own machines.
You see only the two ends: a box where you say what you want, and an inbox with what needs you.

Matemind runs on your own machines. You control it from a phone or a browser.

![Say what you want, go through what waits, read the report and pick one](docs/assets/screenshots/demo-en.gif)

<sub>Recorded in the live demo. All data is made up.</sub>

## When it helps

<table>
<tr><td width="50%" valign="top">

**You think of something and do not want to manage it**

Write one line and go on with your day. An employee takes it and starts at once. Work that fits nobody goes to the supervisor.

<img alt="The box above the inbox, and a note that says who got the work" src="docs/assets/screenshots/scene-say-en.png">

</td><td width="50%" valign="top">

**You want to pick, not to write**

The employee brings the options, the reason and a recommendation. You press one button, or write your own answer.

<img alt="The report on the left, the decision on the right" src="docs/assets/screenshots/scene-review-en.png">

</td></tr>
<tr><td width="50%" valign="top">

**It worked all night, and you have five minutes**

The handover says what is done, what is stuck, what was settled without you, and what was sent back.

<img alt="The handover of last night" src="docs/assets/screenshots/scene-handover-en.png">

</td><td width="50%" valign="top">

**The same job comes back every week**

Say who does what and when. If a run fails, the page says why.

<img alt="Schedules, with the result of the last run" src="docs/assets/screenshots/scene-schedules-en.png">

</td></tr>
</table>

**You are not at your desk.** The same inbox is on your phone: read the report, decide, send a note back.

![Matemind on the phone: the inbox, one item with a decision to make, and the handover of last night](docs/assets/screenshots/phones-en.png)

### Things to say

| Say this | What happens |
|---|---|
| Fix the login bug and show me the test results | An employee works in its folder and hands in a report |
| In Schedules: every Monday at 9:00, sum up last week's sign-ups | It runs on time. It has an owner and a time zone |
| Make three versions of the banner, and suggest one | A report with the three, and one decision for you |
| Always ask me before you spend money | A rule, with your own words as the source |
| ⌘K: What is stuck right now? | Xiaoha reads the work of all employees and answers |

## Features

| You want | Matemind does |
|---|---|
| Less to manage | One box for everything. Each item has one owner, and a supervisor for the rest. |
| Fewer questions | Only four kinds of things reach the inbox. Each question says what it is about and what each option costs. |
| To trust the result | Reports with evidence. Mark a passage, write a note, send it back. |
| Work that does not stop | It sees stuck work, tries one repair, and tells you once if that does not help. |
| Not to repeat yourself | Rules with your own words, for everybody, one employee or one topic. |
| Your choice of model | Claude, Codex or Gemini, for each employee or each item. Several accounts and machines. |
| Your data at home | The hub, the files and the database are on your machines. The models run at their providers. |

<details>
<summary><b>All features</b></summary>

#### Say what you want

- **One box.** One message is one item, for one employee. The work starts at once. A message under the box says who got it: take it back, or give it to somebody else. To get several items from one message, and a plan to check first, start the hub with `MATEMIND_V2_SPLIT_WORK=1`.
- **Items.** Each piece of work is an item with one owner. You can put a new item aside for later, pause it, or give it to another employee.
- **Supervisor**, named 主管 on a new install. Work that you give to nobody goes to the supervisor. The supervisor does it, or gives it to the right employee.
- **Employees.** Add an employee with a name and one sentence about the job. Each employee has a folder, rules and a memory. An employee can split work into clones that run at the same time.
- **Xiaoha**, named 小哈. Your overseer. Press ⌘K and ask how things are going. It reads the work of all employees and answers you. It takes no work itself.

#### Decide less

- **Inbox.** Only four kinds of things reach you: decisions, finished work, a broken rule, and a fault that Matemind could not repair. When the matter of a fault is over, its card goes away.
- **Decisions with options.** An agent asks with the `ask_user` tool. You see what it is about, the pictures, and what each option is good for or costs. One option can be the recommendation. When none of them fits, you write your own answer. It goes back to the session that waits. When you only ask something back, the question stays open. A new question in a report waits 15 minutes, because agents often correct a report right after it is out.
- **Review one by one.** Go through all open decisions: the report on the left, the decision on the right.
- **Reports.** Agents write reports. You can mark a passage, write a note, and send all notes back in one message. A report can have a public share link that works without a login.
- **Handover.** In the morning you see what was finished overnight, what was decided without you, and what was sent back.
- **Stop.** Start a message in an item with 「停」. The employee ends the step that runs, stops, and reads your words next. An English “stop” is an ordinary message for now.
- **Record of actions.** Me → Activity lists the pushes, releases, merges and other risky commands that agents ran. It says which ones have no reason written down.
- **Gallery.** Put good reports on a wall. Show one to other people with its share link.

#### Keep watch

- **Rules that repair.** Matemind sees when work is stuck, when a session is gone, or when a schedule did not run. It tries one repair. If the problem stays, it tells you once.
- **Activity page.** See which sessions run, on which machine, and what they wait for. Pause one, or open its terminal and files. Idle sessions go to sleep and wake up with your next words.
- **Schedules.** Write who does what and when, for example “every Monday at 9:00”. Cron also works. Each schedule has a time zone.
- **Task overview.** Per employee: what waits for you, what runs, and what was delivered in the last 7 days.

#### Remember

- Say "always do it like this" and Matemind keeps the rule, with your own words as the source.
- Each memory has an address: everybody, one employee, or one topic. At the start of work, an employee gets the rules that match.
- What an agent proposes stays a candidate until it proves useful. Candidates expire after 30 days.
- The memory page shows what is used, what was merged at night, and lets you undo it.
- Agents look up the rest while they work (`memory_search`): what is shared, their own, and every topic. They do not see what belongs to a colleague.
- An agent that says “the user said it” is checked against what you really typed.
- An optional judge model sorts new memories (`JEV_API_KEY` or `OPENROUTER_API_KEY`). It sends the text of the memory to that provider and costs money. Without a key, only what you say with words like “always”, “never” or “from now on” becomes a rule.

#### Models, accounts and machines

- **Claude, Codex and Gemini.** Pick the model and the thinking level for an employee, for one item, or for one message box.
- **Several Claude accounts.** Add accounts per machine, see the quota that is left, and set the order. Matemind can go to the next account when one is used up.
- **Several machines.** Each machine runs its own runner. All runners connect to one hub. Give each machine its own `MATEMIND_HOME`; a copied folder has the same machine ID.
- **Usage.** Settings shows token totals and cost estimates from the local Claude and Codex logs.

#### Also included

- **Terminal sessions.** `matemind`, `matemind codex`, `matemind cursor`, `matemind gemini` and `matemind opencode` start the official CLI and connect the session to the hub. Continue on the phone, then press space twice in the terminal to take it back. Employees use only Claude, Codex and Gemini.
- **Web app on the phone.** Install it as a PWA (Progressive Web App) and turn on notifications.
- **Voice, optional.** Talk to Xiaoha in the browser. You must supply a Gemini API key. See [Voice Assistant](docs/guide/voice-assistant.md).
- **Backup, optional.** Once a day, an encrypted copy of your data goes to an S3-compatible storage of your own, for example Cloudflare R2. The text of reports can also go to a private GitHub repository. See [Backup](docs/guide/backup.md).
- **Telegram, optional.** Get notifications and answer permission requests in Telegram.

</details>

## Before you start: permissions

By default, employees use tools without asking for permission first. The switch is in Settings → How work starts. If you turn it off, a Claude session waits for an approval that the web app cannot give yet; only Telegram can. Use a machine and folders where this is acceptable. `MATEMIND_ALLOWED_WORKDIRS` limits the folders in which employees can work.

## Quick start

Matemind is not on npm yet, so build it from source. You need [Bun](https://bun.sh) and at least one agent CLI (for example [Claude Code](https://claude.com/claude-code)).

1. Get the code and build it.

   ```bash
   git clone https://github.com/Suntorlin/matemind.git # public-safety: allow
   cd matemind
   bun install
   bun run build:single-exe
   ```

   The program is `cli/dist-exe/bun-<os>-<arch>/matemind`. Put it on your `PATH`.

2. Start the hub.

   ```bash
   matemind hub
   ```

   The terminal shows the address and an access token. To reach it from outside, use your own tunnel or `matemind hub --relay`. See [Installation](docs/guide/installation.md).

3. Start the runner on the same machine, in a second terminal.

   ```bash
   matemind runner start
   ```

   When the first machine connects, Matemind creates the supervisor and Xiaoha.

4. Open the address and log in with the access token.

5. Go to Me → Settings → Account and add a Claude account. Employees do not use the login of the machine itself, so they cannot start with Claude before you add one.

6. Go back to the Inbox and say what you want.

Employees keep their files in `~/.matemind/vault` and work in `~/Matemind/<name>`. Set `MATEMIND_VAULT_ROOT` to use another vault folder, for example an Obsidian vault.

Other commands: `matemind auth status|login|logout`, `matemind runner status|list|logs|stop`, `matemind doctor`, `matemind mcp`. `matemind server` is an alias for `matemind hub`.

## Migrating from HAQI or hapi

| Item | Old | New | What happens to old data |
|---|---|---|---|
| Command | `haqi`, `hapi` | `matemind` | — |
| npm package | `@jasonczc/haqi` | `matemind` | — |
| Home directory | `~/.hapi` | `~/.matemind` | If `~/.matemind` does not exist and `~/.hapi` does, Matemind uses `~/.hapi` as is. It does not copy or move it. |
| Database file | `hapi.db` | `matemind.db` | In a legacy home, Matemind keeps using `hapi.db`. |
| Environment variables | `HAPI_*`, `HAQI_*` | `MATEMIND_*` | At start-up, a legacy `HAPI_X` or `HAQI_X` fills `MATEMIND_X` when `MATEMIND_X` is unset. |
| MCP tools | `mcp__haqi__*`, `mcp__hapi__*` | `mcp__matemind__*` | — |
| Agent rules file | `HAQI-Agent.md` | `MATEMIND-Agent.md` | Falls back to `HAQI-Agent.md`. |
| Web settings | `hapi-*` keys | `matemind-*` keys | The web app copies the old keys once, on first load. |
| Employees, memories, reports, schedules | tables of the first version | tables of the new version | `bun hub/scripts/v2-migrate.ts` reads an old database and writes a new one. The old one stays as it is. Schedules arrive switched off. |

## Docs

- [Quick Start](docs/guide/quick-start.md)
- [Installation](docs/guide/installation.md)
- [How it Works](docs/guide/how-it-works.md)
- [App (PWA)](docs/guide/pwa.md)
- [Cursor Agent](docs/guide/cursor.md)
- [Voice Assistant](docs/guide/voice-assistant.md)
- [Backup](docs/guide/backup.md)
- [Why Matemind](docs/guide/why-matemind.md)
- [FAQ](docs/guide/faq.md)

## Build from source

`bun run build:single-exe` writes the all-in-one binary (CLI + hub + web app) to `cli/dist-exe/bun-<os>-<arch>/matemind`.

For development, see [AGENTS.md](AGENTS.md), the [architecture](docs/v2/ARCHITECTURE.md), the [interface rules](docs/v2/UI.md) (both in Chinese), and the package READMEs: [cli](cli/README.md), [hub](hub/README.md), [web](web/README.md).

To see the web app without a hub, run the demo build: `bun run --cwd web build:demo`.

## Release

The `Release` workflow publishes `matemind` and the platform packages `@matemind/cli-<os>-<arch>`.

1. Bump the version in `cli/package.json`. It must match the tag.
2. Push a tag such as `v0.16.0`.
3. GitHub Actions builds all binaries, publishes the npm packages, and creates a GitHub Release.

npm must use Trusted Publishing (OIDC) for each package.

## Credits

Matemind is derived from these projects. Thank you to their authors.

- **hapi** by weishu (tiann): https://github.com/tiann/hapi (AGPL-3.0)
- **haqi** by jasonczc: https://github.com/jasonczc/haqi (AGPL-3.0)
- **happy-cli** by Kirill Dubovitskiy: https://github.com/slopus/happy-cli (MIT)

hapi's name came from "哈皮", a Chinese transliteration of [Happy](https://github.com/slopus/happy). See [NOTICE](NOTICE) for the full notices.

## License

[AGPL-3.0](LICENSE). Repository: https://github.com/Suntorlin/matemind <!-- public-safety: allow -->
