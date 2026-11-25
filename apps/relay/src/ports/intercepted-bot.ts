import { Bot, type Transformer } from "grammy";
import type { BotFullInfo, Update, User } from "grammy/types";

export const TEST_BOT_TOKEN = "123456789:AAH4fakeFAKEfake_fake-FAKEfake12345678";
export const TEST_BOT_USERNAME = "bc_demo_bot";

const BOT_INFO: BotFullInfo = {
  id: 123456789,
  is_bot: true,
  first_name: "Backchannel",
  username: TEST_BOT_USERNAME,
  can_join_groups: false,
  can_read_all_group_messages: false,
  supports_guest_queries: false,
  supports_inline_queries: false,
  needs_inline_query_location: false,
  can_connect_to_business: false,
  has_main_web_app: false,
  has_topics_enabled: false,
  allows_users_to_create_topics: false,
  has_topic_sidebar: false,
  can_manage_bots: false,
  supports_join_request_queries: false,
};

const DATE = 1_764_064_800;

export const FIRST_SENT_MESSAGE_ID = 41;

export type RecordedCall = { method: string; payload: unknown };

export type InterceptedBot = { bot: Bot; calls: RecordedCall[] };

function cannedResult(method: string, messageId: () => number): unknown {
  return method === "sendMessage" ? { message_id: messageId(), date: DATE } : true;
}

// A real Bot whose every Bot API call is recorded and answered locally, so tests never reach Telegram.
export function interceptedBot(): InterceptedBot {
  const bot = new Bot(TEST_BOT_TOKEN, { botInfo: BOT_INFO });
  const calls: RecordedCall[] = [];
  let nextMessageId = FIRST_SENT_MESSAGE_ID;
  const record: Transformer = async (_prev, method, payload) => {
    calls.push({ method, payload });
    const result = cannedResult(method, () => nextMessageId++);
    // The generic signature ties the result type to the method, which a recorder cannot express.
    return { ok: true, result } as Awaited<ReturnType<typeof _prev>>;
  };
  bot.api.config.use(record);
  return { bot, calls };
}

export function tgUser(id: number, firstName: string, username?: string): User {
  return {
    id,
    is_bot: false,
    first_name: firstName,
    ...(username === undefined ? {} : { username }),
  };
}

let nextUpdateId = 1;

export function textUpdate(from: User, text: string): Update {
  const command = /^\/\S+/.exec(text)?.[0];
  return {
    update_id: nextUpdateId++,
    message: {
      message_id: 900 + nextUpdateId,
      date: DATE,
      chat: { id: from.id, type: "private", first_name: from.first_name },
      from,
      text,
      ...(command === undefined
        ? {}
        : { entities: [{ type: "bot_command", offset: 0, length: command.length }] }),
    },
  };
}

export function callbackUpdate(
  from: User,
  data: string,
  card: { messageId: number; text: string },
): Update {
  return {
    update_id: nextUpdateId++,
    callback_query: {
      id: "cb_1",
      from,
      chat_instance: "ci_1",
      data,
      message: {
        message_id: card.messageId,
        date: DATE,
        chat: { id: from.id, type: "private", first_name: from.first_name },
        text: card.text,
      },
    },
  };
}
