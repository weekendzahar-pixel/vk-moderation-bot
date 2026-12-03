import { DEFAULT_INFO_TEXT } from "@/lib/infoText";
import {
  bigint,
  boolean,
  index,
  integer,
  jsonb,
  pgTable,
  serial,
  text,
  timestamp,
  uniqueIndex,
} from "drizzle-orm/pg-core";

/** Глобальные настройки бота (всегда одна строка с id = 1). */
export const botConfig = pgTable("bot_config", {
  id: integer("id").primaryKey().default(1),
  communityToken: text("community_token").notNull().default(""),
  confirmCode: text("confirm_code").notNull().default("modbot"),
  apiSecret: text("api_secret").notNull().default(""),
  apiVersion: text("api_version").notNull().default("5.199"),
  commandPrefix: text("command_prefix").notNull().default("!"),
  warnLimit: integer("warn_limit").notNull().default(3),
  warnAction: text("warn_action").notNull().default("mute"), // mute | kick | ban
  warnMuteSeconds: integer("warn_mute_seconds").notNull().default(600),
  defaultMuteSeconds: integer("default_mute_seconds").notNull().default(600),
  autoModEnabled: boolean("auto_mod_enabled").notNull().default(true),
  forbiddenWords: text("forbidden_words").notNull().default(""),
  deleteMutedMessages: boolean("delete_muted_messages").notNull().default(true),
  notifyOnAction: boolean("notify_on_action").notNull().default(true),
  // Если включить — участники без ранга смогут пользоваться модераторскими командами.
  // По умолчанию выключено: права определяются уровнями допуска (0–6).
  allowAllUsers: boolean("allow_all_users").notNull().default(false),
  trustedUsers: text("trusted_users").notNull().default(""),
  // Постоянный Long Poll: крутится в фоне, пока включён.
  pollEnabled: boolean("poll_enabled").notNull().default(true),
  // Реакция на команды: выключена по умолчанию — бот молчит,
  // пока её не включат в панели модерации.
  commandsEnabled: boolean("commands_enabled").notNull().default(false),
  // Текст команд /информация и /инфо (меняется командой /редактирование).
  infoText: text("info_text").notNull().default(DEFAULT_INFO_TEXT),
  // Владелец бота: его нельзя наказать и нельзя исключить из беседы.
  ownerId: bigint("owner_id", { mode: "number" }).notNull().default(0),
  ownerName: text("owner_name").notNull().default(""),
  // Настоящий владелец сообщества ВК (роль creator) — 6-й уровень прав.
  groupOwnerId: bigint("group_owner_id", { mode: "number" }).notNull().default(0),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
});

/** Беседы ВК, в которые добавили бота. */
export const chats = pgTable(
  "vk_chats",
  {
    id: serial("id").primaryKey(),
    chatId: integer("chat_id").notNull(),
    title: text("title").notNull().default("Беседа"),
    isActive: boolean("is_active").notNull().default(true),
    isDemo: boolean("is_demo").notNull().default(false),
    // Владелец беседы: его нельзя исключить из этой беседы.
    ownerUserId: bigint("owner_user_id", { mode: "number" }),
    // Категория беседы: "игроки", "партнёры" … — для отчёта /чекбан.
    category: text("category").notNull().default(""),
    // Связка бесед: группа бесед с общими командами (/связка).
    bundleId: integer("bundle_id"),
    // Момент подключения беседы: бот работает только после /синхронизация.
    activatedAt: timestamp("activated_at", { withTimezone: true }),
    lastActivityAt: timestamp("last_activity_at", { withTimezone: true }).notNull().defaultNow(),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [uniqueIndex("vk_chats_chat_id_uq").on(table.chatId)],
);

/** Участники бесед и их модерационное состояние. */
export const members = pgTable(
  "vk_members",
  {
    id: serial("id").primaryKey(),
    chatId: integer("chat_id").notNull(),
    vkUserId: bigint("vk_user_id", { mode: "number" }).notNull(),
    displayName: text("display_name").notNull().default("Участник"),
    screenName: text("screen_name").notNull().default(""),
    role: text("role").notNull().default("member"), // member | moderator | admin
    // Личный ник, выданный командой !ник.
    nick: text("nick").notNull().default(""),
    warns: integer("warns").notNull().default(0),
    muteUntil: timestamp("mute_until", { withTimezone: true }),
    muteReason: text("mute_reason").notNull().default(""),
    isBanned: boolean("is_banned").notNull().default(false),
    banUntil: timestamp("ban_until", { withTimezone: true }),
    banReason: text("ban_reason").notNull().default(""),
    isMember: boolean("is_member").notNull().default(true),
    messageCount: integer("message_count").notNull().default(0),
    lastMessageAt: timestamp("last_message_at", { withTimezone: true }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    uniqueIndex("vk_members_chat_user_uq").on(table.chatId, table.vkUserId),
    index("vk_members_chat_idx").on(table.chatId),
  ],
);

/** Журнал всех действий модерации. */
export const modActions = pgTable(
  "mod_actions",
  {
    id: serial("id").primaryKey(),
    chatId: integer("chat_id").notNull(),
    action: text("action").notNull(), // kick | mute | unmute | warn | unwarn | ban | unban | delete | automod | info
    targetUserId: bigint("target_user_id", { mode: "number" }),
    targetName: text("target_name").notNull().default(""),
    actorUserId: bigint("actor_user_id", { mode: "number" }),
    actorName: text("actor_name").notNull().default(""),
    reason: text("reason").notNull().default(""),
    durationSeconds: integer("duration_seconds"),
    expiresAt: timestamp("expires_at", { withTimezone: true }),
    source: text("source").notNull().default("callback"), // callback | longpoll | simulator | dashboard | cron
    result: text("result").notNull().default("applied"), // applied | local | error
    errorText: text("error_text").notNull().default(""),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    index("mod_actions_chat_idx").on(table.chatId),
    index("mod_actions_created_idx").on(table.createdAt),
  ],
);

/** Сырые события Callback / Long Poll для отладки. */
export const vkEvents = pgTable(
  "vk_events",
  {
    id: serial("id").primaryKey(),
    type: text("type").notNull(),
    chatId: integer("chat_id"),
    fromUserId: bigint("from_user_id", { mode: "number" }),
    payload: jsonb("payload").$type<Record<string, unknown>>(),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [index("vk_events_created_idx").on(table.createdAt)],
);

/** Состояние Long Poll, чтобы не терять события между запусками. */
export const pollState = pgTable("poll_state", {
  id: integer("id").primaryKey().default(1),
  server: text("server").notNull().default(""),
  key: text("key").notNull().default(""),
  ts: text("ts").notNull().default(""),
  groupId: integer("group_id"),
  lastRunAt: timestamp("last_run_at", { withTimezone: true }),
  processedCount: integer("processed_count").notNull().default(0),
});

/**
 * Уровни и опыт участников в беседе.
 * XP начисляется только за обычные сообщения (не за команды):
 * +1 за сообщение, +5 за первое сообщение за день, +10 за каждые 10 сообщений.
 * Уровень N требует 50 × N² XP.
 */
export const chatXp = pgTable(
  "chat_xp",
  {
    id: serial("id").primaryKey(),
    chatId: integer("chat_id").notNull(),
    vkUserId: bigint("vk_user_id", { mode: "number" }).notNull(),
    xp: integer("xp").notNull().default(0),
    level: integer("level").notNull().default(0),
    messages: integer("messages").notNull().default(0),
    // Дата последнего начисления «за первый вход за день» (по Москве, YYYY-MM-DD).
    lastActiveDay: text("last_active_day").notNull().default(""),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    uniqueIndex("chat_xp_chat_user_uq").on(table.chatId, table.vkUserId),
    index("chat_xp_chat_xp_idx").on(table.chatId, table.xp),
  ],
);

export type ChatXpRow = typeof chatXp.$inferSelect;

/**
 * Связка бесед: группа бесед, по которым работают общие команды
 * (рассылка в связку, общий список). Пока связка одна.
 */
export const bundles = pgTable("bundles", {
  id: serial("id").primaryKey(),
  name: text("name").notNull().default("Связка"),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
});

/**
 * Глобальная чистка (/гбанпл): человек исключается из всех бесед, где есть бот.
 * Строка — это само состояние «чистки»; по беседам результат хранится отдельно.
 */
export const globalPurges = pgTable("global_purges", {
  id: serial("id").primaryKey(),
  vkUserId: bigint("vk_user_id", { mode: "number" }).notNull().unique(),
  displayName: text("display_name").notNull().default(""),
  reason: text("reason").notNull().default(""),
  issuedBy: bigint("issued_by", { mode: "number" }),
  issuedByName: text("issued_by_name").notNull().default(""),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
});

/**
 * Результат чистки по каждой беседе.
 * status: kicked | not_in_chat | no_rights | protected | simulated.
 * Для no_rights / protected / simulated бот полностью игнорирует сообщения человека.
 */
export const globalPurgeResults = pgTable(
  "global_purge_results",
  {
    id: serial("id").primaryKey(),
    vkUserId: bigint("vk_user_id", { mode: "number" }).notNull(),
    chatId: integer("chat_id").notNull(),
    status: text("status").notNull(),
    errorText: text("error_text").notNull().default(""),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [uniqueIndex("global_purge_results_uq").on(table.vkUserId, table.chatId)],
);

/** Глобальный бан: действует во всех беседах сразу. */
export const globalBans = pgTable("global_bans", {
  id: serial("id").primaryKey(),
  vkUserId: bigint("vk_user_id", { mode: "number" }).notNull().unique(),
  displayName: text("display_name").notNull().default(""),
  reason: text("reason").notNull().default(""),
  bannedBy: bigint("banned_by", { mode: "number" }),
  bannedByName: text("banned_by_name").notNull().default(""),
  expiresAt: timestamp("expires_at", { withTimezone: true }),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
});

/**
 * Глобальные роли организации. Выдаёт только Генеральный Директор
 * (владелец бота). Генеральный Директор — всегда только один.
 */
export const globalRoles = pgTable("global_roles", {
  id: serial("id").primaryKey(),
  vkUserId: bigint("vk_user_id", { mode: "number" }).notNull().unique(),
  // general_director | main_deputy | deputy
  role: text("role").notNull(),
  grantedBy: bigint("granted_by", { mode: "number" }),
  grantedByName: text("granted_by_name").notNull().default(""),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
});

/**
 * Новости, разосланные ботом (/новости, /аноним, /связка новости).
 * number — сквозной номер для /списокновостей и /чисткановости; нумерация
 * ведётся отдельно для боевых новостей и для демо-новостей симулятора.
 */
export const newsPosts = pgTable(
  "news_posts",
  {
    id: serial("id").primaryKey(),
    isDemo: boolean("is_demo").notNull().default(false),
    number: integer("number").notNull(),
    text: text("text").notNull(),
    anonymous: boolean("anonymous").notNull().default(false),
    scope: text("scope").notNull().default("all"), // all | bundle
    authorId: bigint("author_id", { mode: "number" }),
    authorName: text("author_name").notNull().default(""),
    sourceChatId: integer("source_chat_id"),
    cleanedAt: timestamp("cleaned_at", { withTimezone: true }),
    cleanedByName: text("cleaned_by_name").notNull().default(""),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [uniqueIndex("news_posts_mode_number_uq").on(table.isDemo, table.number)],
);

/**
 * Где именно лежит каждая новость: id сообщения бота в каждой беседе.
 * Без него нельзя удалить новость из чатов (/чисткановости).
 * status: sent | failed | simulated | deleted | delete_failed.
 */
export const newsDeliveries = pgTable(
  "news_deliveries",
  {
    id: serial("id").primaryKey(),
    newsId: integer("news_id").notNull(),
    chatId: integer("chat_id").notNull(),
    conversationMessageId: integer("conversation_message_id"),
    status: text("status").notNull(),
    errorText: text("error_text").notNull().default(""),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [index("news_deliveries_news_idx").on(table.newsId)],
);

/**
 * Журнал полученных сообщений (только id и автор, без текста): VK не отдаёт боту
 * историю беседы, поэтому /массчистка работает по тому, что бот видел сам.
 * Записи хранятся 3 суток.
 */
export const chatMessages = pgTable(
  "chat_messages",
  {
    id: serial("id").primaryKey(),
    chatId: integer("chat_id").notNull(),
    conversationMessageId: integer("conversation_message_id").notNull(),
    fromUserId: bigint("from_user_id", { mode: "number" }).notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    uniqueIndex("chat_messages_chat_cmid_uq").on(table.chatId, table.conversationMessageId),
    index("chat_messages_chat_from_idx").on(table.chatId, table.fromUserId),
  ],
);

/**
 * Беседа, заблокированная командой /удаление: бот из неё вышел, а при
 * повторном добавлении сразу выходит снова — пока запрос /восстановить
 * не одобрит Генеральный Директор.
 */
export const blockedChats = pgTable("blocked_chats", {
  chatId: integer("chat_id").primaryKey(),
  title: text("title").notNull().default(""),
  reason: text("reason").notNull().default(""),
  blockedBy: bigint("blocked_by", { mode: "number" }),
  blockedByName: text("blocked_by_name").notNull().default(""),
  blockedAt: timestamp("blocked_at", { withTimezone: true }).notNull().defaultNow(),
});

/** Запрос /восстановить: pending → approved | rejected решением Генерального Директора. */
export const restoreRequests = pgTable("restore_requests", {
  id: serial("id").primaryKey(),
  sourceChatId: integer("source_chat_id"),
  requesterId: bigint("requester_id", { mode: "number" }),
  requesterName: text("requester_name").notNull().default(""),
  chatIds: text("chat_ids").notNull().default(""),
  status: text("status").notNull().default("pending"),
  decidedBy: bigint("decided_by", { mode: "number" }),
  decidedAt: timestamp("decided_at", { withTimezone: true }),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
});

export type BotConfigRow = typeof botConfig.$inferSelect;
export type ChatRow = typeof chats.$inferSelect;
export type MemberRow = typeof members.$inferSelect;
export type ModActionRow = typeof modActions.$inferSelect;
export type PollStateRow = typeof pollState.$inferSelect;
