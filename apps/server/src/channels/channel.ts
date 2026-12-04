// A channel (docs/notifications.md, Concepts): one way to reach the owner. The interface is in @jarvis/module, so a module
// can add one (Telegram, docs/telegram.md); the Jarvis screens and the Android phones are the server's own.
export { ChannelUnavailable, type AcknowledgeHandler, type ChannelHandlers, type NotificationChannel } from '@jarvis/module';
