import { defineModule } from '@jarvis/module';

import { TelegramSettingsSchema } from './src/types.ts';

// ✈️ Telegram (docs/telegram.md), a module (docs/modules.md): a notification channel. This file stays light: the rest is
// imported when it is on.

export default defineModule({
    id: 'telegram',
    name: 'Telegram',
    icon: '✈️',
    description: 'Notifications on your phone through your own Telegram bot (made with @BotFather), with ✓ Got it, ⏹ Stop and Snooze buttons; their text goes through Telegram (docs/telegram.md).',
    // It needs a bot token and a chat id first.
    enabledByDefault: false,
    settings: TelegramSettingsSchema,
    async create(host) {
        const { TelegramChannel } = await import('./src/channel.ts');
        const { TelegramProvider } = await import('./src/provider.ts');
        const target = () => ({ token: host.settings().botToken, chatId: host.settings().chatId });
        const channel = new TelegramChannel({ ...target(), logger: host.logger });
        if (!channel.setUp) host.logger.warn('Telegram is on, but not set up: modules.telegram needs botToken and chatId.');
        // A new bot or chat, saved in the config file, is used at once.
        return { provider: new TelegramProvider(channel), channels: [channel], reload: () => channel.configure(target()) };
    }
});
