import z from 'zod';

// 🧭 Browser (docs/browser.md): its settings, `plugins.browser` in the config file.

/** Whether the window shows: `auto` shows it when there is a screen. */
export const WINDOW_MODES = ['auto', 'shown', 'hidden'] as const;

export type WindowMode = (typeof WINDOW_MODES)[number];

/** `plugins.browser` in the config file. Read when the browser opens: a change applies the next time it does. */
export const BrowserSettingsSchema = z
    .object({
        window: z.enum(WINDOW_MODES).default('auto').meta({
            kind: 'text',
            description: 'auto: the window shows when there is a screen (a desktop session), so you can watch and take over; shown or hidden to choose. Applies the next time it opens.',
            example: 'auto'
        }),
        // These three loosen what the browser may reach or tell: the owner's own (docs/setup-by-talking.md, What Jarvis never sets).
        private: z
            .boolean()
            .default(false)
            .meta({ kind: 'bool', ownerOnly: true, description: 'Let browser__open reach this machine and its network (your router’s page, a NAS). Off: public addresses only.' }),
        webdriver: z.boolean().default(true).meta({
            kind: 'bool',
            ownerOnly: true,
            description:
                'Tell sites the browser is driven by Jarvis (navigator.webdriver true, as Chromium does when it is automated). Off: it reads false, so sites that refuse an automated browser (a Google sign-in) let Jarvis in. Sites may still tell; their terms may not allow it. Applies the next time it opens.'
        }),
        keepOpen: z.boolean().default(false).meta({
            kind: 'bool',
            ownerOnly: true,
            description:
                'Keep the browser open when Jarvis stops or restarts. It is then reached on a port on 127.0.0.1 that any program on this machine can use, with your signed-in accounts. Off: it closes with Jarvis.'
        })
    })
    .strict();

export type BrowserSettings = z.infer<typeof BrowserSettingsSchema>;
