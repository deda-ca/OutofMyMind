import type { TranslationKey } from '../i18n/index.ts';
import { waitingCount } from '../alerts.ts';
import type { Ref } from 'vue';
import { ICONS } from '../icons.ts';
import { MENU_AREAS, MENU_SCREENS, menuScreenName, type MenuArea, type MenuScreen, type MenuScreenName } from '@jarvis/shared';

/** One screen: its domain, label, icon, and the one-line description on its Overview card. */
export interface AppSectionItem {
    /** The screen's domain, singular: `conversation`, `log`. Its path is `/<area>/<domain>`. */
    domain: string;
    /** The route name, `<area>-<domain>`. */
    name: string;
    /** The path, `/<area>/<domain>`. */
    path: string;
    label: TranslationKey;
    icon: string;
    description: TranslationKey;
    /** A count next to the label when above 0. */
    badge?: Readonly<Ref<number>>;
    /** A plugin's screen (docs/plugins.md): shown only while that plugin is on. */
    plugin?: string;
}

/** A group of screens under a heading: one area of the app (`assistant`, `system`), which starts their paths. */
export interface AppSection {
    area: string;
    header: TranslationKey;
    items: AppSectionItem[];
}

/** How a menu screen is shown: its label, icon, its Overview card's line, and a count beside it. */
type ScreenLook = Pick<AppSectionItem, 'label' | 'icon' | 'description' | 'badge'>;

/** Each area's heading. */
const HEADERS: Record<MenuArea, TranslationKey> = { assistant: 'menu.area.assistant', ai: 'menu.area.ai', system: 'menu.area.system' };

/** How each screen is shown, by its route name. The screens themselves, and their order, are `MENU_SCREENS` (`@jarvis/shared`). */
const LOOKS: Record<MenuScreenName, ScreenLook> = {
    'assistant-conversation': { label: 'menu.item.conversation', icon: ICONS.conversation, description: 'menu.card.conversation' },
    'assistant-reading': { label: 'menu.item.reading', icon: ICONS.reading, description: 'menu.card.reading' },
    'assistant-workspace': { label: 'menu.item.workspace', icon: ICONS.workspace, description: 'menu.card.workspace' },
    'assistant-todo': { label: 'menu.item.todo', icon: ICONS.todo, description: 'menu.card.todo' },
    'assistant-schedule': { label: 'menu.item.schedule', icon: ICONS.schedule, description: 'menu.card.schedule' },
    'assistant-script': { label: 'menu.item.script', icon: ICONS.script, description: 'menu.card.script' },
    'assistant-notification': { label: 'menu.item.notification', icon: ICONS.notification, description: 'menu.card.notification', badge: waitingCount },
    'assistant-transcript': { label: 'menu.item.transcript', icon: ICONS.transcript, description: 'menu.card.transcript' },
    'assistant-browser': { label: 'menu.item.browser', icon: ICONS.browser, description: 'menu.card.browser' },
    'ai-memory': { label: 'menu.item.memory', icon: ICONS.memory, description: 'menu.card.memory' },
    'ai-person': { label: 'menu.item.person', icon: ICONS.person, description: 'menu.card.person' },
    'ai-device': { label: 'menu.item.device', icon: ICONS.device, description: 'menu.card.device' },
    'ai-agent': { label: 'menu.item.agent', icon: ICONS.agent, description: 'menu.card.agent' },
    'ai-tool': { label: 'menu.item.tool', icon: ICONS.tool, description: 'menu.card.tool' },
    'ai-skill': { label: 'menu.item.skill', icon: ICONS.skill, description: 'menu.card.skill' },
    'ai-engine': { label: 'menu.item.engine', icon: ICONS.engine, description: 'menu.card.engine' },
    'ai-voice': { label: 'menu.item.voice', icon: ICONS.voice, description: 'menu.card.voice' },
    'system-overview': { label: 'menu.item.overview', icon: ICONS.overview, description: 'menu.card.overview' },
    'system-log': { label: 'menu.item.log', icon: ICONS.log, description: 'menu.card.log' },
    'system-debug': { label: 'menu.item.debug', icon: ICONS.debug, description: 'menu.card.debug' },
    'system-config': { label: 'menu.item.config', icon: ICONS.config, description: 'menu.card.config' },
    'system-change': { label: 'menu.item.change', icon: ICONS.change, description: 'menu.card.change' },
    'system-database': { label: 'menu.item.database', icon: ICONS.database, description: 'menu.card.database' },
    'system-a2ui': { label: 'menu.item.a2ui', icon: ICONS.a2ui, description: 'menu.card.a2ui' },
    'system-vault': { label: 'menu.item.vault', icon: ICONS.vault, description: 'menu.card.vault' },
    'system-maintenance': { label: 'menu.item.maintenance', icon: ICONS.maintenance, description: 'menu.card.maintenance' }
};

/**
 * The app's screens, grouped by area: the side menu, the Overview page's cards and the router's routes all come from
 * this list, built from `MENU_SCREENS` (`@jarvis/shared`), which the server's `screen__open` reads too (docs/bubble.md,
 * Step 3). Add a screen there, its look in `LOOKS`, then give it a page in router.ts (a PlaceholderPage until it's built).
 */
export const SECTIONS: AppSection[] = MENU_AREAS.map((area) => ({
    area,
    header: HEADERS[area],
    items: MENU_SCREENS.filter((screen) => screen.area === area).map((screen: MenuScreen) => {
        const name = menuScreenName(screen);
        return { domain: screen.domain, name, path: `/${screen.area}/${screen.domain}`, ...LOOKS[name], ...(screen.plugin ? { plugin: screen.plugin } : {}) };
    })
}));

/** The sections as the menu shows them: a plugin's screens only while it is on. */
export function visibleSections(on: ReadonlySet<string>): AppSection[] {
    return SECTIONS.map((section) => ({ ...section, items: section.items.filter((item) => !item.plugin || on.has(item.plugin)) }));
}
