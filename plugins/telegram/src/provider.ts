import { PluginProvider, VOICE_REPLIES, type ProviderAction, type ProviderStatus, type Tool, type ToolNotice, type VoiceReplies } from '@jarvis/plugin';

import type { TelegramChannel } from './channel.ts';
import type { TelegramBot } from './bot.ts';
import type { TelegramSetup } from './setup.ts';

/** The card's button for voice replies: its label says the choice now; a press moves to the next. */
const VOICE_ACTION = 'voice-replies';
/** Its label for each choice. */
const VOICE_LABELS: Record<VoiceReplies, string> = { voice: 'plugin.telegram.voiceRepliesVoice', always: 'plugin.telegram.voiceRepliesAlways', off: 'plugin.telegram.voiceRepliesOff' };

/**
 * ✈️ Telegram on the Tools screen (docs/telegram.md): no tools, as the model reaches the owner through 🔔 Notify and the
 * owner writes to Jarvis in the chat. Its card takes the bot's token (a secret, kept in the Vault), shows the pairing link
 * until the owner's chat is found, says whether the bot works, and why not, and sets when a reply is also a voice note.
 */
export class TelegramProvider extends PluginProvider {
    readonly id = 'telegram';
    readonly name = 'Telegram';
    readonly icon = '✈️';
    readonly description = 'Talk to Jarvis from your phone, by text or voice note, through your own Telegram bot; notifications come there too, with ✓ Got it, ⏹ Stop and Snooze buttons.';
    readonly instructions = '';
    private readonly bot: TelegramBot;
    private readonly channel: TelegramChannel;
    private readonly setup: TelegramSetup;
    private readonly voiceReplies: () => VoiceReplies;
    private readonly setVoiceReplies: (value: VoiceReplies) => Promise<void>;

    constructor(parts: { bot: TelegramBot; channel: TelegramChannel; setup: TelegramSetup; voiceReplies: () => VoiceReplies; setVoiceReplies: (value: VoiceReplies) => Promise<void> }) {
        super();
        this.bot = parts.bot;
        this.channel = parts.channel;
        this.setup = parts.setup;
        this.voiceReplies = parts.voiceReplies;
        this.setVoiceReplies = parts.setVoiceReplies;
    }

    protected makeTools(): Tool[] {
        return [];
    }

    public override status(): { status: ProviderStatus; error: string | null } {
        // Pairing is the owner's turn, not a failure: its link is a notice.
        if (this.bot.pairing()?.link) return { status: 'ready', error: null };
        const view = this.channel.view();
        return view.status === 'ready' ? { status: 'ready', error: null } : { status: 'failed', error: view.error };
    }

    public notices(): ToolNotice[] {
        const notices: ToolNotice[] = [];
        const pairing = this.bot.pairing();
        if (pairing?.link) notices.push({ key: 'plugin.telegram.pair', params: { link: pairing.link, bot: pairing.bot ?? '', code: pairing.code }, level: 'warning', since: null });
        return notices;
    }

    public actions(): ProviderAction[] {
        if (!this.bot.setUp) return [];
        const now = this.voiceReplies();
        return [
            { id: VOICE_ACTION, key: VOICE_LABELS[now], hint: 'plugin.telegram.voiceRepliesHint' },
            { id: 'forget-chat', key: 'plugin.telegram.forgetChat', hint: 'plugin.telegram.forgetChatHint' }
        ];
    }

    public async act(id: string): Promise<void> {
        if (id === 'forget-chat') await this.setup.forget();
        if (id === VOICE_ACTION) {
            const now = VOICE_REPLIES.indexOf(this.voiceReplies());
            await this.setVoiceReplies(VOICE_REPLIES[(now + 1) % VOICE_REPLIES.length]!);
        }
    }
}
