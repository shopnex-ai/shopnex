<p align="center">
  <img src="docs/images/dashboard.png" alt="ShopNex: a self-hosted Shopify alternative. Run npx create-shopnex, open the setup wizard, start selling. The admin dashboard with sales analytics and installed apps." width="900">
</p>

<p align="center"><a href="https://demo.shopnex.ai/admin/login?demo=true"><b>Live demo</b></a> · <a href="apps/docs/content/docs/self-hosting/install.mdx"><b>Self-hosting guide</b></a> · <a href="docs/roadmap.md"><b>Roadmap</b></a></p>

<p align="center">
  <a href="https://github.com/shopnex-ai/shopnex/actions/workflows/ci.yaml"><img src="https://github.com/shopnex-ai/shopnex/actions/workflows/ci.yaml/badge.svg" alt="CI"></a>
  <a href="https://github.com/shopnex-ai/shopnex/releases"><img src="https://img.shields.io/github/v/release/shopnex-ai/shopnex?include_prereleases&sort=semver" alt="Release"></a>
  <a href="LICENSE"><img src="https://img.shields.io/github/license/shopnex-ai/shopnex" alt="License: MIT"></a>
  <a href="https://www.npmjs.com/package/create-shopnex"><img src="https://img.shields.io/npm/dm/create-shopnex?label=npm%20downloads" alt="npm downloads per month"></a>
  <a href=".node-version"><img src="https://img.shields.io/badge/node-%E2%89%A522.22-339933?logo=nodedotjs&logoColor=white" alt="Node"></a>
  <a href="https://discord.gg/xQ8xKV6MdF"><img src="https://img.shields.io/badge/Discord-join%20chat-5865F2?logo=discord&logoColor=white" alt="Join the ShopNex Discord"></a>
</p>

<p align="center">
  <a href="https://github.com/shopnex-ai/shopnex-screenshots/blob/main/readme/a1-zero-to-first-order.mp4"><img src="https://raw.githubusercontent.com/shopnex-ai/shopnex-screenshots/main/readme/a1-zero-to-first-order.gif" alt="From zero to a first order in 28 seconds: create the owner account, name the shop and add sample products, check out as a customer on the storefront, then see the order in the admin." width="900"></a>
  <br>
  <sub>Zero to first order in 28 seconds. <a href="https://github.com/shopnex-ai/shopnex-screenshots/blob/main/readme/a1-zero-to-first-order.mp4">Watch it in full quality</a>.</sub>
</p>

## Quick start

### Try it on your machine (no Docker, no clone)

Requires [Node](https://nodejs.org) 22.22+.

```sh
npx create-shopnex@latest my-shop
```

Open http://localhost:3000, follow the setup wizard, and your storefront is on http://localhost:4321.

- The bundled apps (Stripe, CJ, Shippo, Reviews) start by default. Pick some with `--with stripe,cj`, or start the shop alone with `--no-apps`.
- Everything lives in the `my-shop` folder (`.env`, embedded database in `.pglite/`). Delete it to start over.
- **Production: the only thing to change is the database.** Set `DATABASE_URL` in `.env` to PostgreSQL
  (`postgres://user:password@host:5432/shopnex`) and start again; migrations run on start. To keep your data, run
  `npx shopnex migrate-db`. The default embedded database (`.pglite/`) is for trying it out.
- The folder also gets a ready `docker-compose.yml` (ShopNex, the apps and PostgreSQL). See below to run it in Docker.

### Production (Docker)

Requires [Docker](https://docs.docker.com/get-docker/). The `my-shop` folder from `npx create-shopnex` already has the compose file:

```sh
cd my-shop
docker compose up
```

Open http://localhost:3000 once the logs settle and follow the setup wizard. Add `-d` to keep it running in the background. Anyone who reaches a fresh install can claim it, so finish setup right after deploying.

No `.env` needed. For a public server, set `DOMAIN` for HTTPS and pin `SHOPNEX_VERSION` to a release tag; see the [self-hosting guide](apps/docs/content/docs/self-hosting/install.mdx).

<p align="center">
  <img src="docs/images/storefront.webp" alt="ShopNex storefront home page with a hero banner and a Shop now button" width="900">
</p>

## What you get

- **Admin**: products, collections, orders, discounts, shipping, taxes, staff and settings in the browser
- **Storefront**: a bundled Astro storefront with 5 Liquid themes, or bring your own through the typed REST Storefront API
- **Hosted checkout**: shipping rates, payment methods, discount codes, order confirmation
- **Extensible**: scoped API tokens, signed webhooks, embedded apps and an app marketplace. No third-party code in the core
- **Multi-tenant**: one shop by default, many with `TENANCY_MODE`
- **Yours**: MIT licensed, no platform fees, all data in your own PostgreSQL

ShopNex is pre-1.0 and releases often. See the [roadmap](docs/roadmap.md) and [releases](https://github.com/shopnex-ai/shopnex/releases).

## Why I built this

I worked for two years at YUM Brands and learned how easy it is to build a system that's hard to manage, and how complex
e-commerce can get. We integrated with systems like DoorDash, and without a clear contract it was hard to make changes
without affecting the core.

In ShopNex I set a clear contract between the core and applications. Apps talk to it through an SDK and a bridge, with
scoped API tokens and signed webhooks.

## Development

Requires Node (see `.node-version`), [pnpm](https://pnpm.io) and PostgreSQL.

```sh
pnpm install
cp .env.example .env        # set the database URL and app secret
pnpm db:migrate
pnpm dev                    # admin on :3000, storefront on :4321
```

## Documentation

Guides live in `apps/docs` (`pnpm dev:docs`, http://localhost:3400). Developer reference is in [`docs/`](docs):

| Doc                                                           | Covers                                                                      |
| ------------------------------------------------------------- | --------------------------------------------------------------------------- |
| [Development](docs/development.md)                            | Env setup, `pnpm dev` options, local ports, OAuth sign-in, end-to-end tests |
| [Architecture](docs/architecture.md)                          | Repository layout, API layout, admin routes, tenancy                        |
| [Storefront API](https://docs.shopnex.ai/docs/api/storefront) | Building an external storefront with `@shopnex/storefront-sdk`              |
| [Apps and marketplace](docs/apps.md)                          | API tokens, building apps with `@shopnex/app`, embedded apps, marketplace   |
| [Webhooks](https://docs.shopnex.ai/docs/api/webhooks)         | Topics, signatures, delivery and retries                                    |
| [Roadmap](docs/roadmap.md)                                    | What's done and what's next                                                 |
| [Releasing](docs/RELEASING.md)                                | How to cut a release                                                        |

## Community

Chat with the team and other users on [Discord](https://discord.gg/xQ8xKV6MdF), or post questions and ideas in
[GitHub Discussions](https://github.com/shopnex-ai/shopnex/discussions).

## Contributing

Issues and pull requests are welcome: see [CONTRIBUTING.md](.github/CONTRIBUTING.md). Report security issues privately,
as described in [SECURITY.md](.github/SECURITY.md).

See [`@shopnex/app`](packages/app) for building apps with no database or OAuth code: authenticate,
Admin API, per-shop data, signed requests (`@shopnex/app/store`), and admin-styled UI (`@shopnex/app/ui`).

## License

[MIT](LICENSE)
