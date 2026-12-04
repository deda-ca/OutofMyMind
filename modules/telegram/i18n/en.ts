// The Telegram module's text (docs/modules.md, Its text): the client puts it under `module.telegram`. English only, as the rest.

export default {
    botToken: 'Bot token',
    botTokenHint: 'Make a bot with @BotFather in Telegram (/newbot), and paste the token it gives you.',
    pair: 'Waiting for your chat: open {link} on your phone and press Start, or send {bot} the code {code}.',
    oldSettings: 'The bot’s token and chat are in the Vault and Jarvis’s data now: delete botToken and chatId from modules.telegram in the configuration, and the token’s line in .env.',
    forgetChat: 'Forget the chat',
    forgetChatHint: 'Stop sending to this chat, and pair again with a new code'
} as const;
