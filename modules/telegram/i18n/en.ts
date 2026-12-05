// The Telegram module's text (docs/modules.md, Its text): the client puts it under `module.telegram`. English only, as the rest.

export default {
    botToken: 'Bot token',
    botTokenHint: 'Make a bot with @BotFather in Telegram (/newbot), and paste the token it gives you.',
    pair: 'Waiting for your chat: open {link} on your phone and press Start, or send {bot} the code {code}.',
    forgetChat: 'Forget the chat',
    forgetChatHint: 'Stop answering and sending to this chat, and pair again with a new code',
    voiceRepliesVoice: '🔊 Voice replies: to voice notes',
    voiceRepliesAlways: '🔊 Voice replies: always',
    voiceRepliesOff: '🔇 Voice replies: off',
    voiceRepliesHint: 'When Jarvis also answers with a voice note after the text. Press to change: to voice notes, always, or off.'
} as const;
