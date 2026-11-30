# Jarvis

A private, fully local voice assistant. An npm-workspaces monorepo (`apps/shared`, `apps/server`, `apps/api`, `apps/client`), all TypeScript.

## Read first

The design docs are in [`docs/`](docs/index.md). Before adding a feature, read [Adding a module](docs/adding-a-module.md): it walks one feature from its types, through the model and routes and the API client, to its client screen, and ends with a checklist.

- [Architecture](docs/architecture.md): the apps, the request flow, the naming rules.
- [Server](docs/server.md), [Configuration](docs/config.md), [Error handling](docs/error-handler.md), [Logger](docs/logger.md)
- [API client](docs/api-client.md), [Client](docs/client.md)

## Commands (from the root)

- `npm run dev`: server and client together. The data folder is `.data/` (`.env`, `config.jsonc`, `tls/`; not committed).
- `npm run typecheck`, `npm test`, `npm run build`: run all three before calling a change done.

## Conventions

- One **domain** name runs through every layer (type, model, route, error keys, API method, screen). See the naming table in the architecture doc.
- Expected failures are `throw new AppError(StatusCode.X, 'api.<domain>.<leaf>')`: i18n keys, never English. Every key needs its text in `apps/client/src/i18n/en.ts`.
- Routes validate with zod and call a model; models hold the rules and don't know Express. Handlers are plain functions that throw: no try/catch to call `next`, no async wrappers.
- Types come from zod schemas on the server and are written as plain interfaces in `apps/api`. Keep them in step.
- Every class that logs uses a child logger with a `module` from `LOG_MODULES` (`apps/shared`).
- All user-visible text goes through `t()`. Never hard-code a language in a page.
- The client uses **Bootstrap 6 (alpha)**: its class names differ from v5. Check a class exists in `node_modules/bootstrap/dist/css/bootstrap.css` before using it; see the table in the client doc.
- Imports include the `.ts` extension. `erasableSyntaxOnly` is on: no enums or parameter properties.
- There is no database and no authentication yet. A model keeps its data behind its own methods so storage can be added later without touching routes or the client. Don't expose the server beyond localhost until sign-in exists.
- Code style is set by `.prettierrc.json` (4 spaces, single quotes, no trailing commas, 200 columns).
