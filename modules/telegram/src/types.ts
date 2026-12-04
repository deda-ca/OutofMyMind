import z from 'zod';

// ✈️ Telegram (docs/telegram.md): its settings, `modules.telegram` in the config file. Its token is in the Vault, its chat in its store.

/**
 * `modules.telegram` in the config file: only `enabled` now. The two fields are what Telegram had before 2026-12-04, moved
 * into the Vault (the token) and the module's store (the chat) once, then ignored (docs/telegram.md).
 */
export const TelegramSettingsSchema = z
    .object({
        botToken: z.string().trim().max(200).default('').meta({
            kind: 'text',
            description:
                'No longer used: the bot’s token is pasted on Assistant → Tools → Telegram and kept in the Vault. One written here (Telegram before 2026-12-04) is moved into the Vault once; then delete it, and its line in .env.',
            example: ''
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
            .meta({
                kind: 'text',
                description:
                    'No longer used: your chat with the bot is found by itself, when you send it the code shown on Assistant → Tools → Telegram. One written here is kept once; then delete it.',
                example: ''
            })
    })
    .strict();

export type TelegramSettings = z.infer<typeof TelegramSettingsSchema>;
