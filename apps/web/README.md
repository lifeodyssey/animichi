# Animichi web app

TanStack Start SSR frontend for Animichi.

## Offline mock mode (`dev:mock`)

Run the whole UI offline, with no backend or network dependency:

```sh
pnpm --filter web dev:mock
```

Open the printed URL (for example `http://localhost:5173`). A browser MSW service
worker intercepts `/v1/*` and `/catalog/public/*` with contract-validated fixtures:

- `/` — doorway landing page (signed out) or "My Routes" home (signed in)
- `/chat` — conversation list, seeded history, streaming search and route turns,
  route recompute from selected points, and saved-route actions
- `/anime/12345`, `/anime/1001`, `/anime/1002`, `/anime/1003` — overview, scenes,
  and pilgrimage areas
- `/routes/11111111-1111-4111-8111-111111111111` — saved route detail
- `/settings`, `/privacy`, `/terms`, `/auth/callback`

The mock data lives in `src/mocks/data.ts`. Cover images and screenshots use local
`/images/*` assets, so the walkthrough works without internet access. In mock mode
maps use a plain offline ground, so pins and route overlays render without any
tile requests.

### Toggle signed-in / signed-out

The mock auth state is dev-only and never part of production auth:

- Signed in (default): open `/` or `/chat`; submitting a chat turn works.
- Signed out: append `?mockAuth=signed-out` to any URL, for example
  `http://localhost:5173/?mockAuth=signed-out`.
- Switch back: append `?mockAuth=signed-in` or close the tab. The choice is kept
  in `sessionStorage` under `animichi.mock-auth`.

Signed-out `/chat` intentionally shows the sign-in gate; use signed-in mode to
exercise streaming chat and saved routes.

### How the mock stays out of production

- Activation requires `import.meta.env.DEV` plus the compile-time
  `__ANIMICHI_DEV_MOCK__` flag, which only `vite dev` sets when `VITE_MSW=true`.
- `src/client.tsx` imports `src/mocks/bootstrap.ts` behind
  `if (__ANIMICHI_DEV_MOCK__)`; production builds define it as `false`, so the
  mock modules and `msw/browser` are removed from both client and server chunks.
- `/mockServiceWorker.js` is served by a Vite dev middleware from the installed
  `msw` package. It is not placed in `public/` and never ships as an asset.
- `src/lib/auth/neon-auth.ts` selects the mock auth source only in that dev flag
  branch; production keeps the real Neon auth client. SSR always stays signed out.

Verify the production build contains no mock code:

```sh
VITE_SHOWCASE_MODE=false pnpm --filter web build
rg -n "msw|mockServiceWorker|setupWorker|animichi-dev-mock" apps/web/.output
```

The search must return no matches.

### Tests

```sh
pnpm --filter web test
pnpm --filter web lint
pnpm --filter web typecheck
```
