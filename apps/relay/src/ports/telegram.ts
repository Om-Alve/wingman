// Sends one plain-text message to the wearer's own Telegram chat.
export type TelegramPort = {
  send(text: string): Promise<void>;
};
