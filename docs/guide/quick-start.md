# Quick Start

<Steps>

## Install Matemind

Matemind is not on npm yet. Build it from source. You need [Bun](https://bun.sh).

```bash
git clone https://github.com/Suntorlin/matemind.git # public-safety: allow
cd matemind
bun install
bun run build:single-exe
```

The program is `cli/dist-exe/bun-<os>-<arch>/matemind`. Put it on your `PATH`.

Other install options: [Installation](./installation.md)

## Start the hub

```bash
matemind hub --relay
```

On first run, Matemind prints an access token and saves it to `~/.matemind/settings.json`.

`matemind server` remains supported as an alias.

The terminal will display a URL and QR code for remote access.

> End-to-end encrypted with WireGuard + TLS.

## Start the runner

Open a second terminal on the same machine.

```bash
matemind runner start
```

When the first machine connects, Matemind creates two employees: the supervisor (主管) and Xiaoha (小哈).

## Open the web app

Open the URL shown in the terminal, or scan the QR code with your phone. Enter your access token to log in.

## Add a Claude account

Go to Me → Settings → Account and add a Claude account. Employees do not use the login of the machine itself.

## Say what you want

Go back to the Inbox and write what you want done. Without a name, it goes to the supervisor.

::: warning
By default, employees use tools without asking for permission. Read [permissions](./faq.md#do-employees-ask-before-they-use-a-tool) first.
:::

</Steps>

## Next steps

- [Seamless Handoff](./how-it-works.md#seamless-handoff) - Switch between terminal and phone seamlessly
- [Hub setup](./installation.md#hub-setup) - Access Matemind from anywhere
- [Notifications](./installation.md#telegram-setup) - Set up Telegram notifications
- [Install the App](./pwa.md) - Add Matemind to your home screen
