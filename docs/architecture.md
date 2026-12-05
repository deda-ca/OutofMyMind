# Architecture

## The apps

A single npm-workspaces repository, in three kinds of folder, each holding packages:

- **`apps/`**: Jarvis itself: its shared code, the plugin contract, the server, the API client, the web client.
- **`libs/`**: libraries of our own that stand alone: they import other libraries and npm packages, **never anything in `apps/` or `plugins/`**, so any of them can be copied to another project, or published, as it is. Ledger DB, the Ledger Viewer, and A2UI ([A2UI](a2ui.md)). Each has its own test that holds this.
- **`plugins/`**: Jarvis's features that can be turned off ([Plugins](plugins.md)).

| Package                 | Folder               | Role                                                                                                                                                                                                                                                                                                                                                                                                   |
| ----------------------- | -------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `@jarvis/shared`        | `apps/shared`        | Code and types used by more than one app (the health response, the log module names).                                                                                                                                                                                                                                                                                                                  |
| `@jarvis/plugin`        | `apps/plugin`        | What a [plugin](plugins.md) sees of Jarvis: `definePlugin`, `defineTool`, the host. The built-in tools use its tool contract too.                                                                                                                                                                                                                                                                      |
| `@jarvis/ledger-db`     | `libs/ledger-db`     | [Ledger DB](ledger-db.md), the database Jarvis keeps its records in (`db.ledger`): one file of blocks (a JSON header line, then a body of JSON or bytes), every change a version. Standalone: zod its one dependency, nothing from Jarvis. The server's database since step 2.                                                                                                                         |
| `@jarvis/ledger-viewer` | `libs/ledger-viewer` | [Ledger Viewer](ledger-viewer.md): a read-only viewer of a Ledger DB file, its server part (queries and a framework-agnostic handler), its API client and its Vue components in one package. Standalone: `@jarvis/ledger-db` its one dependency, nothing from Jarvis. Mounted as System → Database.                                                                                                    |
| `@jarvis/a2ui`          | `libs/a2ui`          | [A2UI](a2ui.md) 1.0: the wire types, Jarvis's catalog, validation per profile, nesting, the data model and functions, checking an answer, describing a surface (`core/`), and a Vue renderer in Bootstrap 6's markup (`vue/`) with its text (`i18n/`). Standalone: zod (and Vue for the renderer) its peers, nothing from Jarvis. The server, the plugin API, the API client and the client import it. |
| `@jarvis/plugin-<id>`   | `plugins/<id>`       | A [plugin](plugins.md): a feature turned on or off in the config, imported by the server (and its text by the client).                                                                                                                                                                                                                                                                                 |
| `@jarvis/server`        | `apps/server`        | The Express REST API and everything behind it.                                                                                                                                                                                                                                                                                                                                                         |
| `@jarvis/api`           | `apps/api`           | The typed TypeScript client for the REST API. No UI.                                                                                                                                                                                                                                                                                                                                                   |
| `@jarvis/client`        | `apps/client`        | The Vue web client. Talks to the server only through `@jarvis/api`.                                                                                                                                                                                                                                                                                                                                    |

Dependencies point one way: `client → api → shared` and `server → shared`; `ledger-db` imports nothing of Jarvis, and `ledger-viewer` only `ledger-db` (the server imports both, the client the viewer's client part and text); `a2ui` imports nothing of Jarvis (the plugin API and the API client its types, the server its core, the client its renderer and text); `server → plugin-<id> → plugin` (a plugin never imports the server), and `client → plugin-<id>` for its text only. The client never imports the server, and the API client never imports the server. The server and the API client each describe the wire format separately (the server with zod schemas, the client with plain interfaces), and a test or a typecheck keeps them honest.

All packages are TypeScript run as is: Node runs the server's `.ts` files directly (type stripping, so `erasableSyntaxOnly` is on: no enums, no parameter properties), and Vite builds the client. Imports include the `.ts` extension.

## How a request travels

```mermaid
flowchart LR
    V[Vue screen] --> A[ApiClient method]
    A -->|"fetch /api/v1/..."| R[Routes handler]
    R -->|"Schema.parse"| M[Model method]
    M --> D[(Data)]
    M -->|"throws AppError"| E[expressErrorHandler]
    R -->|"json"| A
```

1. A screen calls a method on `api` (`api.skill.list()`).
2. The `ApiClient` sends `fetch('/api/v1/skill')`. In development Vite proxies `/api` to the server; in production the server serves the built client and the API from one origin.
3. A `Routes` handler parses the body and path with zod and calls a model method.
4. The model holds the rules: it checks, merges, stores, and throws `AppError` with an i18n key when something is wrong.
5. The handler answers with JSON. Any thrown error reaches `expressErrorHandler`, which sends `{ statusCode, key, … }`. The `ApiClient` turns that into an `ApiError`, and the screen shows `errorMessage(error)`, the key translated.

## Layers, in the order you build them

| #   | Layer         | Where                                         | Responsibility                                                                                                                                                                                                       |
| --- | ------------- | --------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 1   | Types         | `apps/server/src/types/<domain>.ts`           | Zod schemas; every type is inferred from them. The shape of the data.                                                                                                                                                |
| 2   | Data          | `apps/server/src/db/`                         | Where records live: one class, `Database`, with queries like `db.auth.user.findOne(id)`, over one [Ledger DB](ledger-db.md) file, `db.ledger`, and (for now) one file per conversation. See [Database](database.md). |
| 3   | Model         | `apps/server/src/models/<domain>.ts`          | The rules. Takes parsed input, returns plain objects, throws `AppError`.                                                                                                                                             |
| 4   | Routes        | `apps/server/src/router.ts`                   | URLs, validation, calling the model. No rules of its own.                                                                                                                                                            |
| 5   | Error keys    | `apps/client/src/i18n/en.ts` (`api.<domain>`) | Every `AppError` key, translated.                                                                                                                                                                                    |
| 6   | API client    | `apps/api/src/`                               | Types and one method per route.                                                                                                                                                                                      |
| 7   | Client screen | `apps/client/src/pages/<area>/`               | The page, its menu entry and route, its text.                                                                                                                                                                        |

Each layer only talks to the one next to it. A route never reaches into storage, and a screen never calls `fetch` itself.

## Naming rules

One **domain** name (singular, camelCase in code, kebab-case in URLs) runs through every layer. Paths also start with the domain's **area**, the group it sits under in the side menu (`assistant`, `system`), so the client and the API share one tree instead of putting everything at the top level. The area is in paths, page folders, text keys and the database's grouping only; elsewhere the domain alone names things, since it is unique across the app. For the domain `skill`, in the area `assistant`:

| Where            | Name                                                                                  |
| ---------------- | ------------------------------------------------------------------------------------- |
| Types file       | `types/skill.ts`: `SkillSchema`, `SkillCreateSchema`, `SkillUpdateSchema`             |
| Model            | `models/skill.ts`: `SkillModel`; `Model.skill`                                        |
| Log module       | `'Skill'` in `LOG_MODULES` (`apps/shared`)                                            |
| Routes           | `/api/v1/assistant/skill`, `/api/v1/assistant/skill/:id`                              |
| Error keys       | `api.skill.notFound`, `api.skill.nameTaken`                                           |
| API client       | `api.skill.list()`, `.get(id)`, `.create(input)`, `.update(id, input)`, `.delete(id)` |
| Database queries | `db.assistant.skill.findAll()`                                                        |
| Client route     | `ai-skill` (path `/ai/skill`), from `pages/sections.ts`                               |
| Client page      | `pages/assistant/SkillPage.vue`                                                       |
| Menu / card text | `menu.item.skill`, `menu.card.skill`; the page's own text `assistant.skill.*`         |

`auth` is an area too (`/api/v1/auth/*`, `/auth/sign-in`, `/auth/account`), and `/api/v1/health` stays at the top level.

## Rules that hold everywhere

- **Throw, don't return errors.** Expected failures are `AppError(StatusCode.X, 'api.<domain>.<leaf>')`. See [Error handling](error-handler.md).
- **Keys, never English, cross the wire.** The server sends i18n keys; the client translates them.
- **Authenticate once, per router.** A route that needs the user goes on the `authed` router, which requires a valid access token and sets `request.ctx`. There are no roles or permissions to check: the one user is the admin. See [Authentication](auth.md).
- **Validate at the edge.** Routes parse every body and path param with zod. Models trust their input's shape and enforce the rules that need data (uniqueness, existence).
- **Types come from schemas.** Write the zod schema, infer the type. Don't write both by hand.
- **Log with a module.** Every class that logs gets a child logger with its `module` name. See [Logger](logger.md).
- **Config is read-only and validated at start-up.** See [Configuration](config.md).
