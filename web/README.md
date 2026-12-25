# matemind-web

The Matemind web app (PWA): the inbox, items, employees and settings on top of a Matemind hub.
The rules of the interface are in [docs/v2/UI.md](../docs/v2/UI.md).

## Runtime behavior

- When opened inside Telegram, auth uses Telegram WebApp init data.
- When opened in a normal browser, you can log in with `CLI_API_TOKEN:<namespace>` (or `CLI_API_TOKEN` for the default namespace).
- The login screen includes a top-right hub picker; if unset, the app uses the same origin it was loaded from.
- Live updates come from the hub via SSE.

## Routes

The pages are in `src/v2/routes.tsx`; every path is in `src/v2/kit/links.tsx`. `src/router.tsx` adds two things:

- `/companion` - the voice room, one full page.
- `/sessions`, `/groups`, `/settings`, `/debug` - addresses of the old app. `src/v2/oldAddresses.tsx` sends each one to the page that has the thing now.

## Authentication

See `src/hooks/useAuth.ts` and `src/hooks/useAuthSource.ts`.

- Telegram Mini App: Uses initData from WebApp SDK.
- Browser: Uses CLI_API_TOKEN from login prompt.
- JWT tokens with auto-refresh.

## Data fetching

Pages read `/api/v2` through the hooks in `src/v2/api/hooks.ts`. Settings, the gallery and push use the hub API below it (`src/api/client.ts`).

## Real-time updates

- `src/v2/api/live.tsx` - the event stream of `/api/v2`. It keeps the pages fresh.
- `src/hooks/useSSE.ts` - `/api/events`. It brings the pop-up messages and changes of machines.

## Stack

React 19 + Vite + TanStack Router/Query + workbox. The voice room uses three. The login page, the gallery and the voice room use Tailwind.

## Source structure

- `src/router.tsx` - Route definitions.
- `src/v2/` - The app: `api` (data), `kit` (all styles), `screens` (pages).
- `src/companion/` - The voice room.
- `src/components/` - Shared pieces: login, gallery, report frame.
- `src/hooks/` - Data fetching and state hooks.
- `src/api/client.ts` - API client.

## Development

From the repo root:

```bash
bun install
bun run dev:web
```

If testing in Telegram, set:
- `MATEMIND_PUBLIC_URL` to the public HTTPS URL of the dev server.
- `CORS_ORIGINS` to include the dev server origin.

## Build

```bash
bun run build:web
```

The built assets land in `web/dist` and are served by matemind-hub. The single executable can embed these assets.

## Standalone hosting

You can host `web/dist` on a static host (GitHub Pages, Cloudflare Pages) and point it at any Matemind hub:

1. Build the web app. If your static host uses a subpath, set the Vite base:

```bash
bun run build:web -- --base /<repo>/
```

2. Deploy `web/dist` to your static host.
3. Set hub CORS to allow the static origin (`MATEMIND_PUBLIC_URL` or `CORS_ORIGINS`).
4. Open the static site, click the top-right Hub button on the login screen, and enter the Matemind hub origin.

Clear the hub override in the same dialog to return to same-origin behavior.
