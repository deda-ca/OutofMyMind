# Client

The Jarvis web client lives in `apps/client`: a single-page Vue app. Layout, components and styling come from Bootstrap. There is no custom design system, and custom CSS stays as small as possible.

## Stack

| Package                                       | Role                                                                                     |
| --------------------------------------------- | ---------------------------------------------------------------------------------------- |
| [Vue](https://vuejs.org/) 3                   | UI. Mounts on `#app` in `index.html`.                                                    |
| [Vue Router](https://router.vuejs.org/)       | Client-side routes (URL paths, not hashes).                                              |
| [Bootstrap](https://getbootstrap.com/) 6      | Layout, components, utilities. **Currently an alpha** (`6.0.0-alpha.2`, the `next` tag). |
| [Font Awesome Free](https://fontawesome.com/) | Icons. One icon set; don't add another.                                                  |

Those four are the whole UI stack, with one exception: messages are Markdown, formatted by **[marked](https://marked.js.org/)** and cleaned by **[DOMPurify](https://github.com/cure53/DOMPurify)** (`markdown.ts`, `components/MarkdownText.vue`; see [Conversations → Markdown](conversations.md#markdown)). Neither has dependencies of its own. And QR codes (AI → Devices) are drawn by **[qrcode](https://github.com/soldair/node-qrcode)** (MIT), bundled with the app and loaded only with that page, never by a service elsewhere. No Vue plugins, no component wrappers (Bootstrap-for-Vue, the Font Awesome Vue components), no extra icon, CSS or utility packages. Write the rest in the app. Vite and `@vitejs/plugin-vue` are dev tools and add nothing at runtime; `vue-tsc` typechecks `.vue` files.

Vite serves the app on the server's port plus one (`https://localhost:6081` with the default port; HTTPS when the server's certificate exists in `.data/system/secrets/tls/`) and proxies `/api` to the server. It reads the server's `port` from `.data/config.jsonc`, so changing it there moves both.

## Layout (`apps/client/src`)

| File / folder                                                                          | Role                                                                                                                                                                                                                                                                                                                                                                                                                                     |
| -------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `main.ts`                                                                              | Loads Bootstrap and Font Awesome CSS and Bootstrap's JS, restores the saved language and theme, registers the router, mounts the app.                                                                                                                                                                                                                                                                                                    |
| `App.vue`                                                                              | The shell: the page, filling the window. There is no top bar: the side menu's top row has the icon, the theme and the user (see below).                                                                                                                                                                                                                                                                                                  |
| `components/AccountMenu.vue`                                                           | The theme switch and the signed-in user's menu (Account, Sign out), in the side menu's top row.                                                                                                                                                                                                                                                                                                                                          |
| `router.ts`                                                                            | Routes. `/auth/sign-in`; everything else under `AppLayout` (a guard sends anyone not signed in to sign-in, and back after): `/` opens `/assistant/conversation`, `/auth/account`, and one route per menu item at `/<area>/<domain>`; the timer board, `/assistant/schedule/timers`, is the whole window, beside `AppLayout` (signed in too; [Schedules → The timer board](schedules.md#the-timer-board)); anything else is the 404 page. |
| `auth.ts`                                                                              | `user` (the signed-in user, kept current by the API client's events), `loadUser()`, `safeRedirect()` (a `?redirect=` that is a path on this site, else home), `initials()`.                                                                                                                                                                                                                                                              |
| `pages/auth/`                                                                          | `SignInPage.vue` (the sign-in form) and `AccountPage.vue` (change password; reached from the account menu, not the side menu).                                                                                                                                                                                                                                                                                                           |
| `pages/AppLayout.vue`                                                                  | The app: the side menu, the page, and the page's right-hand panel.                                                                                                                                                                                                                                                                                                                                                                       |
| `pages/sections.ts`                                                                    | **The list of screens**, grouped by area. The side menu, the Overview cards and the routes are all generated from it.                                                                                                                                                                                                                                                                                                                    |
| `pages/<area>/`                                                                        | One folder per area: `<Domain>Page.vue` per screen, its parts beside it, and its logic in `common/`. `system/` has `OverviewPage.vue` (status + a card per screen), `LogPage.vue`, `ConfigPage.vue`, `MaintenancePage.vue`.                                                                                                                                                                                                              |
| `components/SideNavLayout.vue`, `SideNav.vue`, `side-nav.ts`                           | The collapsible side menu (see below).                                                                                                                                                                                                                                                                                                                                                                                                   |
| `components/PageHeader.vue`                                                            | A screen's title bar: icon, title, buttons in its slot, and the panel's button when the page has one. Its `title` slot replaces the title's text, its parts in a row to cut each on its own; `after-title` holds a button right after the title (both for the Workspace page's path).                                                                                                                                                    |
| `components/SidePanel.vue`, `SidePanelToggle.vue`, `side-panel.ts`                     | The right-hand panel (see below).                                                                                                                                                                                                                                                                                                                                                                                                        |
| `components/PlaceholderPage.vue`                                                       | The "not built yet" screen, shown for any route without a page.                                                                                                                                                                                                                                                                                                                                                                          |
| `pages/system/ConfigPage.vue`, `ConfigFields.vue`, `common/config-editor.ts`           | System → Configuration. See [Config editor](config-editor.md).                                                                                                                                                                                                                                                                                                                                                                           |
| `pages/system/common/restart.ts`, `RestartStatus.vue`                                  | Restart server, on Maintenance and Configuration. See [Restart](restart.md).                                                                                                                                                                                                                                                                                                                                                             |
| `api/index.ts`, `api/errors.ts`                                                        | The shared `ApiClient`, and `errorMessage(error)` (an API error as a translated sentence).                                                                                                                                                                                                                                                                                                                                               |
| `i18n/`                                                                                | The catalogs and `t()`. See below.                                                                                                                                                                                                                                                                                                                                                                                                       |
| `markdown.ts`, `components/MarkdownText.vue`                                           | Markdown to safe HTML, and the component that shows it.                                                                                                                                                                                                                                                                                                                                                                                  |
| `components/ReadAloudText.vue`, `read-aloud.ts`, `spoken-words.ts`, `speech-player.ts` | Text read aloud with its sentence and word highlighted, and the player. See [Read aloud](read-aloud.md).                                                                                                                                                                                                                                                                                                                                 |
| `theme.ts`, `icons.ts`, `version.ts`                                                   | Light/dark theme; the icon of each screen; `appVersion` and `appBuild` injected by Vite.                                                                                                                                                                                                                                                                                                                                                 |
| `tests/`                                                                               | Vitest tests for the logic in plain `.ts` files.                                                                                                                                                                                                                                                                                                                                                                                         |

Keep logic out of `.vue` files when it can be tested on its own: put it in a `.ts` file beside the component (like `side-nav.ts`) and test that.

## Paths and areas

There is one user and no admin, so nothing sits under `/admin`. A screen's path is its **area** (the menu group it is in) then its **domain**, in the singular: `/assistant/conversation`, `/system/log`. The API uses the same paths (`/api/v1/system/log`). `pages/sections.ts` declares each section's `area` and each item's `domain`; the route name (`system-log`) and path are built from them. Sign-in and the account page are `/auth/sign-in` and `/auth/account`.

## The layout

`SideNavLayout` is a full-height row: the menu on the left, `<router-view />` in the middle, and the page's panel on the right. The menu's **top row** is the app's only bar, to keep the screen compact: the bars button (expand or collapse the menu), then, pushed to the far right, the layout's `actions` slot (`AccountMenu`: the theme switch and the user's menu). There is no Jarvis icon or name. In the rail they stack in the same order and the user's menu opens to the right; the menu has a z-index above the pages' sticky table headers. The menu shows its labels, or only its icons (the **rail**). It starts as a rail below 992px; the bars button switches and the choice is remembered in the browser (`jarvis.sideNav.mode`). Each group heading collapses its group (remembered per menu), a collapsed group still shows the open page's link, and a count badge becomes a dot in the rail.

Bootstrap 6 has no sidebar component (its `collapse`, `drawer` and `nav-overflow` don't make an icon rail), so this is ours.

Pages scroll **inside** the content column: the window never scrolls. A page needs no scrolling code.

### The right-hand panel

**Left: the menu (navigation only). Middle: the page. Right: the page's panel**: lists, or details about what is open in the page. A page that needs one puts `<SidePanel :title="…">` anywhere in its template, with an `actions` slot for buttons beside the title. Its content is moved (`Teleport`) into the layout's panel area, so every panel has the same place, width (18rem), border and scrolling: the panel's body scrolls on its own. A page without one gets the full width.

`PageHeader` shows the panel's button when the page has one. On a wide screen it hides and shows the panel, and the choice is remembered in this browser (`jarvis.sidePanel.open`). Below `lg` (1024px) the panel slides over the page from the right with a backdrop, starts closed, and closes on the backdrop, its × button, Escape, or leaving the page. The logic is in `side-panel.ts`.

## Signing in

- Every page in `AppLayout` needs a signed-in user (`meta.signedIn` on the layout route): `router.beforeEach` asks `loadUser()` and sends anyone else to `/auth/sign-in?redirect=<where they were going>`. The sign-in page sends a signed-in visitor straight on.
- `main.ts` listens for the API client's `auth.loggedOut` (the server restarted, or the session ended) and goes to sign-in the same way, so a page that was open when the server restarted lands there, not on an error.
- **Only a path on this site is followed after sign-in** (`safeRedirect`): `https://…`, `//host` and the like go home.
- There is no avatar image from a service: a Gravatar request would tell a third party who signs in to a private, local assistant. The account menu shows initials.
- The password form checks the new password is typed twice and at least 8 characters (the server's default); the server enforces its own `auth.password.minLength`.

## Adding a screen

See [Adding a module](adding-a-module.md#7-client-screen). In short: an item in `sections.ts`, its text in `en.ts`, its page in `PAGES` in `router.ts`.

## i18n

- `t('namespace.domain.leaf')` reads the catalog; the key type is built from `en.ts`, so a misspelled key doesn't compile.
- **All visible text** comes from the catalog: labels, placeholders, titles, error sentences. Never hard-code a language in a page.
- **Jarvis is English only.** `en.ts` is the one catalog: add every new text there, in English, and nowhere else. Don't add other languages or translations. The i18n layer stays because it keeps all text in one place and the keys type-checked, not for translation.
- `{name}` placeholders: `t('api.skill.nameTaken', { name })`. Missing and unexpected params warn in the console.
- Namespaces: `api` (server error keys, `api.<domain>.*`), `nav` (brand, theme, account), `menu` (the side menu: `menu.area.<area>`, `menu.item.<domain>`, `menu.card.<domain>`), `ui` (shared widgets), then one per area for its pages: `auth`, `system`, `assistant` (`system.log.*`, `assistant.conversation.*`).

## Bootstrap 6

Bootstrap 6 renamed much of Bootstrap 5. **Don't copy v5 markup**: check a class exists in `node_modules/bootstrap/dist/css/bootstrap.css` first. What this app uses:

| Need                 | Bootstrap 5                             | Bootstrap 6 (use this)                                                                                                   |
| -------------------- | --------------------------------------- | ------------------------------------------------------------------------------------------------------------------------ |
| Background shades    | `bg-body-tertiary`                      | `bg-1` … `bg-4`, `bg-body`                                                                                               |
| Muted text           | `text-body-secondary`                   | `fg-2` (`fg-1` … `fg-4`), `fg-primary`, `fg-danger`                                                                      |
| Small text           | `small`, `fs-6`                         | `text-sm`, `text-xs`, `text-md`, `text-lg`                                                                               |
| Buttons              | `btn btn-primary`                       | `btn-solid theme-primary`, `btn-outline theme-secondary`, `btn-subtle`, `btn-text`, `btn-icon`; sizes `btn-sm`, `btn-lg` |
| Colours              | `text-bg-danger`, `alert-danger`        | a `theme-*` class: `badge theme-danger`, `alert theme-danger`                                                            |
| Dropdown             | `dropdown`, `data-bs-toggle="dropdown"` | `menu`, `menu-item`, `menu-header`, `menu-divider`, `data-bs-toggle="menu"`, `data-bs-placement="bottom-end"`            |
| Responsive utilities | `d-md-none`, `col-md-6`                 | `md:d-none`, `md:col-6` (prefix, then colon)                                                                             |
| Grid                 | `row` + `col-sm-6 col-lg-4`             | `grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3`                                                                         |
| Modal, off-canvas    | `modal`, `offcanvas`                    | `dialog`, `drawer`                                                                                                       |
| Variables            | `--bs-border-color`                     | the same, plus `--bs-bg-1` … `--bs-bg-4`                                                                                 |

Theme names: `primary`, `secondary`, `success`, `danger`, `warning`, `info`, `accent`, `inverse`. Spacing (`me-2`, `gap-2`, `p-4`), flex (`d-flex`, `align-items-center`), `border-bottom`, `fw-semibold`, `text-truncate`, `vh-100` and the like are unchanged. **There are no print utilities** (`d-print-none`).

Check a class is real before shipping it:

```bash
grep -c '\.menu-item' node_modules/bootstrap/dist/css/bootstrap.css
```

The Bootstrap JS comes in `main.ts` as the bundle (it includes the floating-position code the menu needs), so `data-bs-toggle` works with no per-component setup. Use Bootstrap's JavaScript only for a component that needs it (menu, dialog, drawer); keep everything else in Vue.

## UI rules

- Build every screen from Bootstrap components and utilities. Add a stylesheet only where Bootstrap has no class for the job; a component's `<style scoped>` is for that.
- Icons: Font Awesome (`fa-solid …`), named once in `icons.ts` when a screen has one. Give an icon-only control an `aria-label` and a `title`.
- Vue owns rendering and interaction; Vue Router owns navigation. There is no Vue i18n or state-management plugin: shared state is a module-level `ref` in a `.ts` file (see `theme.ts`).
- Browser storage (`localStorage`) is only for conveniences (theme, language, menu state) and is always wrapped in `try`/`catch`: it can be blocked, and the app must still work.
- Show an API error with `errorMessage(error)`, never `error.message`.
- A screen lazy-loads (`() => import(…)`) so the first page stays small.

## Build

`npm run build -w @jarvis/client` writes `apps/client/dist`. `__APP_VERSION__` (the root `package.json` version) and `__APP_BUILD__` (the short git commit, build time and mode) are injected by `vite.config.ts` and read through `version.ts`.
