import z from 'zod';

// ✈️ Telegram (docs/telegram.md): its settings, `modules.telegram` in the config file.

/** `modules.telegram` in the config file. Applied on save: a new bot or chat is used at once. */
export const TelegramSettingsSchema = z
    .object({
        botToken: z.string().trim().max(200).default('').meta({
            kind: 'text',
            description: 'The bot’s token, from @BotFather: write it as ${JARVIS_TELEGRAM_BOT_TOKEN} and put the token in .env. Jarvis’s alone: only one program can receive a bot’s updates.',
            example: '${JARVIS_TELEGRAM_BOT_TOKEN}'
        }),
        chatId: z
            .union([
                z.int(),
                z
                    .string()
                    .trim()
                    .regex(/^(-?\d{1,20})?$/, 'Expected a chat id: digits, e.g. "123456789"')
            ])
            .transform((value) => String(value))
            .default('')
            .meta({ kind: 'text', description: 'Your chat with the bot: send it /start, and Assistant → Notifications shows the id.', example: '123456789' })
    })
    .strict();

export type TelegramSettings = z.infer<typeof TelegramSettingsSchema>;
