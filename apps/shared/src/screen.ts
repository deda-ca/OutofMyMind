// The app's menu screens and the places Jarvis can open (docs/bubble.md, Step 3: opening places). One list for both
// sides: the client builds its menu, the Overview's cards and its routes from `MENU_SCREENS` (with each screen's label
// and icon), and the server's `screen__open` checks a place against it and lists the screens to the model.
// The actions a page offers (Step 5: actions on a page) are described here too: `screen__act` and its checks.

/** One screen of the menu: its area and domain (the route name is `<area>-<domain>`, its path `/<area>/<domain>`). */
export interface MenuScreen {
    area: string;
    domain: string;
    /** A plugin's screen (docs/plugins.md): there only while that plugin is on. */
    plugin?: string;
    /** For the model, in a few words: what the screen is for (`screen__open`'s description). Never shown. */
    about: string;
}

/** The menu's areas, in order: each starts its screens' paths and route names. */
export const MENU_AREAS = ['assistant', 'ai', 'system'] as const;
export type MenuArea = (typeof MENU_AREAS)[number];

/** The menu's screens, in the order the menu shows them. Add a screen here, then its label and icon in the client's `sections.ts`. */
export const MENU_SCREENS = [
    { area: 'assistant', domain: 'conversation', about: 'conversations with Jarvis' },
    { area: 'assistant', domain: 'reading', about: 'texts read aloud' },
    { area: 'assistant', domain: 'workspace', about: 'the workspace: the user’s files' },
    { area: 'assistant', domain: 'todo', about: 'the master to-do' },
    { area: 'assistant', domain: 'schedule', about: 'timers, alarms, reminders and tasks' },
    { area: 'assistant', domain: 'script', about: 'scripts and commands: runs, undo, what is allowed' },
    { area: 'assistant', domain: 'notification', about: 'notifications sent to the phone' },
    { area: 'assistant', domain: 'transcript', about: 'what was heard, day by day' },
    { area: 'assistant', domain: 'browser', plugin: 'browser', about: 'Jarvis’s browser, live' },
    { area: 'ai', domain: 'memory', about: 'what Jarvis remembers' },
    { area: 'ai', domain: 'person', about: 'the voices Jarvis knows' },
    { area: 'ai', domain: 'device', about: 'paired phones: add one, rename, remove' },
    { area: 'ai', domain: 'agent', about: 'agents' },
    { area: 'ai', domain: 'tool', about: 'tools and MCP servers' },
    { area: 'ai', domain: 'skill', about: 'skills' },
    { area: 'ai', domain: 'engine', about: 'AI engines and models' },
    { area: 'ai', domain: 'voice', about: 'voices' },
    { area: 'system', domain: 'overview', about: 'the server’s status' },
    { area: 'system', domain: 'log', about: 'the server’s log' },
    { area: 'system', domain: 'debug', about: 'what the models are sent, live' },
    { area: 'system', domain: 'config', about: 'the settings' },
    { area: 'system', domain: 'change', about: 'the history: every change by the user or Jarvis, to undo or redo' },
    { area: 'system', domain: 'database', about: 'the database, raw: collections, records, versions and changes' },
    { area: 'system', domain: 'a2ui', about: 'the A2UI parts Jarvis draws for forms and views, on examples' },
    { area: 'system', domain: 'vault', about: 'accounts and passwords' },
    { area: 'system', domain: 'maintenance', about: 'backups and storage' }
] as const satisfies readonly (MenuScreen & { area: MenuArea })[];

type MenuScreenEntry = (typeof MENU_SCREENS)[number];
/** A menu screen's route name: `assistant-schedule`. */
export type MenuScreenName = MenuScreenEntry extends infer Screen ? (Screen extends { area: infer Area extends string; domain: infer Domain extends string } ? `${Area}-${Domain}` : never) : never;

/** A screen's route name: `<area>-<domain>`. */
export function menuScreenName(screen: { area: string; domain: string }): MenuScreenName {
    return `${screen.area}-${screen.domain}` as MenuScreenName;
}

/** The menu's screens as they are now: a plugin's only while it is on. */
export function menuScreensOn(on: ReadonlySet<string>): MenuScreen[] {
    return MENU_SCREENS.filter((screen: MenuScreen) => !screen.plugin || on.has(screen.plugin));
}

/** The tool that opens a place: `screen__open` (its provider's id and its name). */
export const SCREEN_PROVIDER_ID = 'screen';
export const SCREEN_OPEN_TOOL = 'open';

/**
 * A place `screen__open` opens: a to-do list by its id (none: the master to-do), a file in the workspace by its path,
 * a conversation by its id, or a menu screen by its route name.
 */
export type ScreenPlace = { place: 'todo'; list?: number } | { place: 'file'; path: string } | { place: 'conversation'; id: number } | { place: MenuScreenName };

/**
 * A file's path in the workspace as the Workspace screen names it, from what the model wrote: `/` between folders, no
 * leading `./`, and `.md` added when there is no extension (as the Workspace tools do). The server checks it, and the
 * client opens it, with this same path.
 */
export function placeFilePath(path: string): string {
    const clean = path
        .trim()
        .replace(/\\/g, '/')
        .replace(/^(\.\/+)+/, '');
    const name = clean.slice(clean.lastIndexOf('/') + 1);
    // As Node's `path.extname`: a dot after the name's first character.
    return name.lastIndexOf('.') > 0 ? clean : `${clean}.md`;
}

// ------------------------------------------------------------------ actions on a page (docs/bubble.md, Step 5)

/** The tool that does one of the page's actions: `screen__act`. */
export const SCREEN_ACT_TOOL = 'act';

/** The most actions a screen offers. */
export const SCREEN_ACTIONS_MAX = 20;
/** The most arguments an action takes. */
export const SCREEN_ACTION_ARGS_MAX = 4;
/** The longest result an action gives back, in characters. */
export const SCREEN_ACTION_RESULT_MAX = 500;
/** An action's id: lower case, digits and `-` (`fold-all`). */
export const SCREEN_ACTION_ID = /^[a-z][a-z0-9-]{0,39}$/;
/** An argument's name: a word (`heading`, `todoId`). */
export const SCREEN_ACTION_ARG_NAME = /^[a-zA-Z][a-zA-Z0-9]{0,29}$/;

/** What an action's argument is. */
export const SCREEN_ACTION_ARG_TYPES = ['string', 'number', 'boolean'] as const;
export type ScreenActionArgType = (typeof SCREEN_ACTION_ARG_TYPES)[number];

/** One argument of an action: its type, a few words for the model, and whether it may be left out. */
export interface ScreenActionArg {
    type: ScreenActionArgType;
    about: string;
    optional?: boolean;
}

/**
 * Something that can be done on the page open, as a click would (docs/bubble.md, Step 5): its id, a few words for the
 * model, and its arguments by name. It changes only what the screen shows, never data. The page runs it in the browser.
 */
export interface ScreenAction {
    id: string;
    about: string;
    args?: Record<string, ScreenActionArg>;
}

/** What is wrong with a call's arguments for an action, in words for the model; null when they fit. */
export function screenActionProblem(action: ScreenAction, args: Record<string, unknown>): string | null {
    const wanted = action.args ?? {};
    const unknown = Object.keys(args).filter((name) => !(name in wanted));
    if (unknown.length) {
        const names = Object.keys(wanted);
        return `${action.id} takes ${names.length ? names.join(', ') : 'no arguments'}, not ${unknown.join(', ')}.`;
    }
    for (const [name, arg] of Object.entries(wanted)) {
        const value = args[name];
        if (value === undefined || value === null) {
            if (!arg.optional) return `${action.id} needs ${name} (${arg.type}: ${arg.about}).`;
        } else if (typeof value !== arg.type || (arg.type === 'number' && !Number.isFinite(value))) return `${action.id}'s ${name} must be a ${arg.type} (${arg.about}).`;
    }
    return null;
}
