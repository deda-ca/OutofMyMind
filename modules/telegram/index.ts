import { defineModule } from '@jarvis/module';

import { TelegramSettingsSchema } from './src/types.ts';

// ✈️ Telegram (docs/telegram.md), a module (docs/modules.md): a notification channel. This file stays light: the rest is
// imported when it is on.

export default defineModule({
    id: 'telegram',
    name: 'Telegram',
    icon: '✈️',
    description: 'Notifications on your phone through your own Telegram bot (made with @BotFather), with ✓ Got it, ⏹ Stop and Snooze buttons; their text goes through Telegram (docs/telegram.md).',
    // It needs a bot first.
    enabledByDefault: false,
    settings: TelegramSettingsSchema,
    // The bot's token: typed on its card on the Tools screen, kept in the Vault.
    secrets: [{ name: 'bot-token', label: 'module.telegram.botToken', hint: 'module.telegram.botTokenHint' }],
    async create(host) {
        const { TelegramChannel } = await import('./src/channel.ts');
        const { TelegramProvider } = await import('./src/provider.ts');
        const { TelegramSetup } = await import('./src/setup.ts');
        // Not set up until its token is read from the Vault, just below, and its chat from its store.
        let setup: InstanceType<typeof TelegramSetup> | null = null;
        const channel = new TelegramChannel({
            token: '',
            chatId: '',
            logger: host.logger,
            onPaired: (chatId) => setup!.paired(chatId),
            onChange: () => host.changed()
        });
        setup = new TelegramSetup(host, channel);
        await setup.load();
        // A token typed or removed, and the Vault unlocked or locked: read again. A saved config file too (the old fields).
        for (const name of ['vault.changed', 'vault.unlocked', 'vault.locked'] as const) host.events.on(name, () => void setup.load());
        return { provider: new TelegramProvider(channel, setup), channels: [channel], reload: () => setup.load() };
    }
});
