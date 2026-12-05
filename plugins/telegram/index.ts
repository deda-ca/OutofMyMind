import { definePlugin } from '@jarvis/plugin';

import { TelegramSettingsSchema } from './src/types.ts';

// ✈️ Telegram (docs/telegram.md), a plugin (docs/plugins.md): the owner talks to Jarvis through their own bot (a
// messenger, docs/messengers.md), and notifications reach them there (a notification channel). This file stays light:
// the rest is imported when it is on.

export default definePlugin({
    id: 'telegram',
    name: 'Telegram',
    icon: '✈️',
    description:
        'Talk to Jarvis from your phone through your own Telegram bot (made with @BotFather), by text or voice note; notifications come there too, with ✓ Got it, ⏹ Stop and Snooze buttons. Their text goes through Telegram (docs/telegram.md).',
    // It needs a bot first.
    enabledByDefault: false,
    setup: 'Needs the owner’s own bot: in Telegram they open @BotFather, send /newbot, choose a name and a username ending in "bot", and get a token. Turn Telegram on (plugins.telegram.enabled), then settings__secret telegram bot-token: its box takes the token, never the conversation. Then the owner pairs their chat: settings__check plugins.telegram gives the link and the code (also on its card: screen__open ai-tool). voiceReplies says whether it answers a voice note by voice.',
    settings: TelegramSettingsSchema,
    // The bot's token: typed on its card on the Tools screen, kept in the Vault.
    secrets: [{ name: 'bot-token', label: 'plugin.telegram.botToken', hint: 'plugin.telegram.botTokenHint' }],
    async create(host) {
        const { TelegramBot } = await import('./src/bot.ts');
        const { TelegramChannel } = await import('./src/channel.ts');
        const { TelegramMessenger } = await import('./src/messenger.ts');
        const { TelegramProvider } = await import('./src/provider.ts');
        const { TelegramSetup } = await import('./src/setup.ts');
        // Not set up until its token is read from the Vault, just below, and its chat from its store.
        let setup: InstanceType<typeof TelegramSetup> | null = null;
        const bot = new TelegramBot({ token: '', chatId: '', logger: host.logger, onPaired: (chatId) => setup!.paired(chatId), onChange: () => host.changed() });
        const channel = new TelegramChannel(bot);
        const voiceReplies = () => host.settings().voiceReplies;
        const messenger = new TelegramMessenger(bot, voiceReplies);
        setup = new TelegramSetup(host, bot);
        await setup.load();
        // A token typed or removed, and the Vault unlocked or locked: read again.
        for (const name of ['vault.changed', 'vault.unlocked', 'vault.locked'] as const) host.events.on(name, () => void setup.load());
        const provider = new TelegramProvider({
            bot,
            channel,
            setup,
            voiceReplies,
            setVoiceReplies: async (value) => {
                if (!host.saveSettings) throw new Error('Settings can’t be saved here.');
                await host.saveSettings({ voiceReplies: value });
            }
        });
        return { provider, channels: [channel], messengers: [messenger], reload: () => setup.load() };
    }
});
