import { ModuleProvider, type ProviderAction, type ProviderStatus, type Tool, type ToolNotice } from '@jarvis/module';

import type { TelegramChannel } from './channel.ts';
import type { TelegramSetup } from './setup.ts';

/**
 * ✈️ Telegram on the Tools screen (docs/telegram.md): no tools, as the model reaches the owner through 🔔 Notify. Its card
 * takes the bot's token (a secret, kept in the Vault), shows the pairing link until the owner's chat is found, and says
 * whether the bot works, and why not.
 */
export class TelegramProvider extends ModuleProvider {
    readonly id = 'telegram';
    readonly name = 'Telegram';
    readonly icon = '✈️';
    readonly description = 'Notifications on your phone through your own Telegram bot, with ✓ Got it, ⏹ Stop and Snooze buttons. Sent with the others by 🔔 Notify.';
    readonly instructions = '';
    private readonly channel: TelegramChannel;
    private readonly setup: TelegramSetup;

    constructor(channel: TelegramChannel, setup: TelegramSetup) {
        super();
        this.channel = channel;
        this.setup = setup;
    }

    protected makeTools(): Tool[] {
        return [];
    }

    public override status(): { status: ProviderStatus; error: string | null } {
        // Pairing is the owner's turn, not a failure: its link is a notice.
        if (this.channel.pairing()?.link) return { status: 'ready', error: null };
        const view = this.channel.view();
        return view.status === 'ready' ? { status: 'ready', error: null } : { status: 'failed', error: view.error };
    }

    public notices(): ToolNotice[] {
        const notices: ToolNotice[] = [];
        const pairing = this.channel.pairing();
        if (pairing?.link) notices.push({ key: 'module.telegram.pair', params: { link: pairing.link, bot: pairing.bot ?? '', code: pairing.code }, level: 'warning', since: null });
        if (this.channel.setUp && this.setup.leftInConfig()) notices.push({ key: 'module.telegram.oldSettings', params: {}, level: 'info', since: null });
        return notices;
    }

    public actions(): ProviderAction[] {
        return this.channel.setUp ? [{ id: 'forget-chat', key: 'module.telegram.forgetChat', hint: 'module.telegram.forgetChatHint' }] : [];
    }

    public async act(id: string): Promise<void> {
        if (id === 'forget-chat') await this.setup.forget();
    }
}
