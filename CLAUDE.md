# Jarvis

A private, fully local voice assistant. An npm-workspaces monorepo (`apps/shared`, `apps/plugin`, `apps/server`, `apps/api`, `apps/client`; standalone libraries in `libs/*` (`ledger-db`, `ledger-viewer`, `a2ui`), which never import from `apps/` or `plugins/`; and the plugins in `plugins/*`), all TypeScript.

## Read first

The design docs are in [`docs/`](docs/index.md). Before adding a feature, read [Adding a feature](docs/adding-a-feature.md): it walks one feature from its types, through the model and routes and the API client, to its client screen, and ends with a checklist.

- [Architecture](docs/architecture.md): the apps, the request flow, the naming rules.
- [Plugins](docs/plugins.md): a feature you may turn off, or with packages of its own, is a plugin in `plugins/<id>/` that imports only `@jarvis/plugin`; the 🌐 Web is one.
- [Authentication](docs/auth.md), [Database](docs/database.md), [Server](docs/server.md), [Configuration](docs/config.md), [Settings](docs/settings.md), [Error handling](docs/error-handler.md), [Logger](docs/logger.md)
- [API client](docs/api-client.md), [Client](docs/client.md), [Deployment](docs/deployment.md)

## Commands (from the root)

- `npm run dev`: server and client together. The data folder is `.data/` (not committed): `.env` and `config.jsonc` at the top, the user's files in `workspace/`, everything Jarvis keeps in `system/` (grouped: `data/`, `media/`, `plugins/<id>/`, `scripts/`, `secrets/`, `logs/`, `backups/`…). A plugin's data goes in `system/plugins/<id>/data/`; a new feature picks one of `system/`'s groups, never a new top-level folder. See [Configuration → The data folder](docs/config.md#the-data-folder).
- `npm run typecheck`, `npm test`, `npm run build`: run all three before calling a change done.
- `scripts/release.sh` cuts a release (version, changelog, tag); `scripts/deploy.sh <target> [vX.Y.Z]` deploys to a target in `scripts/deploy.jsonc`. Commits must be Conventional Commits (`feat:`, `fix:`, ...) since the release notes read them. See [Deployment](docs/deployment.md).

## Conventions

- One **domain** name runs through every layer (type, model, route, error keys, API method, screen). See the naming table in the architecture doc.
- Expected failures are `throw new AppError(StatusCode.X, 'api.<domain>.<leaf>')`: i18n keys, never English. Every key needs its text in `apps/client/src/i18n/en.ts`.
- Routes validate with zod and call a model; models hold the rules and don't know Express. A domain's handlers are one object on `Routes` (`this.auth.signIn`, `this.skill.list`), not loose methods. Handlers are plain functions that throw: no try/catch to call `next`, no async wrappers.
- Types come from zod schemas on the server and are written as plain interfaces in `apps/api`. Keep them in step.
- Every class that logs uses a child logger with a `module` from `LOG_MODULES` (`apps/shared`).
- **English only.** All user-visible text goes through `t()`, with its English text in `apps/client/src/i18n/en.ts`, the one catalog. Don't add other languages or translations; i18n is there to keep text in one place and the keys type-checked.
- The client uses **Bootstrap 6 (alpha)**: its class names differ from v5. Check a class exists in `node_modules/bootstrap/dist/css/bootstrap.css` before using it; see the table in the client doc.
- Imports include the `.ts` extension. `erasableSyntaxOnly` is on: no enums or parameter properties.
- **One user, who is the admin.** No roles, permissions, tenants or registration. The user's email and name are in `config.jsonc`; their password hash, the signing key and the sessions (as hashes) are in `db.ledger`. A new route goes on the `authed` router (it requires the access token); only the sign-in routes and `/health` are public. See [Authentication](docs/auth.md).
- **A setting set in the app is a record, not the config file.** It goes in `SettingsSchema` (`config.ts`) and reaches its model through the settings model's `onChange`; `config.jsonc` keeps only what Jarvis needs before the database opens. See [Settings](docs/settings.md).
- **Data goes through `Database`'s queries** (`db.auth.user.findOne(id)`; `apps/server/src/db/database.ts`), never the file. It is one [Ledger DB](docs/ledger-db.md) file, `db.ledger`: each write is one change, whole or not at all, with who made it. New data: [Database → Adding data](docs/database.md#adding-data).
- Never load images or other resources from third-party sites in the client (no Gravatar, CDNs or fonts): this is a private, local assistant.
- Code style is set by `.prettierrc.json` (4 spaces, single quotes, no trailing commas, 200 columns).
