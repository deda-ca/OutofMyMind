import z from 'zod';

// ✈️ Telegram (docs/telegram.md): its settings, `modules.telegram` in the config file. Its token is in the Vault, its chat in its store.

/** `modules.telegram` in the config file: only `enabled`, which the host adds. The bot's token and chat are set up on its card. */
export const TelegramSettingsSchema = z.object({}).strict();

export type TelegramSettings = z.infer<typeof TelegramSettingsSchema>;
