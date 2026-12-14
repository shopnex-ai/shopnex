# @shopnex/app

Build ShopNex apps with no database and no OAuth code: sign-in with the shop, the typed Admin API, per-shop app data, signed requests, and admin-styled UI components.

```sh
npx shopnex@latest generate app my-app
```

makes a small app on this package. Docs: https://shopnex.ai

- `@shopnex/app`: `createShopnexApp()`, the Admin API client and signed-request helpers
- `@shopnex/app/ui`: `Page`, `Form`, `Button` and the other admin-styled components (Hono JSX)
- `@shopnex/app/store`: per-app Postgres (or PGlite to try things out) with `openAppDatabase()`

It ships compiled JavaScript and types for Node 20 or newer.
