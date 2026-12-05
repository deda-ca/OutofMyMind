# Adding a Feature

A **feature** here is one vertical slice of functionality (conversations, skills, devices…) that runs through every layer, all under one domain name. (A feature you may turn off, or with packages of its own, is a [plugin](plugins.md) instead.) This guide builds one end to end. The running example is **Skill**: something Jarvis can do, with a name, a description, and an on/off switch.

Follow the steps in order. Each step names the file to touch, and the checklist at the end is the short version.

```mermaid
flowchart LR
    A[1 Types] --> B[2 Data] --> C[3 Model] --> D[4 Routes] --> E[5 Error keys] --> F[6 API client] --> G[7 Client screen] --> H[8 Tests]
```

Before you start, pick the domain name (`skill`) and read the [naming rules](architecture.md#naming-rules).

## 1. Types

**`apps/server/src/types/skill.ts`**: zod schemas first. Every TypeScript type is inferred from them.

```typescript
import z from 'zod';
import { IdSchema } from './common.ts';

export const SkillSchema = z.object({
    _id: IdSchema,
    name: z.string().trim().min(1).max(128),
    description: z.string().trim().max(1024),
    enabled: z.boolean()
});

export type Skill = z.infer<typeof SkillSchema>;

// Request bodies: everything except the fields the server assigns. A field with a default is optional here, and the
// model's `create` applies the default.
export const SkillCreateSchema = SkillSchema.omit({ _id: true }).partial({ description: true, enabled: true });
// An update may send any subset.
export const SkillUpdateSchema = SkillCreateSchema.partial();

export type SkillCreate = z.infer<typeof SkillCreateSchema>;
export type SkillUpdate = z.infer<typeof SkillUpdateSchema>;
```

Then export it from **`types/index.ts`**: `export * from './skill.ts';`.

- **No `.default()` on model fields.** Zod 4 applies defaults inside `.partial()`, so an update that leaves a field out would reset it. Make the field optional in the create schema and set the default in the model.
- Record ids are positive integers (`IdSchema`). A path param is a string, so routes use `IdParamSchema`, which coerces first.
- Keep `.max()` limits on every string: they are the only length limit there is.
- **Dates are `IsoDate`** (`types/common.ts`): a `Date` in code, an ISO string in JSON. The same schema then stores and restores the record in the database, and parses an API body, with no conversion code.

## 2. Data

Jarvis has one database, `Database` ([Database](database.md)): a [Ledger DB](ledger-db.md) file, `db.ledger`, each write one change, with who made it. A model decides where its data lives, behind its own methods, so routes and the client never see how it is stored.

- Keep the storage detail inside the model class (a private `Map`, later a handle to the database).
- Hand out **copies** (plain objects), never the stored objects, so a caller can't change a record behind the model's back.
- Don't let the model's public methods mention how the data is stored.
- **Data that must survive a restart goes in the database.** Add its collection and queries to `Database` (the steps are in [Database → Adding data](database.md#adding-data)), pass `db: Database` to the model's constructor, and call `await this.db.skill.findAll()`, `await this.db.skill.insertOne(skill)`. A model never reads or writes the file. Anything that can be rebuilt stays in memory.
- The example below keeps its skills in a `Map`, which is lost on a restart: fine for a sketch, wrong for a real skill list.

Ids come from `generateId()` (`utility/id.ts`): a number that sorts by creation time and stays a safe integer. The example's counter is a stand-in.

## 3. Model

**`apps/server/src/models/skill.ts`**: the rules. It receives parsed input, enforces what needs data, and throws `AppError` with an i18n key.

```typescript
import { AppError, StatusCode, type Logger } from '../utility/index.ts';
import type { Id, Skill, SkillCreate, SkillUpdate } from '../types/index.ts';

/** What the skill model receives. */
export interface SkillContext {
    logger: Logger;
}

/** What Jarvis can do: a name, a description, and an on/off switch. */
export class SkillModel {
    private readonly logger: Logger;
    private readonly skills = new Map<Id, Skill>();
    private lastId = 0;

    constructor(ctx: SkillContext) {
        this.logger = ctx.logger;
    }

    /** Called when the server starts. Load or seed data here. */
    public start(): void {
        this.logger.debug('Skill model started.');
    }

    /** Called when the server stops. Release timers and connections here. */
    public stop(): void {}

    public list(): Skill[] {
        return [...this.skills.values()].map((skill) => ({ ...skill }));
    }

    public get(id: Id): Skill {
        return { ...this.require(id) };
    }

    public create(input: SkillCreate): Id {
        this.checkNameFree(input.name);
        const skill: Skill = { description: '', enabled: true, ...input, _id: ++this.lastId };
        this.skills.set(skill._id, skill);
        return skill._id;
    }

    public update(id: Id, input: SkillUpdate): void {
        const existing = this.require(id);
        if (input.name !== undefined) this.checkNameFree(input.name, id);
        this.skills.set(id, { ...existing, ...input });
    }

    public delete(id: Id): void {
        this.require(id);
        this.skills.delete(id);
    }

    private require(id: Id): Skill {
        const skill = this.skills.get(id);
        if (!skill) throw new AppError(StatusCode.NotFound, 'api.skill.notFound');
        return skill;
    }

    private checkNameFree(name: string, exceptId?: Id): void {
        const taken = [...this.skills.values()].some((skill) => skill._id !== exceptId && skill.name.toLowerCase() === name.toLowerCase());
        if (taken) throw new AppError(StatusCode.Conflict, 'api.skill.nameTaken', { params: { name } });
    }
}
```

Rules:

- **`AppError(StatusCode, 'api.<domain>.<leaf>', { params })`**: the key is `api.` + the domain + a leaf. Never English text. `params` fill `{name}` in the translated sentence; never put a secret in them.
- A model method that needs to know who is asking will take the request context (`RequestContext`, `types/common.ts`) as its **first** parameter once sign-in exists. Leave room for it: don't reach for `request` inside a model.
- `start()` and `stop()` exist on every model, even empty, so the server can treat them alike.

### Register the model

1. **`models/index.ts`**: export the file, add it to the `Model` interface, and create it in `createModels` with its own logger:

    ```typescript
    export * from './skill.ts';
    import { SkillModel } from './skill.ts';

    export interface Model {
        system: SystemModel;
        skill: SkillModel;
    }

    // in createModels:
    return {
        system: new SystemModel({ logger: log('System'), config, version }),
        skill: new SkillModel({ logger: log('Skill') })
    };
    ```

2. **`apps/shared/index.ts`**: add `'Skill'` to `LOG_MODULES`. `log('Skill')` doesn't compile until you do.
3. **`server.ts`**: call `this.model.skill.start()` in `startServices()` and `this.model.skill.stop()` in `destroy()`, next to the system model's. Stop in the reverse order of starting.

## 4. Routes

**`apps/server/src/router.ts`**: map URLs to handlers. A handler parses, calls the model, and answers. No rules of its own.

```typescript
// in getRouter(), on the `authed` router:
authed.get('/assistant/skill', this.skill.list);
authed.post('/assistant/skill', this.skill.create);
authed.get('/assistant/skill/:id', this.skill.get);
authed.put('/assistant/skill/:id', this.skill.update);
authed.delete('/assistant/skill/:id', this.skill.delete);

// the handlers, in one object per domain, so names never clash as the server grows (`auth.get`, `skill.get`):
private readonly skill = {
    /** GET /assistant/skill */
    list: (_request: Request, response: Response): void => {
        response.json(this.model.skill.list());
    },

    /** POST /assistant/skill */
    create: (request: Request, response: Response): void => {
        const input = SkillCreateSchema.parse(request.body);
        const _id = this.model.skill.create(input);
        response.status(201).json({ success: true, _id });
    },

    /** GET /assistant/skill/:id */
    get: (request: Request, response: Response): void => {
        response.json(this.model.skill.get(IdParamSchema.parse(request.params.id)));
    },

    /** PUT /assistant/skill/:id */
    update: (request: Request, response: Response): void => {
        this.model.skill.update(IdParamSchema.parse(request.params.id), SkillUpdateSchema.parse(request.body));
        response.json({ success: true });
    },

    /** DELETE /assistant/skill/:id */
    delete: (request: Request, response: Response): void => {
        this.model.skill.delete(IdParamSchema.parse(request.params.id));
        response.json({ success: true });
    }
};
```

- **One object per domain.** A domain's handlers live together in a `private readonly <domain> = { … }` object on `Routes` (`this.auth.signIn`, `this.system.info`, `this.skill.list`), named for what they do. Don't add loose `listSkills`-style methods to the class. Shared helpers (cookies, the rate limiter) stay as ordinary methods under "Helpers".
- Handlers are arrow functions, so `this` is the `Routes` instance wherever Express calls them.
- **Throwing is the error path.** `Schema.parse` throws on bad input, the model throws `AppError`; Express 5 passes either to `expressErrorHandler`. Never wrap a handler in `try`/`catch` just to call `next(error)`, and never use an async-handler wrapper.
- A handler that awaits is a plain `async` arrow function. **Await or return every promise it starts**: one left running (`void model.send()`) or an error thrown in a callback never reaches Express and ends up in the process error handler instead.
- **Answer shape.** Lists and records are returned as is. A write returns `{ success: true }`, plus `_id` for a create.
- **Status codes.** `200` by default, `201` for a create. Errors come only from `AppError`.
- Routes are mounted at `/api/v1`, so the URL above is `/api/v1/assistant/skill`. A URL starts with the domain's area (the menu group it is in), then the domain, singular; see the [naming rules](architecture.md#naming-rules). URLs are kebab-case.
- A body that needs more than the default 100 KB gets its own `express.json({ limit })` in `server.ts`, registered **before** the global `express.json()`.

**Security.** A route goes on the `authed` router in `getRouter()` (below `router.use(authed)`), which requires the signed-in user's access token and sets `request.ctx = { userId, sessionId }`. Put a route above it only if it must be public (`/health`, the sign-in routes). There is one user, who is the admin, so there are no roles or permissions to check. See [Authentication](auth.md).

## 5. Error keys

Every `AppError` key the feature can throw needs its text, in the client's catalog: **`apps/client/src/i18n/en.ts`**, under `api.<domain>`:

```typescript
api: {
    error: { /* shared keys */ },
    skill: {
        notFound: 'That skill does not exist.',
        nameTaken: 'A skill named "{name}" already exists.'
    }
}
```

- `{name}` is filled from the error's `params`.
- Jarvis is English only: `en.ts` is the only catalog, so that is the only place to add it. A missing key shows as the raw key (with a console warning).
- The shared keys (`api.error.validation`, `badRequest`, `payloadTooLarge`, `unknown`, `network`) already exist.

## 6. API client

**`apps/api`**: the typed client the web client uses. Two files, then the barrel.

**`src/types.ts`**: the wire types as plain interfaces (the client has no zod). Dates are ISO strings, ids are numbers.

```typescript
export interface Skill {
    _id: Id;
    name: string;
    description: string;
    enabled: boolean;
}

export type SkillCreate = Pick<Skill, 'name'> & Partial<Pick<Skill, 'description' | 'enabled'>>;
export type SkillUpdate = Partial<SkillCreate>;
```

**`src/api.ts`**: one method per route, grouped by domain like `system`:

```typescript
skill = {
    list: (): Promise<Skill[]> => this.fetch<Skill[]>('GET', '/assistant/skill'),
    get: (id: Id): Promise<Skill> => this.fetch<Skill>('GET', `/assistant/skill/${id}`),
    create: (input: SkillCreate): Promise<{ success: true; _id: Id }> => this.fetch('POST', '/assistant/skill', input),
    update: (id: Id, input: SkillUpdate): Promise<SuccessResponse> => this.fetch('PUT', `/assistant/skill/${id}`, input),
    delete: (id: Id): Promise<SuccessResponse> => this.fetch('DELETE', `/assistant/skill/${id}`)
};
```

**`index.ts`**: export the new types. A failed call is thrown as `ApiError`; the method doesn't catch it. See [API client](api-client.md).

## 7. Client screen

**`apps/client`**: the page, its menu entry, its text.

1. **Menu entry.** `src/pages/sections.ts` already lists the screens by area; add or edit the item in its area's section (`domain: 'skill'`, label, icon, card description). Its route name (`ai-skill`) and path (`/ai/skill`) are built from the area and domain. The side menu, the Overview cards and the route all come from this list. Add the icon to `src/icons.ts` and the two texts (`menu.item.skill`, `menu.card.skill`) to `en.ts`.
2. **The page.** `src/pages/assistant/SkillPage.vue`:

    ```vue
    <script setup lang="ts">
    import { onMounted, ref } from 'vue';
    import type { Skill } from '@jarvis/api';
    import { api } from '../../api/index.ts';
    import { errorMessage } from '../../api/errors.ts';
    import PageHeader from '../../components/PageHeader.vue';
    import { ICONS } from '../../icons.ts';
    import { t } from '../../i18n/index.ts';

    const skills = ref<Skill[]>([]);
    const error = ref('');

    async function load() {
        try {
            skills.value = await api.skill.list();
            error.value = '';
        } catch (e) {
            error.value = errorMessage(e);
        }
    }
    onMounted(load);
    </script>

    <template>
        <PageHeader :title="t('menu.item.skill')" :icon="ICONS.skill" />
        <div v-if="error" class="alert theme-danger">{{ error }}</div>
        <ul class="list-group">
            <li v-for="skill in skills" :key="skill._id" class="list-group-item">{{ skill.name }}</li>
        </ul>
    </template>
    ```

3. **The route.** In `src/router.ts`, add the page to `PAGES`: `'ai-skill': () => import('./pages/assistant/SkillPage.vue')`. Until it has an entry, the screen shows the placeholder.
4. **A panel**, if the screen has a list or details beside the page: `<SidePanel :title="…">` in the page's template. See [Client → The right-hand panel](client.md#the-right-hand-panel).

Every user-visible string, including placeholders and error sentences, comes from `t()`. Use Bootstrap 6 classes: see [Client](client.md#bootstrap-6).

## 8. Tests

- **Model**: `apps/server/tests/models/skill.test.ts`. Create the model with a silent logger (`createLogger({ console: false })`) and call its methods. Test the rules: not found, name taken (case-insensitive), update doesn't reset fields it didn't send, a copy can't change the stored record.
- **Routes**: `startTestServer()` (`tests/helpers.ts`) makes a server on a temporary data folder and a free port, with the user created and its password in `.password`. Sign in, get a token (see `tests/auth.test.ts`), and `fetch` with `Authorization: Bearer`. Check the status codes and the error `key`s, and that the route refuses a call without a token.
- **API client**: `apps/api/tests/api.test.ts` stubs `fetch`; add the URL, method and body for each new call.
- **Client**: logic in plain `.ts` files (like `side-nav.ts`) is tested in `apps/client/tests/`; keep the logic out of `.vue` files when you can.

Run everything from the root: `npm run typecheck`, `npm test`, `npm run build`.

## Checklist

1. `types/<domain>.ts`: schemas and inferred types; export from `types/index.ts`.
2. `models/<domain>.ts`: the model, with `start()` and `stop()`.
3. `models/index.ts`: export, `Model` interface, `createModels` (pass `db` if it stores data).
4. `apps/shared/index.ts`: the name in `LOG_MODULES`.
5. `server.ts`: `start()` and `stop()` calls.
6. `router.ts`: routes and handlers.
7. `en.ts`: every `api.<domain>.*` key.
8. `apps/api`: types, methods, exports.
9. `sections.ts`, `icons.ts`, `en.ts`, `router.ts` (`PAGES`), the page.
10. The page tells the bubble what it shows: `useScreen(() => ({ app, title, selected, view, actions }))` (`src/screen.ts`), with a selection (a click selects, a pencil edits) so "this" means something ([The Jarvis bubble](bubble.md#selecting)), and the actions its own buttons do on the view (fold, select by id, the text size: never data), which Jarvis can then do by voice ([Step 5](bubble.md#step-5-actions-on-a-page)).
11. **Undo: nothing lost.** Note what the feature can change or delete (by hand or by Jarvis's tools) and how it would be put back. Undo with a history of changes is not designed yet, but it is needed for every app ([The Jarvis bubble → Later](bubble.md#later)), so keep each change one model call that knows what it replaced. [Memory](memory.md#undo-and-history) is the first feature built with it: a history entry per change, and a delete that only hides.
12. Tests at each layer; `npm run typecheck && npm test && npm run build`.
