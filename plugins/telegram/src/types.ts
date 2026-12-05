import z from 'zod';

import { VOICE_REPLIES } from '@jarvis/plugin';

// ✈️ Telegram (docs/telegram.md): its settings, `plugins.telegram` in the settings. Its token is in the Vault, its chat in its store.

/** `plugins.telegram`: when a reply is also a voice note (set on its card). The bot's token and chat are set up on its card too. */
export const TelegramSettingsSchema = z
    .object({
        voiceReplies: z.enum(VOICE_REPLIES).default('voice').meta({
            kind: 'text',
            description: 'When Jarvis also answers with a voice note, in its voice, after the text: voice (only to a voice note), always, or off.',
            example: 'voice'
        })
    })
    .strict();

export type TelegramSettings = z.infer<typeof TelegramSettingsSchema>;
