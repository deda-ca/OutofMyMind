import type { TranslationKey } from '../i18n/index.ts';
import { waitingCount } from '../alerts.ts';
import type { Ref } from 'vue';
import { ICONS } from '../icons.ts';

/** One screen: its domain, label, icon, and the one-line description on its Overview card. */
export interface AppSectionItem {
    /** The screen's domain, singular: `conversation`, `log`. Its path is `/<area>/<domain>`. */
    domain: string;
    /** The route name, `<area>-<domain>`. Built by `section()`. */
    name: string;
    /** The path, `/<area>/<domain>`. Built by `section()`. */
    path: string;
    label: TranslationKey;
    icon: string;
    description: TranslationKey;
    /** A count next to the label when above 0. */
    badge?: Readonly<Ref<number>>;
    /** A module's screen (docs/modules.md): shown only while that module is on. */
    module?: string;
}

/** A group of screens under a heading: one area of the app (`assistant`, `system`), which starts their paths. */
export interface AppSection {
    area: string;
    header: TranslationKey;
    items: AppSectionItem[];
}

/** A section, with each item's route name and path built from the area and its domain. */
function section(area: string, header: TranslationKey, items: Omit<AppSectionItem, 'name' | 'path'>[]): AppSection {
    return { area, header, items: items.map((item) => ({ ...item, name: `${area}-${item.domain}`, path: `/${area}/${item.domain}` })) };
}

/**
 * The app's screens, grouped by area: the side menu, the Overview page's cards and the router's routes all come from
 * this list. Add a screen here, then give it a page in router.ts (a PlaceholderPage until it's built).
 */
export const SECTIONS: AppSection[] = [
    section('assistant', 'menu.area.assistant', [
        { domain: 'conversation', label: 'menu.item.conversation', icon: ICONS.conversation, description: 'menu.card.conversation' },
        { domain: 'reading', label: 'menu.item.reading', icon: ICONS.reading, description: 'menu.card.reading' },
        { domain: 'file', label: 'menu.item.file', icon: ICONS.file, description: 'menu.card.file' },
        { domain: 'todo', label: 'menu.item.todo', icon: ICONS.todo, description: 'menu.card.todo' },
        { domain: 'schedule', label: 'menu.item.schedule', icon: ICONS.schedule, description: 'menu.card.schedule' },
        { domain: 'notification', label: 'menu.item.notification', icon: ICONS.notification, description: 'menu.card.notification', badge: waitingCount },
        { domain: 'transcript', label: 'menu.item.transcript', icon: ICONS.transcript, description: 'menu.card.transcript' },
        { domain: 'browser', label: 'menu.item.browser', icon: ICONS.browser, description: 'menu.card.browser', module: 'browser' }
    ]),
    section('ai', 'menu.area.ai', [
        { domain: 'memory', label: 'menu.item.memory', icon: ICONS.memory, description: 'menu.card.memory' },
        { domain: 'person', label: 'menu.item.person', icon: ICONS.person, description: 'menu.card.person' },
        { domain: 'agent', label: 'menu.item.agent', icon: ICONS.agent, description: 'menu.card.agent' },
        { domain: 'tool', label: 'menu.item.tool', icon: ICONS.tool, description: 'menu.card.tool' },
        { domain: 'skill', label: 'menu.item.skill', icon: ICONS.skill, description: 'menu.card.skill' },
        { domain: 'engine', label: 'menu.item.engine', icon: ICONS.engine, description: 'menu.card.engine' },
        { domain: 'voice', label: 'menu.item.voice', icon: ICONS.voice, description: 'menu.card.voice' }
    ]),
    section('system', 'menu.area.system', [
        { domain: 'overview', label: 'menu.item.overview', icon: ICONS.overview, description: 'menu.card.overview' },
        { domain: 'log', label: 'menu.item.log', icon: ICONS.log, description: 'menu.card.log' },
        { domain: 'debug', label: 'menu.item.debug', icon: ICONS.debug, description: 'menu.card.debug' },
        { domain: 'config', label: 'menu.item.config', icon: ICONS.config, description: 'menu.card.config' },
        { domain: 'account', label: 'menu.item.account', icon: ICONS.account, description: 'menu.card.account' },
        { domain: 'maintenance', label: 'menu.item.maintenance', icon: ICONS.maintenance, description: 'menu.card.maintenance' }
    ])
];

/** The sections as the menu shows them: a module's screens only while it is on. */
export function visibleSections(on: ReadonlySet<string>): AppSection[] {
    return SECTIONS.map((section) => ({ ...section, items: section.items.filter((item) => !item.module || on.has(item.module)) }));
}
