import { ModuleProvider, type ProviderStatus, type Tool } from '@jarvis/module';

import type { TelegramChannel } from './channel.ts';

/**
 * ✈️ Telegram on the Tools screen (docs/telegram.md): no tools, as the model reaches the owner through 🔔 Notify; its
 * card says whether the bot works, and why not.
 */
export class TelegramProvider extends ModuleProvider {
    readonly id = 'telegram';
    readonly name = 'Telegram';
    readonly icon = '✈️';
    readonly description = 'Notifications on your phone through your own Telegram bot, with ✓ Got it, ⏹ Stop and Snooze buttons. Sent with the others by 🔔 Notify.';
    readonly instructions = '';
    private readonly channel: TelegramChannel;

    constructor(channel: TelegramChannel) {
        super();
        this.channel = channel;
    }

    protected makeTools(): Tool[] {
        return [];
    }

    public override status(): { status: ProviderStatus; error: string | null } {
        const view = this.channel.view();
        return view.status === 'ready' ? { status: 'ready', error: null } : { status: 'failed', error: view.error };
    }
}
