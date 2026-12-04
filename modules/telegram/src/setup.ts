import type { ModuleHost } from '@jarvis/module';

import type { TelegramChannel } from './channel.ts';
import type { TelegramSettings } from './types.ts';

/** The bot's token in the Vault: `host.secrets` (docs/vault.md, A module's secrets). */
export const BOT_TOKEN = 'bot-token';
/** The owner's chat with the bot, found by pairing: in the module's store. */
const CHAT_KEY = 'chatId';

/**
 * ✈️ Telegram's setup (docs/telegram.md): its token from the Vault, its chat from its store, given to the channel again
 * whenever either may have changed (a token typed, the Vault locked or unlocked, a chat paired or forgotten).
 */
export class TelegramSetup {
    private readonly host: ModuleHost<TelegramSettings>;
    private readonly channel: TelegramChannel;
    /** One load at a time: a token moved into the Vault is itself a `vault.changed`. */
    private loading: Promise<void> = Promise.resolve();

    constructor(host: ModuleHost<TelegramSettings>, channel: TelegramChannel) {
        this.host = host;
        this.channel = channel;
    }

    /** Reads the token and the chat again, and gives them to the channel. */
    public load(): Promise<void> {
        this.loading = this.loading.then(() => this.read()).catch((error: unknown) => this.host.logger.warn({ err: error }, 'Telegram: its token or chat couldn’t be read.'));
        return this.loading;
    }

    /** The owner sent the pairing code: their chat is kept. */
    public async paired(chatId: string): Promise<void> {
        await this.host.store.set(CHAT_KEY, chatId);
        this.host.changed();
    }

    /** Forgets the owner's chat: the channel pairs again, with a new code. */
    public async forget(): Promise<void> {
        await this.host.store.set(CHAT_KEY, '');
        this.host.logger.info('Telegram: the chat was forgotten; pairing again.');
        await this.load();
    }

    private async read(): Promise<void> {
        const locked = this.host.vault.locked();
        const token = locked ? '' : ((await this.host.secrets.get(BOT_TOKEN)) ?? '');
        const kept = await this.host.store.get(CHAT_KEY);
        await this.channel.configure({ token, chatId: typeof kept === 'string' ? kept : '', locked });
        this.host.changed();
    }
}
