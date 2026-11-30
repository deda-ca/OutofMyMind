import type { TranslationKey } from '../../../i18n/index.ts';
import type { Ref } from 'vue';
import { ICONS } from '../../../icons.ts';

/** One admin screen: its route name, label, icon, and the one-line description on its home page card. */
export interface AdminSectionItem {
    name: string;
    label: TranslationKey;
    icon: string;
    description: TranslationKey;
    /** A count next to the label when above 0. */
    badge?: Readonly<Ref<number>>;
}

/** A group of admin screens under a heading. */
export interface AdminSection {
    header: TranslationKey;
    items: AdminSectionItem[];
}

/**
 * The admin app's screens, grouped: the sidebar, the home page's cards and the router's routes all come from this
 * list. Add a screen here, then give it a page in router.ts (a PlaceholderPage until it's built).
 */
export const ADMIN_SECTIONS: AdminSection[] = [
    {
        header: 'admin.nav.assistant',
        items: [
            { name: 'admin-conversations', label: 'admin.nav.conversations', icon: ICONS.conversations, description: 'admin.card.conversations' },
            { name: 'admin-skills', label: 'admin.nav.skills', icon: ICONS.skills, description: 'admin.card.skills' },
            { name: 'admin-devices', label: 'admin.nav.devices', icon: ICONS.devices, description: 'admin.card.devices' }
        ]
    },
    {
        header: 'admin.nav.system',
        items: [
            { name: 'admin-logs', label: 'admin.nav.logs', icon: ICONS.logs, description: 'admin.card.logs' },
            { name: 'admin-config', label: 'admin.nav.config', icon: ICONS.config, description: 'admin.card.config' },
            { name: 'admin-maintenance', label: 'admin.nav.maintenance', icon: ICONS.maintenance, description: 'admin.card.maintenance' }
        ]
    }
];
