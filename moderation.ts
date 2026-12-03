import { and, eq, inArray, isNull, sql } from "drizzle-orm";
import { db } from "@/db";
import { chatMessages, chats, members, modActions, pollState, type ChatRow, type MemberRow } from "@/db/schema";
import { commandSpec, resolveCommand, type CommandName } from "@/lib/commands";
import { buildMenuKeyboard, renderGlobalHelp, renderMenu } from "@/lib/helpMenu";
import { DEFAULT_INFO_TEXT } from "@/lib/infoText";
import {
  blockChat,
  buildRestoreKeyboard,
  createRestoreRequest,
  getPendingRestoreRequest,
  isChatBlocked,
  listBlockedChats,
  unblockChats,
  renderRestoreRequest,
} from "@/lib/restore";
import { buildGamesKeyboard, renderGamesMenu } from "@/lib/games";
import type { FormatItem, FormattedText } from "@/lib/format";
import {
  MASS_CLEAN_DEFAULT,
  MASS_CLEAN_MAX,
  deleteTracked,
  getRecentMessages,
  isProtectedAuthor,
  recordChatMessage,
} from "@/lib/cleanup";
import {
  addDelivery,
  buildNewsPayload,
  cleanNews,
  createNews,
  getNewsByNumber,
  listNewsWithStats,
  renderNewsList,
} from "@/lib/news";
import {
  awardMessageXp,
  cleanUsername,
  getUserXp,
  renderLevelUp,
  renderStatsCard,
} from "@/lib/levels";
import {
  addChatToBundle,
  countBundleChats,
  createBundle,
  deleteBundle,
  getBundle,
  isInBundle,
  listBundleChats,
  removeChatFromBundle,
  renderChatInfo,
} from "@/lib/bundles";
import { syncChatFromVk } from "@/lib/sync";
import {
  PURGE_RETRY_MS,
  classifyKickError,
  getPurge,
  getPurgeResult,
  isIgnoredStatus,
  purgeFromAllChats,
  removePurge,
  setPurge,
  setPurgeResult,
  type PurgeChatResult,
  type PurgeStatus,
} from "@/lib/purge";
import {
  getActiveGlobalBan,
  getBanReport,
  removeGlobalBan,
  renderBanReport,
  setGlobalBan,
} from "@/lib/bans";
import {
  RANKS,
  applyGroupOwnerRole,
  effectiveLevel,
  getGroupOwnerId,
  levelOf,
  rankLevel,
  rankOfLevel,
  rankTitle,
  requiredLevelFor,
  requiredLevelToGrant,
} from "@/lib/ranks";
import {
  GLOBAL_ROLES,
  getGlobalRole,
  globalRoleMeta,
  listGlobalRoles,
  removeGlobalRole,
  setGlobalRole,
  type GlobalRoleKey,
} from "@/lib/globalRoles";
import {
  formatDuration,
  getConfig,
  parseIdList,
  updateConfig,
  parseWordList,
  pluralWord,
  type ModerationConfig,
} from "@/lib/config";
import {
  addChatUser,
  chatIdFromPeer,
  createVkClient,
  deleteMessage,
  fetchChatSettings,
  fetchConversationMembers,
  fetchConversations,
  fetchGroupInfo,
  fetchUser,
  kickMember,
  mention,
  parseUserRef,
  peerFromChatId,
  sendText,
  sendTextWithId,
  setChatMemberRole,
  vkUserName,
  type ReplyMessageInfo,
  type VkClient,
  type VkKeyboard,
} from "@/lib/vk";

export type Source = "callback" | "longpoll" | "simulator" | "dashboard" | "cron";

export type ActionRecord = {
  action: string;
  targetUserId: number | null;
  targetName: string;
  reason: string;
  durationSeconds: number | null;
  result: string;
  errorText: string;
  expiresAt: Date | null;
};

export type EngineResult = {
  replies: string[];
  actions: ActionRecord[];
  simulated: boolean;
  /** Сообщения с inline-клавиатурой: index — номер ответа в replies. */
  menus: { index: number; keyboard: VkKeyboard }[];
  /** Жирный шрифт в ответах: index — номер ответа в replies. */
  formats: { index: number; items: FormatItem[] }[];
};

export type IncomingMessage = {
  peerId: number;
  fromId: number;
  text: string;
  conversationMessageId?: number | null;
  actionType?: string | null;
  actionMemberId?: number | null;
  /** Автор сообщения, на которое ответили (цель команды «ответом на сообщение»). */
  replyToUserId?: number | null;
  /** Текст сообщения, на которое ответили (его можно разослать через /новости). */
  replyToText?: string | null;
  /** Сообщение, на которое ответили: его id нужен для /чистка. */
  replyMessage?: ReplyMessageInfo | null;
  source: Source;
  senderName?: string;
  dryRun?: boolean;
};

function emptyResult(simulated: boolean): EngineResult {
  return { replies: [], actions: [], simulated, menus: [], formats: [] };
}

/* ------------------------------------------------------------------ helpers */

/**
 * Беседа в базе бота.
 *
 * `activate: true` — подключить беседу (бот начнёт в ней работать). Новые беседы
 * подключаются только командой /синхронизация: без этого бот в них молчит.
 */
export async function ensureChat(
  chatId: number,
  title?: string,
  options?: { activate?: boolean },
): Promise<ChatRow> {
  const activate = options?.activate === true;
  const existing = await db.select().from(chats).where(eq(chats.chatId, chatId)).limit(1);
  if (existing[0]) {
    if (activate && !existing[0].activatedAt) {
      const activated = await db
        .update(chats)
        .set({ activatedAt: new Date() })
        .where(eq(chats.chatId, chatId))
        .returning();
      if (activated[0]) return finalizeChat(activated[0], title);
    }
    return finalizeChat(existing[0], title);
  }
  const inserted = await db
    .insert(chats)
    .values({
      chatId,
      title: title ?? `Беседа #${chatId}`,
      ...(activate ? { activatedAt: new Date() } : {}),
    })
    .onConflictDoUpdate({
      target: chats.chatId,
      set: { lastActivityAt: new Date(), ...(activate ? { activatedAt: new Date() } : {}) },
    })
    .returning();
  return inserted[0] ? finalizeChat(inserted[0], title) : ensureExisting(chatId);
}

/** Обновляет название беседы, если оно изменилось, и запоминает активность. */
async function finalizeChat(row: ChatRow, title?: string): Promise<ChatRow> {
  if (title && row.title !== title) {
    const updated = await db
      .update(chats)
      .set({ title, lastActivityAt: new Date() })
      .where(eq(chats.chatId, row.chatId))
      .returning();
    return updated[0] ?? row;
  }
  await db.update(chats).set({ lastActivityAt: new Date() }).where(eq(chats.chatId, row.chatId));
  return row;
}

/** Подключает беседу: после этого бот в ней работает. true — если подключалась впервые. */
async function activateChat(chatId: number): Promise<boolean> {
  const updated = await db
    .update(chats)
    .set({ activatedAt: new Date() })
    .where(and(eq(chats.chatId, chatId), isNull(chats.activatedAt)))
    .returning({ id: chats.id });
  return updated.length > 0;
}

async function ensureExisting(chatId: number): Promise<ChatRow> {
  const rows = await db.select().from(chats).where(eq(chats.chatId, chatId)).limit(1);
  return rows[0] as ChatRow;
}

export async function getMember(chatId: number, userId: number): Promise<MemberRow | null> {
  const rows = await db
    .select()
    .from(members)
    .where(and(eq(members.chatId, chatId), eq(members.vkUserId, userId)))
    .limit(1);
  return rows[0] ?? null;
}

export async function upsertMember(
  chatId: number,
  userId: number,
  displayName?: string,
  role?: "member" | "moderator" | "admin",
): Promise<MemberRow> {
  const values = {
    chatId,
    vkUserId: userId,
    displayName: displayName && displayName.trim().length > 0 ? displayName.trim() : `id${userId}`,
    ...(role ? { role } : {}),
    isMember: true,
    lastMessageAt: new Date(),
  };

  const inserted = await db
    .insert(members)
    .values(values)
    .onConflictDoUpdate({
      target: [members.chatId, members.vkUserId],
      set: {
        displayName: sql`case when excluded.display_name = 'id' || excluded.vk_user_id
            then ${members.displayName} else excluded.display_name end`,
        isMember: true,
        ...(role ? { role } : {}),
      },
    })
    .returning();
  return inserted[0] ?? getMemberStrict(chatId, userId);
}

async function getMemberStrict(chatId: number, userId: number): Promise<MemberRow> {
  const rows = await db
    .select()
    .from(members)
    .where(and(eq(members.chatId, chatId), eq(members.vkUserId, userId)))
    .limit(1);
  return rows[0] as MemberRow;
}

async function patchMember(
  chatId: number,
  userId: number,
  patch: Partial<MemberRow>,
): Promise<MemberRow | null> {
  const updated = await db
    .update(members)
    .set(patch)
    .where(and(eq(members.chatId, chatId), eq(members.vkUserId, userId)))
    .returning();
  return updated[0] ?? null;
}

async function logAction(
  chatId: number,
  record: ActionRecord,
  actorUserId: number | null,
  actorName: string,
  source: Source,
): Promise<void> {
  await db.insert(modActions).values({
    chatId,
    action: record.action,
    targetUserId: record.targetUserId,
    targetName: record.targetName,
    actorUserId,
    actorName,
    reason: record.reason,
    durationSeconds: record.durationSeconds,
    expiresAt: record.expiresAt,
    source,
    result: record.result,
    errorText: record.errorText,
  });
}

/** Отправка ответа бота: в живом режиме — в VK, в демо — в результат. */
async function reply(client: VkClient, cfg: ModerationConfig, peerId: number, text: string, out: EngineResult): Promise<void> {
  if (client.dryRun || !cfg.notifyOnAction) {
    out.replies.push(text);
    if (!cfg.notifyOnAction) return;
    return;
  }
  const result = await sendText(client, peerId, text);
  if (!result.ok) {
    out.replies.push(text);
  }
}

/**
 * Ответ с форматированием (жирный шрифт) и, при необходимости, inline-клавиатурой.
 * В VK уходит как есть, в симуляторе — вместе с разметкой и кнопками.
 */
async function replyRich(
  client: VkClient,
  cfg: ModerationConfig,
  peerId: number,
  rich: FormattedText,
  out: EngineResult,
  keyboard?: VkKeyboard,
): Promise<void> {
  const keep = () => {
    out.replies.push(rich.text);
    const index = out.replies.length - 1;
    if (rich.items.length > 0) out.formats.push({ index, items: rich.items });
    if (keyboard) out.menus.push({ index, keyboard });
  };
  if (client.dryRun || !cfg.notifyOnAction) {
    keep();
    return;
  }
  const result = await sendText(client, peerId, rich.text, keyboard, rich.items);
  if (!result.ok) {
    // ВК не принял клавиатуру или разметку — не молчим, отправляем хотя бы текст.
    console.error("rich message send failed", result.error);
    await sendText(client, peerId, rich.text);
    keep();
  }
}

/* --------------------------------------------------------- moderation logic */

export type Actor = { userId: number; name: string };

type ModerationTarget = { userId: number; name: string; member: MemberRow };

async function resolveTarget(
  client: VkClient,
  chatId: number,
  rawRef: string,
  fallbackName: string,
): Promise<{ target: ModerationTarget | null; error?: string; remainingText: string }> {
  const { numeric, screenName, rest } = parseUserRef(rawRef);
  let userId = numeric;

  if (userId === null && screenName) {
    const user = await fetchUser(client, screenName);
    if (user) {
      userId = user.id;
      fallbackName = vkUserName(user);
    }
  }

  if (userId === null || !Number.isFinite(userId) || userId <= 0) {
    return { target: null, error: "не удалось определить участника", remainingText: rest };
  }

  const existing = await getMember(chatId, userId);
  const name = existing?.displayName && existing.displayName !== `id${userId}` ? existing.displayName : fallbackName || `id${userId}`;
  const member = existing ?? (await upsertMember(chatId, userId, name || `id${userId}`));

  return { target: { userId, name, member }, remainingText: rest };
}

/**
 * Явно ли указан пользователь первым аргументом команды.
 * В режиме «ответом на сообщение» голое число — это срок («/мут 30»), а не id,
 * поэтому id принимается только с префиксом (id123), упоминанием, @ или ссылкой.
 */
function isExplicitRef(token: string): boolean {
  const value = token.trim();
  if (!value) return false;
  if (/^\[id-?\d+\|/.test(value)) return true;
  if (value.startsWith("@")) return true;
  if (/vk\.(com|ru)\//i.test(value)) return true;
  if (/^id\d+$/i.test(value)) return true;
  return false;
}

/** Цель по числовому id (автор сообщения, на которое ответили). */
async function buildTargetFromId(
  client: VkClient,
  chatId: number,
  userId: number,
): Promise<ModerationTarget> {
  const existing = await getMember(chatId, userId);
  let name = existing?.displayName ?? `id${userId}`;

  if (/^id\d+$/.test(name) && !client.dryRun) {
    const user = await fetchUser(client, String(userId));
    if (user) name = vkUserName(user);
  }

  const member = existing && existing.displayName === name ? existing : await upsertMember(chatId, userId, name);
  return { userId, name: member.displayName || name, member };
}

/**
 * Определяет цель команды: либо явно указанный пользователь, либо — если команда
 * отправлена ответом на сообщение — автор этого сообщения.
 * Остаток аргументов (срок, причина) возвращается в remainingText.
 */
async function resolveTargetWithReply(
  client: VkClient,
  chatId: number,
  parts: string[],
  replyUserId: number | null,
): Promise<{ target: ModerationTarget | null; error?: string; remainingText: string }> {
  const raw = parts.join(" ").trim();

  if (replyUserId && replyUserId > 0) {
    const first = parts[0] ?? "";
    if (!first || !isExplicitRef(first)) {
      const target = await buildTargetFromId(client, chatId, replyUserId);
      return { target, remainingText: raw };
    }
  }

  return resolveTarget(client, chatId, raw, "");
}

async function resolveActor(client: VkClient, chatId: number, fromId: number, name?: string): Promise<Actor> {
  const existing = await getMember(chatId, fromId);
  if (existing) {
    return { userId: fromId, name: existing.displayName };
  }
  if (name && name.trim().length > 0) {
    await upsertMember(chatId, fromId, name);
    return { userId: fromId, name: name.trim() };
  }
  if (!client.dryRun) {
    const user = await fetchUser(client, String(fromId));
    if (user) {
      await upsertMember(chatId, fromId, vkUserName(user));
      return { userId: fromId, name: vkUserName(user) };
    }
  }
  await upsertMember(chatId, fromId, `id${fromId}`);
  return { userId: fromId, name: `id${fromId}` };
}

/** Владелец бота: его нельзя наказать и нельзя исключить из беседы. */
export function isBotOwner(cfg: ModerationConfig, userId: number): boolean {
  return cfg.ownerId > 0 && userId === cfg.ownerId;
}

/** Команды, которые меняют состояние участника (в отличие от информационных). */
/**
 * Команды, которые именно НАКАЗЫВАЮТ участника (кик, бан, варн, мьют, бан во всех беседах).
 * Людям с глобальной ролью такие наказания может выдавать только Генеральный Директор.
 */
const PUNISH_COMMANDS = new Set<CommandName>(["kick", "ban", "warn", "mute", "banall", "gpurge"]);

const TARGET_COMMANDS = new Set<CommandName>([
  "kick",
  "mute",
  "unmute",
  "warn",
  "unwarn",
  "ban",
  "unban",
  "banall",
  "gpurge",
  "unbanall",
  "moderator",
  "unmoderator",
  "grantmod",
  "grantsmod",
  "grantsadmin",
  "granthead",
]);

/**
 * Владелец беседы: его нельзя исключить из его же беседы.
 * Сначала смотрим в кэш (vk_chats.owner_user_id), при необходимости
 * запрашиваем chat_settings у VK.
 */
export async function getChatOwnerId(
  client: VkClient,
  cfg: ModerationConfig,
  chatId: number,
): Promise<number | null> {
  if (chatId <= 0) return null;
  const rows = await db
    .select({ owner: chats.ownerUserId })
    .from(chats)
    .where(eq(chats.chatId, chatId))
    .limit(1);
  const cached = rows[0]?.owner;
  if (cached && cached > 0) return cached;

  const settings = await fetchChatSettings(client, peerFromChatId(chatId));
  if (settings.ownerId) {
    await db.update(chats).set({ ownerUserId: settings.ownerId }).where(eq(chats.chatId, chatId));
    return settings.ownerId;
  }
  return null;
}

/**
 * Глобальная чистка (/гбанпл): пытается исключить человека из беседы и запоминает результат.
 * Если прав не хватает — статус no_rights, и дальше бот игнорирует его сообщения.
 */
async function attemptPurgeKick(
  client: VkClient,
  cfg: ModerationConfig,
  chatId: number,
  userId: number,
  source: Source,
): Promise<PurgeStatus> {
  const previous = await getPurgeResult(userId, chatId);
  let status: PurgeStatus;
  let errorText = "";

  const chatOwner = await getChatOwnerId(client, cfg, chatId);
  if (chatOwner === userId) {
    status = "protected";
  } else if (client.dryRun) {
    status = "simulated";
  } else {
    const result = await kickMember(client, chatId, userId);
    if (result.ok) {
      status = "kicked";
    } else {
      status = classifyKickError(result.error);
      errorText = result.error;
    }
  }

  await setPurgeResult(userId, chatId, status, errorText);

  if (status === "kicked") {
    await db
      .update(members)
      .set({ isMember: false })
      .where(and(eq(members.chatId, chatId), eq(members.vkUserId, userId)));
  }

  // В журнал — только значимые события, чтобы не засорять его на каждом сообщении.
  if (status === "kicked" || previous?.status !== status) {
    const member = await getMember(chatId, userId);
    await logAction(
      chatId,
      {
        action: "kick",
        targetUserId: userId,
        targetName: member?.displayName ?? `id${userId}`,
        reason:
          status === "kicked"
            ? "глобальная чистка (/гбанпл)"
            : `глобальная чистка (/гбанпл): исключить не удалось — ${status}`,
        durationSeconds: null,
        result: status === "kicked" ? "applied" : status === "no_rights" || status === "not_in_chat" ? "error" : "local",
        errorText,
        expiresAt: null,
      },
      0,
      "Бот",
      source,
    );
  }

  return status;
}

/**
 * Сообщение от человека, попавшего под /гбанпл.
 * Возвращает true, если сообщение нужно полностью игнорировать:
 * бот ничего не отвечает, не считает XP, не выполняет команды и не модерирует.
 */
async function handlePurgedSender(
  client: VkClient,
  cfg: ModerationConfig,
  chatId: number,
  userId: number,
  source: Source,
): Promise<boolean> {
  if (isBotOwner(cfg, userId)) return false;
  const purge = await getPurge(userId);
  if (!purge) return false;

  const current = await getPurgeResult(userId, chatId);
  if (current && isIgnoredStatus(current.status)) {
    // Если раньше не хватало прав — изредка пробуем снова: права могли выдать.
    const stale = Date.now() - current.updatedAt.getTime() > PURGE_RETRY_MS;
    const canRetry = stale && current.status === "no_rights" && !client.dryRun;
    if (!canRetry) return true;
  }

  // Человек пишет в беседе — значит, он всё ещё в ней: пробуем исключить (молча).
  await attemptPurgeKick(client, cfg, chatId, userId, source);
  return true;
}

/** Общая проверка: разрешено ли выдать наказание этому участнику в этой беседе. */
async function targetIsProtected(
  client: VkClient,
  cfg: ModerationConfig,
  chatId: number,
  userId: number,
): Promise<"bot-owner" | "chat-owner" | null> {
  if (isBotOwner(cfg, userId)) return "bot-owner";
  const chatOwner = await getChatOwnerId(client, cfg, chatId);
  if (chatOwner && chatOwner === userId) return "chat-owner";
  return null;
}

function canModerate(cfg: ModerationConfig, userId: number, level: number): boolean {
  if (isBotOwner(cfg, userId)) return true;
  if (level >= 1) return true;
  if (cfg.allowAllUsers) return true;
  return parseIdList(cfg.trustedUsers).includes(userId);
}

export async function applyMute(
  client: VkClient,
  cfg: ModerationConfig,
  chat: ChatRow,
  target: ModerationTarget,
  seconds: number,
  reason: string,
  actor: Actor,
  source: Source,
  out: EngineResult,
): Promise<void> {
  const until = seconds > 0 ? new Date(Date.now() + seconds * 1000) : null;
  await patchMember(chat.chatId, target.userId, {
    muteUntil: until,
    muteReason: reason,
  });

  const record: ActionRecord = {
    action: "mute",
    targetUserId: target.userId,
    targetName: target.name,
    reason,
    durationSeconds: seconds,
    result: "applied",
    errorText: "",
    expiresAt: until,
  };
  await logAction(chat.chatId, record, actor.userId, actor.name, source);
  out.actions.push(record);

  const duration = seconds > 0 ? formatDuration(seconds) : "навсегда";
  await reply(
    client,
    cfg,
    peerFromChatId(chat.chatId),
    `🔇 ${mention(target.userId, target.name)} получает мьют на ${duration}. Причина: ${reason || "не указана"}`,
    out,
  );
}

export async function applyUnmute(
  client: VkClient,
  cfg: ModerationConfig,
  chat: ChatRow,
  target: ModerationTarget,
  actor: Actor,
  source: Source,
  out: EngineResult,
): Promise<void> {
  const wasMuted = target.member.muteUntil !== null;
  await patchMember(chat.chatId, target.userId, { muteUntil: null, muteReason: "" });

  const record: ActionRecord = {
    action: "unmute",
    targetUserId: target.userId,
    targetName: target.name,
    reason: target.member.muteReason,
    durationSeconds: null,
    result: "applied",
    errorText: "",
    expiresAt: null,
  };
  await logAction(chat.chatId, record, actor.userId, actor.name, source);
  out.actions.push(record);

  await reply(
    client,
    cfg,
    peerFromChatId(chat.chatId),
    wasMuted
      ? `🔊 ${mention(target.userId, target.name)} снова может писать в беседе.`
      : `ℹ️ У ${mention(target.userId, target.name)} и не было мьюта.`,
    out,
  );
}

export async function applyKick(
  client: VkClient,
  cfg: ModerationConfig,
  chat: ChatRow,
  target: ModerationTarget,
  reason: string,
  actor: Actor,
  source: Source,
  out: EngineResult,
): Promise<{ kicked: boolean }> {
  const result = await kickMember(client, chat.chatId, target.userId);
  const kicked = result.ok;
  await patchMember(chat.chatId, target.userId, { isMember: false });

  const record: ActionRecord = {
    action: "kick",
    targetUserId: target.userId,
    targetName: target.name,
    reason,
    durationSeconds: null,
    result: kicked ? "applied" : result.simulated ? "local" : "error",
    errorText: result.ok ? "" : result.simulated ? "демо-режим: без токена VK" : result.error,
    expiresAt: null,
  };
  await logAction(chat.chatId, record, actor.userId, actor.name, source);
  out.actions.push(record);

  await reply(
    client,
    cfg,
    peerFromChatId(chat.chatId),
    kicked
      ? `🚫 ${mention(target.userId, target.name)} исключён из беседы. Причина: ${reason || "не указана"}`
      : `⚠️ Не удалось исключить ${mention(target.userId, target.name)} из беседы: ${record.errorText}`,
    out,
  );

  return { kicked };
}

export async function applyBan(
  client: VkClient,
  cfg: ModerationConfig,
  chat: ChatRow,
  target: ModerationTarget,
  seconds: number,
  reason: string,
  actor: Actor,
  source: Source,
  out: EngineResult,
): Promise<void> {
  const until = seconds > 0 ? new Date(Date.now() + seconds * 1000) : null;
  await patchMember(chat.chatId, target.userId, {
    isBanned: true,
    banUntil: until,
    banReason: reason,
  });

  const record: ActionRecord = {
    action: "ban",
    targetUserId: target.userId,
    targetName: target.name,
    reason,
    durationSeconds: seconds,
    result: "applied",
    errorText: "",
    expiresAt: until,
  };
  await logAction(chat.chatId, record, actor.userId, actor.name, source);
  out.actions.push(record);

  const duration = seconds > 0 ? formatDuration(seconds) : "навсегда";
  await reply(
    client,
    cfg,
    peerFromChatId(chat.chatId),
    `⛔ ${mention(target.userId, target.name)} забанен в беседе на ${duration} и исключён. Причина: ${reason || "не указана"}`,
    out,
  );

  await applyKick(client, cfg, chat, { ...target, member: target.member }, reason, actor, source, out);
}

export async function applyUnban(
  client: VkClient,
  cfg: ModerationConfig,
  chat: ChatRow,
  target: ModerationTarget,
  actor: Actor,
  source: Source,
  out: EngineResult,
): Promise<void> {
  const wasBanned = target.member.isBanned;
  await patchMember(chat.chatId, target.userId, { isBanned: false, banUntil: null, banReason: "" });

  const record: ActionRecord = {
    action: "unban",
    targetUserId: target.userId,
    targetName: target.name,
    reason: target.member.banReason,
    durationSeconds: null,
    result: "applied",
    errorText: "",
    expiresAt: null,
  };
  await logAction(chat.chatId, record, actor.userId, actor.name, source);
  out.actions.push(record);

  await reply(
    client,
    cfg,
    peerFromChatId(chat.chatId),
    wasBanned
      ? `✅ ${mention(target.userId, target.name)} разбанен. Теперь его можно снова пригласить в беседу.`
      : `ℹ️ ${mention(target.userId, target.name)} не находится в чёрном списке.`,
    out,
  );
}

export async function applyWarn(
  client: VkClient,
  cfg: ModerationConfig,
  chat: ChatRow,
  target: ModerationTarget,
  reason: string,
  actor: Actor,
  source: Source,
  out: EngineResult,
  depth = 0,
): Promise<void> {
  const warns = (target.member.warns ?? 0) + 1;
  const updated = await patchMember(chat.chatId, target.userId, { warns });
  const member = updated ?? { ...target.member, warns };

  const record: ActionRecord = {
    action: "warn",
    targetUserId: target.userId,
    targetName: target.name,
    reason,
    durationSeconds: null,
    result: "applied",
    errorText: "",
    expiresAt: null,
  };
  await logAction(chat.chatId, record, actor.userId, actor.name, source);
  out.actions.push(record);

  await reply(
    client,
    cfg,
    peerFromChatId(chat.chatId),
    `⚠️ ${mention(target.userId, target.name)} получает предупреждение (${warns}/${cfg.warnLimit}). Причина: ${reason || "не указана"}`,
    out,
  );

  if (warns >= cfg.warnLimit && depth < 2) {
    const escalation = cfg.warnAction;
    await reply(
      client,
      cfg,
      peerFromChatId(chat.chatId),
      `🤖 Достигнут лимит предупреждений (${cfg.warnLimit}). Автоматическое наказание: ${escalation === "mute" ? "мьют" : escalation === "kick" ? "исключение" : "бан"}.`,
      out,
    );
    const nextTarget: ModerationTarget = { ...target, member };
    if (escalation === "mute") {
      await applyMute(client, cfg, chat, nextTarget, cfg.warnMuteSeconds, "превышен лимит предупреждений", actor, source, out);
    } else if (escalation === "kick") {
      await applyKick(client, cfg, chat, nextTarget, "превышен лимит предупреждений", actor, source, out);
    } else {
      await applyBan(client, cfg, chat, nextTarget, 0, "превышен лимит предупреждений", actor, source, out);
    }
  }
}

export async function applyUnwarn(
  client: VkClient,
  cfg: ModerationConfig,
  chat: ChatRow,
  target: ModerationTarget,
  all: boolean,
  actor: Actor,
  source: Source,
  out: EngineResult,
): Promise<void> {
  const current = target.member.warns;
  const next = all ? 0 : Math.max(0, current - 1);
  const updated = await patchMember(chat.chatId, target.userId, { warns: next });
  const member = updated ?? { ...target.member, warns: next };

  const record: ActionRecord = {
    action: "unwarn",
    targetUserId: target.userId,
    targetName: target.name,
    reason: all ? "сняты все предупреждения" : `снято 1 из ${current}`,
    durationSeconds: null,
    result: "applied",
    errorText: "",
    expiresAt: null,
  };
  await logAction(chat.chatId, record, actor.userId, actor.name, source);
  out.actions.push(record);

  await reply(
    client,
    cfg,
    peerFromChatId(chat.chatId),
    `🧹 У ${mention(target.userId, target.name)} предупреждений: ${member.warns}/${cfg.warnLimit}`,
    out,
  );
}

/* ------------------------------------------------------------ message flow */

function normalize(text: string): string {
  return text.trim().toLowerCase().replace(/ё/g, "е");
}

/**
 * Команды принимаются с настроенным префиксом (по умолчанию «/») и
 * дополнительно со слэшем — /мут, /заместитель, /основнойзаместитель.
 */
function resolveCommandPrefix(text: string, configured: string): string | null {
  const trimmed = text.trimStart();
  if (configured && trimmed.startsWith(configured)) return configured;
  if (trimmed.startsWith("/")) return "/";
  return null;
}

/**
 * Строки роли для карточки /стата.
 * Роль пишется только если она есть; иначе — «Участник».
 * Глобальная роль помечается как «(глобальная)»; если есть ещё и ранг в беседе —
 * он идёт второй строкой.
 */
async function describeRoleLines(member: MemberRow): Promise<string[]> {
  const globalRow = await getGlobalRole(member.vkUserId);
  const chatLevel = rankLevel(member.role);
  const chatTitle = chatLevel > 0 ? rankOfLevel(chatLevel).title : null;

  if (globalRow) {
    const title = globalRoleMeta(globalRow.role)?.title ?? "Глобальная роль";
    const lines = [`${title} (глобальная)`];
    if (chatTitle) lines.push(`   В беседе: ${chatTitle}`);
    return lines;
  }
  return [chatTitle ?? "Участник"];
}

/**
 * Имя и юзернейм для карточки. Если имени/юзернейма ещё нет в базе — один раз
 * спрашиваем у VK (users.get — только чтение) и сохраняем. В демо-беседе
 * вымышленные участники не запрашиваются, чтобы не подтянуть чужие профили.
 */
async function loadProfile(
  cfg: ModerationConfig,
  chat: ChatRow,
  member: MemberRow,
): Promise<{ name: string; username: string | null }> {
  let name = member.displayName;
  let screen = member.screenName;
  const isOwner = cfg.ownerId > 0 && member.vkUserId === cfg.ownerId;
  const placeholderName = /^id\d+$/.test(name);
  const mayLookup = cfg.hasToken && (!chat.isDemo || isOwner);

  if (mayLookup && (placeholderName || !screen)) {
    const lookup = createVkClient({ token: cfg.resolvedToken, apiVersion: cfg.apiVersion });
    const user = await fetchUser(lookup, String(member.vkUserId));
    if (user) {
      if (placeholderName) name = vkUserName(user);
      // VK возвращает «id123», если короткого адреса нет — это тоже кэшируем.
      screen = user.screen_name ?? `id${user.id}`;
      await patchMember(chat.chatId, member.vkUserId, { displayName: name, screenName: screen });
    }
  }

  if (/^id\d+$/.test(name) && isOwner && cfg.ownerName) name = cfg.ownerName;
  return { name, username: cleanUsername(screen) };
}

/**
 * /новости и /аноним: отправляет сообщение от лица бота во все беседы, где он есть.
 * В демо-режиме (без токена) сообщение уходит только в демо-беседы симулятора.
 *
 * Каждая рассылка получает номер и запоминается вместе с id сообщений в беседах —
 * по ним работают /списокновостей и /чисткановости.
 */
async function broadcastNews(params: {
  client: VkClient;
  cfg: ModerationConfig;
  chat: ChatRow;
  text: string;
  actor: Actor;
  source: Source;
  out: EngineResult;
  /** Ограничить рассылку конкретными беседами (например, беседами связки). */
  onlyChatIds?: number[] | null;
  /** Как подписать цель в отчёте: «всем беседам» / «беседам связки». */
  scopeLabel?: string;
  /** Без имени отправителя: подпись «Отправила: Ваша Команда Бота». */
  anonymous?: boolean;
}): Promise<void> {
  const { client, cfg, chat, text, actor, source, out } = params;
  const anonymous = params.anonymous === true;
  const scope = params.scopeLabel ?? "всем беседам";

  // Бота могли добавить в беседу после последней синхронизации.
  if (!client.dryRun) {
    const found = await fetchConversations(client);
    for (const info of found) {
      await db
        .insert(chats)
        .values({ chatId: info.chatId, title: info.title })
        .onConflictDoNothing();
    }
  }

  let all = await db.select().from(chats).where(eq(chats.isActive, true));
  if (params.onlyChatIds) {
    const allowed = new Set(params.onlyChatIds);
    all = all.filter((row) => allowed.has(row.chatId));
  }
  // Демо-беседы в VK не существуют: в боевом режиме они пропускаются.
  const targets = client.dryRun ? all.filter((row) => row.isDemo) : all.filter((row) => !row.isDemo);

  if (targets.length === 0) {
    await reply(
      client,
      cfg,
      peerFromChatId(chat.chatId),
      "📣 Новость никуда не ушла — бесед с ботом не найдено.",
      out,
    );
    return;
  }

  const news = await createNews({
    isDemo: client.dryRun,
    text,
    anonymous,
    scope: params.onlyChatIds ? "bundle" : "all",
    authorId: actor.userId > 0 ? actor.userId : null,
    authorName: actor.name,
    sourceChatId: chat.chatId,
  });

  const payload = buildNewsPayload({ text, anonymous, authorName: actor.name });

  const sent: string[] = [];
  const simulated: string[] = [];
  const failed: { title: string; error: string }[] = [];

  for (const target of targets) {
    if (client.dryRun) {
      simulated.push(target.title);
      await addDelivery(news.id, target.chatId, null, "simulated");
      continue;
    }

    // id сообщения нужен, чтобы позже удалить новость из беседы (/чисткановости).
    const result = await sendTextWithId(client, peerFromChatId(target.chatId), payload);
    if (result.ok) {
      sent.push(target.title);
      await addDelivery(news.id, target.chatId, result.data.conversationMessageId, "sent");
    } else {
      failed.push({ title: target.title, error: result.error });
      await addDelivery(news.id, target.chatId, null, "failed", result.error.slice(0, 200));
    }
    // Небольшая пауза, чтобы не упереться в лимиты сообщений VK.
    await new Promise((resolve) => setTimeout(resolve, 200));
  }

  const total = sent.length + simulated.length;
  const titles = (items: string[]) =>
    items.slice(0, 8).map((title) => `«${title}»`).join(", ") +
    (items.length > 8 ? ` и ещё ${items.length - 8}` : "");

  const lines: string[] = [];
  if (total > 0) {
    lines.push(
      `📣 Новость №${news.number} отправлена в ${total} ${pluralWord(total, "беседу", "беседы", "бесед")}:`,
    );
    if (sent.length > 0) lines.push(`✅ ${titles(sent)}`);
    if (simulated.length > 0) lines.push(`🧪 Демо-режим (в VK не отправлялось): ${titles(simulated)}`);
  } else {
    lines.push(`📣 Новость №${news.number} не доставлена ни в одну беседу.`);
  }
  if (failed.length > 0) {
    lines.push(
      `⚠️ Не отправлено в ${failed.length}: ${failed
        .slice(0, 5)
        .map((item) => `«${item.title}» — ${item.error}`)
        .join("; ")}`,
    );
  }
  if (anonymous) lines.push("🎭 Анонимно: в новости стоит подпись «Отправила: Ваша Команда Бота».");
  lines.push(`🗑 Удалить из всех бесед: ${cfg.commandPrefix}чисткановости ${news.number}`);

  const record: ActionRecord = {
    action: "news",
    targetUserId: null,
    targetName: `${scope} (${total}) · №${news.number}`,
    reason: `${anonymous ? "[аноним] " : ""}${text.length > 70 ? `${text.slice(0, 70)}…` : text}`,
    durationSeconds: null,
    result: failed.length === 0 ? (total > 0 ? "applied" : "local") : sent.length > 0 ? "applied" : "error",
    errorText: failed
      .slice(0, 3)
      .map((item) => `${item.title}: ${item.error}`)
      .join("; ")
      .slice(0, 250),
    expiresAt: null,
  };
  await logAction(chat.chatId, record, actor.userId, actor.name, source);
  out.actions.push(record);

  await reply(client, cfg, peerFromChatId(chat.chatId), lines.join("\n"), out);
}

/** id сообщества — нужно, чтобы бот мог покинуть беседу (member_id со знаком минус). */
async function getBotGroupId(client: VkClient): Promise<number | null> {
  const rows = await db.select().from(pollState).where(eq(pollState.id, 1)).limit(1);
  if (rows[0]?.groupId) return rows[0].groupId;
  const info = await fetchGroupInfo(client);
  return info?.id ?? null;
}

/** Полностью убирает беседу из базы бота: участники, журнал сообщений, сама беседа. */
async function removeChatFromDb(chatId: number): Promise<void> {
  await db.delete(chatMessages).where(eq(chatMessages.chatId, chatId));
  await db.delete(members).where(eq(members.chatId, chatId));
  await db.delete(chats).where(eq(chats.chatId, chatId));
}

/**
 * Отправляет предупреждение в беседу. В демо-режиме кладёт текст в ответ бота.
 * Отправляется напрямую, минуя настройку «отчёты»: это не отчёт, а часть удаления.
 */
async function sendRemovalWarning(
  client: VkClient,
  peerId: number,
  text: string,
  out: EngineResult,
): Promise<{ ok: boolean; error?: string }> {
  if (client.dryRun) {
    out.replies.push(text);
    return { ok: true };
  }
  const result = await sendText(client, peerId, text);
  if (!result.ok) {
    out.replies.push(`⚠️ Не удалось отправить предупреждение: ${result.error}`);
    return { ok: false, error: result.error };
  }
  return { ok: true };
}

/** Беседа по её номеру (для /связка добавить <id>). */
async function findChat(chatId: number): Promise<ChatRow | null> {
  const rows = await db.select().from(chats).where(eq(chats.chatId, chatId)).limit(1);
  return rows[0] ?? null;
}

async function patchChatOwner(chatId: number, ownerId: number): Promise<boolean> {
  const updated = await db
    .update(chats)
    .set({ ownerUserId: ownerId })
    .where(eq(chats.chatId, chatId))
    .returning({ id: chats.id });
  return updated.length > 0;
}

async function patchChatTitle(chatId: number, title: string): Promise<boolean> {
  const updated = await db
    .update(chats)
    .set({ title })
    .where(eq(chats.chatId, chatId))
    .returning({ id: chats.id });
  return updated.length > 0;
}

/** Статус связки: беседы состава и подкоманды. */
async function renderBundleStatus(bundleId: number, bundleName: string, currentChatId: number): Promise<string> {
  const rows = await listBundleChats(bundleId);
  const lines = [`🔗 СВЯЗКА БЕСЕД — «${bundleName}»`, "━━━━━━━━━━━━━━━━━━", `Бесед в связке: ${rows.length}`];

  if (rows.length === 0) {
    lines.push("Пока пусто. Присоедините беседу: " + `${"/связка добавить"}`);
  } else {
    rows.forEach((row, index) => {
      const here = row.chatId === currentChatId ? " ← вы здесь" : "";
      lines.push(`${index + 1}. «${row.title}» (${row.chatId})${here}`);
    });
  }

  lines.push("━━━━━━━━━━━━━━━━━━");
  lines.push("Подкоманды: /связка добавить · убрать · список · новости · удалить");
  return lines.join("\n");
}

/** Состав людей с глобальной ролью (для /гстафф и /глоброль). */
async function renderGlobalStaff(cfg: ModerationConfig): Promise<string> {
  const rows = await listGlobalRoles();
  const icons: Record<string, string> = { general_director: "👑", main_deputy: "🥈", deputy: "🥉" };
  const lines = ["🌍 ГЛОБАЛЬНЫЙ СОСТАВ", "━━━━━━━━━━━━━━━━━━"];

  for (const meta of GLOBAL_ROLES) {
    const holders = rows
      .filter((row) => row.role === meta.key)
      .sort((a, b) => a.createdAt.getTime() - b.createdAt.getTime());
    lines.push(`${icons[meta.key] ?? "•"} ${meta.title} — ${holders.length}`);
    if (holders.length === 0) lines.push("   • не назначен");
    for (const holder of holders) {
      lines.push(`   • ${mention(holder.vkUserId, await nameOf(holder.vkUserId, cfg))}`);
    }
    lines.push("");
  }

  lines.push("━━━━━━━━━━━━━━━━━━", `Всего с глобальной ролью: ${rows.length}`);
  return lines.join("\n");
}

/** Имя участника для отчётов: из базы, у владельца бота — из настроек. */
async function nameOf(userId: number, cfg: ModerationConfig): Promise<string> {
  if (cfg.ownerId === userId && cfg.ownerName) return cfg.ownerName;
  const rows = await db
    .select({ displayName: members.displayName })
    .from(members)
    .where(eq(members.vkUserId, userId))
    .limit(1);
  const stored = rows[0]?.displayName;
  return stored && stored !== `id${userId}` ? stored : `id${userId}`;
}

function findForbiddenWord(cfg: ModerationConfig, text: string): string | null {
  const words = parseWordList(cfg.forbiddenWords);
  if (words.length === 0) return null;
  const haystack = normalize(text);
  for (const word of words) {
    if (word.length > 1 && haystack.includes(normalize(word))) return word;
  }
  return null;
}

/** Главная точка входа: обработка нового сообщения из Callback API / Long Poll. */
export async function processMessage(input: IncomingMessage): Promise<EngineResult> {
  const cfg = await getConfig();
  const client = createVkClient({
    token: cfg.resolvedToken,
    apiVersion: cfg.apiVersion,
    dryRun: input.dryRun ?? !cfg.hasToken,
  });

  const out = emptyResult(client.dryRun);
  const chatId = chatIdFromPeer(input.peerId);
  if (chatId <= 0) return out;

  const chat = await ensureChat(chatId);

  /* --- служебные события беседы (invite / kick / title) --- */
  if (input.actionType) {
    const invited = input.actionMemberId;

    // Никто не может исключить владельца бота: возвращаем его в беседу.
    if (
      input.actionType === "chat_kick_user" &&
      invited &&
      invited > 0 &&
      isBotOwner(cfg, invited) &&
      input.fromId !== invited
    ) {
      const restored = await addChatUser(client, input.peerId, invited);
      const ownerName = (await getMember(chatId, invited))?.displayName ?? `id${invited}`;
      const record: ActionRecord = {
        action: "protect",
        targetUserId: invited,
        targetName: ownerName,
        reason: "попытка исключить владельца бота",
        durationSeconds: null,
        result: restored.ok ? "applied" : restored.simulated ? "local" : "error",
        errorText: restored.ok ? "" : restored.simulated ? "демо-режим: без токена VK" : restored.error,
        expiresAt: null,
      };
      await logAction(chatId, record, input.fromId, "VK", input.source);
      out.actions.push(record);

      if (restored.ok) {
        await patchMember(chatId, invited, { isMember: true, role: "admin" });
        await reply(
          client,
          cfg,
          input.peerId,
          `⛔ Нельзя исключить владельца бота ${mention(invited, ownerName)} — он возвращён в беседу.`,
          out,
        );
      } else {
        await reply(
          client,
          cfg,
          input.peerId,
          `⚠️ Владельца бота пытались исключить, вернуть не удалось: ${record.errorText}`,
          out,
        );
      }
      return out;
    }

    if (input.actionType === "chat_invite_user" || input.actionType === "chat_create_user") {
      const actor = await resolveActor(client, chatId, input.fromId, input.senderName);

      if (invited && invited < 0) {
        // Беседа под блокировкой (/удаление): выходим сразу с предупреждением —
        // вернуть бота можно только после одобрения /восстановить.
        if (await isChatBlocked(chatId)) return out;

        // Сам бот добавлен в беседу: приветствие, данные беседы и напоминание
        // о подключении (без /синхронизация бот в новой беседе молчит).
        // Имя того, кто добавил бота: в событии приглашения его нет — поднимаем у VK.
        const inviter = await resolveActor(client, chatId, input.fromId, input.senderName);
        await upsertMember(chatId, input.fromId, inviter.name, "admin");

        const settings = await fetchChatSettings(client, input.peerId);
        if (settings.title) await patchChatTitle(chatId, settings.title);
        if (settings.ownerId) await patchChatOwner(chatId, settings.ownerId);

        const group = await fetchGroupInfo(client);
        const chatTitle = settings.title ?? chat.title;
        const botName = group?.name ?? "чат-бот";
        const link = group?.screenName ? `https://vk.ru/${group.screenName}` : "https://vk.ru/";

        await reply(
          client,
          cfg,
          input.peerId,
          [
            `Привет, ${mention(input.fromId, inviter.name)}, ты добавил чат-бота "${botName}" в свою беседу "${chatTitle}", приятного времяпровождения.`,
            "💬 Возникли вопросы?",
            "👇 Напиши в личные сообщения к сообществу:",
            link,
          ].join("\n"),
          out,
        );
        return out;
      }

      if (invited && invited > 0) {
        await upsertMember(chatId, input.fromId, input.senderName, "admin");

        // Владелец бота: всегда админ, никогда не в чёрном списке.
        if (isBotOwner(cfg, invited)) {
          let ownerName = `id${invited}`;
          if (!client.dryRun) {
            const ownerUser = await fetchUser(client, String(invited));
            if (ownerUser) ownerName = vkUserName(ownerUser);
          }
          const ownerMember = await upsertMember(chatId, invited, ownerName, "admin");
          if (ownerMember.isBanned || ownerMember.muteUntil) {
            await patchMember(chatId, invited, {
              isBanned: false,
              banUntil: null,
              banReason: "",
              muteUntil: null,
              muteReason: "",
              warns: 0,
              role: "admin",
            });
          }
          if (cfg.commandsEnabled) {
            await reply(
              client,
              cfg,
              input.peerId,
              `👑 ${mention(invited, ownerMember.displayName)} — владелец бота. Приветствие принято.`,
              out,
            );
          }
          return out;
        }

        const member = await getMember(chatId, invited);

        // Владелец сообщества получает 6-й уровень автоматически.
        await applyGroupOwnerRole(chatId, invited);

        // Глобальная чистка: приглашённого снова пробуем исключить (молча, без приветствия).
        const invitedPurge = isBotOwner(cfg, invited) ? null : await getPurge(invited);
        if (invitedPurge) {
          await attemptPurgeKick(client, cfg, chatId, invited, input.source);
          return out;
        }

        // Блокировка во всех беседах: в любую беседу не пускаем.
        const invitedGlobalBan = await getActiveGlobalBan(invited);
        if (invitedGlobalBan) {
          const targetMember = member ?? (await upsertMember(chatId, invited));
          const target: ModerationTarget = { userId: invited, name: targetMember.displayName, member: targetMember };
          await reply(
            client,
            cfg,
            input.peerId,
            `🌐 ${mention(invited, targetMember.displayName)} забанен во всех беседах${
              invitedGlobalBan.reason ? ` (причина: ${invitedGlobalBan.reason})` : ""
            } — выкидываю автоматически.`,
            out,
          );
          await applyKick(
            client,
            cfg,
            chat,
            target,
            invitedGlobalBan.reason || "блокировка во всех беседах",
            { userId: 0, name: "Бот" },
            input.source,
            out,
          );
          return out;
        }

        if (member?.isBanned) {
          const bannedUntil = member.banUntil;
          const stillBanned = !bannedUntil || bannedUntil.getTime() > Date.now();
          if (stillBanned) {
            const target: ModerationTarget = { userId: invited, name: member.displayName, member };
            await reply(
              client,
              cfg,
              input.peerId,
              `⛔ ${mention(invited, member.displayName)} находится в чёрном списке беседы — выкидываю автоматически.`,
              out,
            );
            await applyKick(client, cfg, chat, target, "чёрный список", { userId: 0, name: "Бот" }, input.source, out);
            return out;
          }
          await applyUnban(
            client,
            cfg,
            chat,
            { userId: invited, name: member.displayName, member },
            { userId: 0, name: "Бот" },
            input.source,
            out,
          );
        } else {
          await upsertMember(chatId, invited, invited === input.fromId ? input.senderName : undefined);
          const name = (await getMember(chatId, invited))?.displayName ?? `id${invited}`;
          await reply(client, cfg, input.peerId, `👋 Добро пожаловать, ${mention(invited, name)}!`, out);
        }
      }
    }

    if (input.actionType === "chat_kick_user" && invited && invited > 0) {
      await patchMember(chatId, invited, { isMember: false });
      const member = await getMember(chatId, invited);
      if (member) {
        await logAction(
          chatId,
          {
            action: "leave",
            targetUserId: invited,
            targetName: member.displayName,
            reason: "вышел или был исключён из беседы",
            durationSeconds: null,
            result: "applied",
            errorText: "",
            expiresAt: null,
          },
          input.fromId,
          "VK",
          input.source,
        );
      }
    }

    return out;
  }

  /* --- сообщения сообщества игнорируем --- */
  if (input.fromId < 0) return out;

  /* --- заблокированные беседы: бот молчит полностью --- */
  if (await isChatBlocked(chatId)) return out;

  /* --- обязательное подключение беседы ---
     Новая беседа работает только после /синхронизация: до этого бот не считает XP,
     не модерирует и не выполняет команды (кроме самой синхронизации). */
  if (!chat.activatedAt) {
    const rawText = (input.text ?? "").trim();
    const rawPrefix = resolveCommandPrefix(rawText, cfg.commandPrefix);
    const token = rawPrefix
      ? rawText.slice(rawPrefix.length).trim().split(/\s+/)[0] ?? ""
      : "";
    const pending = resolveCommand(token);

    // Команды, работающие без подключения:
    const allowedBeforeActivation = ["sync", "deletechat", "blocklist", "unblockgroup", "restore"];
    const pendingSpec = pending ? commandSpec(pending) : null;
    if (pendingSpec?.global || pendingSpec?.minGlobalRole) {
      // Глобальные команды работают всегда.
    } else if (!allowedBeforeActivation.includes(pending ?? "")) {
      if (rawPrefix && cfg.commandsEnabled) {
        await reply(
          client,
          cfg,
          input.peerId,
          `🔌 Беседа «${chat.title}» ещё не подключена. Выполните ${cfg.commandPrefix}синхронизация — после этого бот заработает в этой беседе.`,
          out,
        );
      }
      return out;
    }
    // /синхронизация — обрабатывается ниже и подключает беседу.
  }

  /* --- глобальная чистка (/гбанпл) ---
     Если человек под чисткой и исключить его не удалось, бот полностью игнорирует
     его сообщения: не отвечает, не считает XP, не выполняет команды, не модерирует.
     Стоит до любых действий с этим человеком (даже до запроса его профиля). */
  if (await handlePurgedSender(client, cfg, chatId, input.fromId, input.source)) return out;

  // Запоминаем id сообщения: по нему работает /массчистка (ВК не отдаёт боту историю беседы).
  if (input.conversationMessageId) {
    await recordChatMessage(chatId, input.conversationMessageId, input.fromId).catch((error) =>
      console.error("record message error", error),
    );
  }

  const actor = await resolveActor(client, chatId, input.fromId, input.senderName);
  let member = await upsertMember(chatId, input.fromId, actor.name);

  // 6-й уровень «Владелец беседы» — только по подтверждению VK (роль creator).
  if (member.role !== "group_owner" && (await applyGroupOwnerRole(chatId, actor.userId))) {
    member = { ...member, role: "group_owner" };
  }

  await db
    .update(members)
    .set({
      messageCount: sql`${members.messageCount} + 1`,
      lastMessageAt: new Date(),
      isMember: true,
    })
    .where(and(eq(members.chatId, chatId), eq(members.vkUserId, input.fromId)));

  const text = (input.text ?? "").trim();
  const isCommand = resolveCommandPrefix(text, cfg.commandPrefix) !== null;

  /* --- защита владельца бота ---
     Ему нельзя выдать наказание: снимаем всё, что наложено, и игнорируем
     контроль бана/мьюта/стоп-слов для него. */
  const ownerProtected = isBotOwner(cfg, actor.userId);

  if (ownerProtected && (member.isBanned || member.muteUntil || member.warns > 0)) {
    const removed: string[] = [];
    if (member.isBanned) removed.push("бан");
    if (member.muteUntil) removed.push("мьют");
    if (member.warns > 0) removed.push(`${member.warns} варн(ов)`);

    await patchMember(chatId, actor.userId, {
      isBanned: false,
      banUntil: null,
      banReason: "",
      muteUntil: null,
      muteReason: "",
      warns: 0,
      role: "admin",
    });

    const record: ActionRecord = {
      action: "protect",
      targetUserId: actor.userId,
      targetName: actor.name,
      reason: `снято (${removed.join(", ")}) — защита владельца бота`,
      durationSeconds: null,
      result: "applied",
      errorText: "",
      expiresAt: null,
    };
    await logAction(chatId, record, 0, "Защита владельца", input.source);
    out.actions.push(record);

    await reply(
      client,
      cfg,
      input.peerId,
      `🛡 Владелец бота ${mention(actor.userId, actor.name)} защищён: снято — ${removed.join(", ")}.`,
      out,
    );
  }

  /* --- контроль блокировки во всех беседах --- */
  const globalBan = ownerProtected ? null : await getActiveGlobalBan(actor.userId);
  if (globalBan) {
    if (input.conversationMessageId && cfg.deleteMutedMessages) {
      const deleted = await deleteMessage(client, input.peerId, input.conversationMessageId);
      if (deleted.ok) {
        out.actions.push({
          action: "delete",
          targetUserId: actor.userId,
          targetName: actor.name,
          reason: "блокировка во всех беседах",
          durationSeconds: null,
          result: "applied",
          errorText: "",
          expiresAt: null,
        });
      }
    }
    await reply(
      client,
      cfg,
      input.peerId,
      `🌐 ${mention(actor.userId, actor.name)} забанен во всех беседах${
        globalBan.expiresAt ? ` до ${globalBan.expiresAt.toLocaleString("ru-RU")}` : ""
      }.${globalBan.reason ? ` Причина: ${globalBan.reason}` : ""}`,
      out,
    );
    return out;
  }

  /* --- контроль бана --- */
  if (member.isBanned && !ownerProtected) {
    const banUntil = member.banUntil;
    if (banUntil && banUntil.getTime() <= Date.now()) {
      await applyUnban(
        client,
        cfg,
        chat,
        { userId: actor.userId, name: actor.name, member },
        { userId: 0, name: "Бот" },
        input.source,
        out,
      );
    } else {
      if (input.conversationMessageId && cfg.deleteMutedMessages) {
        const result = await deleteMessage(client, input.peerId, input.conversationMessageId);
        if (result.ok) {
          out.actions.push({
            action: "delete",
            targetUserId: actor.userId,
            targetName: actor.name,
            reason: "забанен в беседе",
            durationSeconds: null,
            result: "applied",
            errorText: "",
            expiresAt: null,
          });
        }
      }
      await reply(
        client,
        cfg,
        input.peerId,
        `⛔ ${mention(actor.userId, actor.name)} забанен в этой беседе и не может писать.`,
        out,
      );
      return out;
    }
  }

  /* --- контроль мьюта --- */
  const muteUntil = ownerProtected ? null : member.muteUntil;
  if (muteUntil) {
    if (muteUntil.getTime() <= Date.now()) {
      await patchMember(chatId, actor.userId, { muteUntil: null, muteReason: "" });
      out.actions.push({
        action: "unmute",
        targetUserId: actor.userId,
        targetName: actor.name,
        reason: "срок мьюта истёк",
        durationSeconds: null,
        result: "applied",
        errorText: "",
        expiresAt: null,
      });
      await logAction(
        chatId,
        {
          action: "unmute",
          targetUserId: actor.userId,
          targetName: actor.name,
          reason: "срок мьюта истёк",
          durationSeconds: null,
          result: "applied",
          errorText: "",
          expiresAt: null,
        },
        0,
        "Бот",
        "cron",
      );
      await reply(client, cfg, input.peerId, `🔊 Мьют ${mention(actor.userId, actor.name)} истёк — можно писать.`, out);
    } else {
      const left = Math.max(0, Math.round((muteUntil.getTime() - Date.now()) / 1000));
      if (input.conversationMessageId && cfg.deleteMutedMessages) {
        const result = await deleteMessage(client, input.peerId, input.conversationMessageId);
        if (result.ok) {
          out.actions.push({
            action: "delete",
            targetUserId: actor.userId,
            targetName: actor.name,
            reason: `мьют ещё ${formatDuration(left)}`,
            durationSeconds: null,
            result: "applied",
            errorText: "",
            expiresAt: null,
          });
        }
      }
      await reply(
        client,
        cfg,
        input.peerId,
        `🔇 ${mention(actor.userId, actor.name)} в мьюте ещё ${formatDuration(left)}.`,
        out,
      );
      return out;
    }
  }

  /* --- автомодерация запрещённых слов (только после включения в панели) ---
     Людям с глобальной ролью наказания выдаёт только Генеральный Директор,
     поэтому автомодерация их не трогает. */
  const actorGlobalRole = ownerProtected ? null : await getGlobalRole(actor.userId);
  if (
    cfg.autoModEnabled &&
    cfg.commandsEnabled &&
    !ownerProtected &&
    !actorGlobalRole &&
    !isCommand &&
    text.length > 0
  ) {
    const word = findForbiddenWord(cfg, text);
    if (word) {
      if (input.conversationMessageId && cfg.deleteMutedMessages) {
        const result = await deleteMessage(client, input.peerId, input.conversationMessageId);
        if (result.ok) {
          out.actions.push({
            action: "delete",
            targetUserId: actor.userId,
            targetName: actor.name,
            reason: `автомодерация: «${word}»`,
            durationSeconds: null,
            result: "applied",
            errorText: "",
            expiresAt: null,
          });
        }
      }
      const record: ActionRecord = {
        action: "automod",
        targetUserId: actor.userId,
        targetName: actor.name,
        reason: `запрещённое слово «${word}»`,
        durationSeconds: null,
        result: "applied",
        errorText: "",
        expiresAt: null,
      };
      out.actions.push(record);
      await logAction(chatId, record, 0, "Автомодерация", input.source);
      await applyWarn(
        client,
        cfg,
        chat,
        { userId: actor.userId, name: actor.name, member },
        `автомодерация: запрещённое слово «${word}»`,
        { userId: 0, name: "Автомодерация" },
        input.source,
        out,
      );
      return out;
    }
  }

  /* --- команды ---
     Бот молчит, пока реакция на команды не включена в панели модерации.
     Наказания, выданные из панели, при этом продолжают действовать. */

  // Подсказка тем, кто пишет по-старому: «!помощь» → «/помощь».
  const legacyBang =
    !isCommand && cfg.commandsEnabled && text.startsWith("!") && cfg.commandPrefix !== "!";
  if (legacyBang) {
    await reply(
      client,
      cfg,
      input.peerId,
      `ℹ️ Команды теперь пишутся со слэшем. Попробуйте ${cfg.commandPrefix}помощь.`,
      out,
    );
    return out;
  }

  /* --- уровни и опыт ---
     XP начисляется только за обычные сообщения в чате (не за команды) и только
     если сообщение прошло модерацию (не удалено из-за бана/мьюта/стоп-слов).
     +1 за сообщение, +5 за первое сообщение за день, +10 за каждые 10 сообщений. */
  if (!isCommand) {
    try {
      const award = await awardMessageXp(chatId, actor.userId);
      // Поздравление — это реакция бота, поэтому только когда реакция включена.
      if (award.leveledUp && cfg.commandsEnabled) {
        await reply(
          client,
          cfg,
          input.peerId,
          renderLevelUp(mention(actor.userId, actor.name), award),
          out,
        );
      }
    } catch (error) {
      console.error("xp award error", error);
    }
    return out;
  }

  if (!cfg.commandsEnabled) return out;

  return executeCommand({
    client,
    cfg,
    chat,
    actor,
    actorMember: member,
    text,
    peerId: input.peerId,
    source: input.source,
    conversationMessageId: input.conversationMessageId,
    replyToUserId: input.replyToUserId ?? null,
    replyToText: input.replyToText ?? null,
    replyMessage: input.replyMessage ?? null,
  });
}

type CommandContext = {
  client: VkClient;
  cfg: ModerationConfig;
  chat: ChatRow;
  actor: Actor;
  actorMember: MemberRow;
  text: string;
  peerId: number;
  source: Source;
  conversationMessageId?: number | null;
  replyToUserId?: number | null;
  replyToText?: string | null;
  replyMessage?: ReplyMessageInfo | null;
};

async function executeCommand(ctx: CommandContext): Promise<EngineResult> {
  const { client, cfg, chat, actor, actorMember, text, peerId } = ctx;
  // Команда отправлена ответом на сообщение — его автор может быть целью.
  const replyUserId = ctx.replyToUserId && ctx.replyToUserId > 0 ? ctx.replyToUserId : null;
  const out = emptyResult(client.dryRun);

  const prefix = resolveCommandPrefix(text, cfg.commandPrefix) ?? cfg.commandPrefix;
  const withoutPrefix = text.trimStart().slice(prefix.length).trim();
  const parts = withoutPrefix.split(/\s+/);
  const commandToken = parts.shift() ?? "";
  const command = resolveCommand(commandToken);
  // Аргументы после команды: ссылка на участника + причина (обрабатывается ниже).

  // Неизвестная команда — молчим, не раздражаем участников.
  if (!command) return out;

  const spec = commandSpec(command);
  const actorLevel = await levelOf(actorMember, cfg);

  // Глобальные команды — только для людей с глобальной ролью (владелец бота — Генеральный Директор).
  // У части команд порог выше: Осн. Заместитель Генерального Директора и выше.
  if (spec.global || spec.minGlobalRole) {
    const isOwner = isBotOwner(cfg, actor.userId);
    const row = isOwner ? null : await getGlobalRole(actor.userId);
    const required = spec.minGlobalRole;
    const allowed = isOwner
      ? true
      : required === "main_deputy"
        ? row?.role === "general_director" || row?.role === "main_deputy"
        : row !== null;

    if (!allowed) {
      await reply(
        client,
        cfg,
        peerId,
        required === "main_deputy"
          ? `⛔ ${mention(actor.userId, actor.name)}, эта команда доступна только Осн. Заместителю Генерального Директора и выше.`
          : `⛔ ${mention(actor.userId, actor.name)}, эта команда доступна только людям с глобальной ролью.`,
        out,
      );
      return out;
    }
  }

  // Команды 0 уровня (помощь, стата, ранг, ники…) и глобальные открыты по своим правилам;
  // остальные требуют допуск не ниже 1 уровня.
  const isOpenCommand = spec.global || spec.level === 0;
  if (!isOpenCommand && !canModerate(cfg, actor.userId, actorLevel)) {
    await reply(
      client,
      cfg,
      peerId,
      `⛔ ${mention(actor.userId, actor.name)}, у вас нет прав модератора в этой беседе.`,
      out,
    );
    return out;
  }

  const needTarget = (
    [
      "kick",
      "mute",
      "unmute",
      "warn",
      "unwarn",
      "warns",
      "ban",
      "unban",
      "banall",
      "unbanall",
      "moderator",
      "unmoderator",
      "grantmod",
      "grantsmod",
      "grantsadmin",
      "granthead",
      "maindeputy",
      "deputy",
      "removeglobalrole",
      "tester",
      "gnick",
      "gkick",
      "gpurge",
      "amnesty",
    ] as CommandName[]
  ).includes(command);

  // Без аргументов цель можно взять из сообщения, на которое ответили.
  if (needTarget && parts.length === 0 && !replyUserId) {
    const spec = commandSpec(command);
    await reply(client, cfg, peerId, `ℹ️ Использование: ${cfg.commandPrefix}${spec.usage}`, out);
    return out;
  }

  let target: ModerationTarget | null = null;
  let targetArgs = "";
  if (needTarget) {
    const resolved = await resolveTargetWithReply(client, chat.chatId, parts, replyUserId);
    if (resolved.error || !resolved.target) {
      await reply(
        client,
        cfg,
        peerId,
        `⚠️ Не понял, кого имеет в виду «${parts[0] ?? ""}». Укажите id, @упоминание или ссылку.`,
        out,
      );
      return out;
    }
    target = resolved.target;
    targetArgs = resolved.remainingText;

    // Владелец бота защищён от любых наказаний и любых изменений статуса.
    if (TARGET_COMMANDS.has(command) && isBotOwner(cfg, target.userId)) {
      await reply(
        client,
        cfg,
        peerId,
        `⛔ ${mention(target.userId, target.name)} — владелец бота. Ему нельзя выдать наказание.`,
        out,
      );
      return out;
    }

    // Люди с глобальной ролью: наказать (кик/бан/варн/мьют/бан везде) может только
    // Генеральный Директор. Остальным — отказ, независимо от их уровня прав.
    if (PUNISH_COMMANDS.has(command) && !isBotOwner(cfg, actor.userId)) {
      const targetGlobalRole = await getGlobalRole(target.userId);
      if (targetGlobalRole) {
        const roleTitle = globalRoleMeta(targetGlobalRole.role)?.title ?? "глобальная роль";
        await reply(
          client,
          cfg,
          peerId,
          `⛔ ${mention(target.userId, target.name)} имеет глобальную роль «${roleTitle}». ` +
            `Наказания ему может выдавать только Генеральный Директор.`,
          out,
        );
        return out;
      }
    }

    // Владельца беседы нельзя исключить из неё (бан = исключение).
    if (command === "kick" || command === "ban") {
      const protection = await targetIsProtected(client, cfg, chat.chatId, target.userId);
      if (protection === "chat-owner") {
        await reply(
          client,
          cfg,
          peerId,
          `⛔ ${mention(target.userId, target.name)} — владелец этой беседы, исключить его нельзя.`,
          out,
        );
        return out;
      }
    }

    /* --- система уровней прав: цель --- */
    const targetLevel = await levelOf(target.member, cfg);

    // Нельзя наказать равного или того, кто выше по рангу.
    if (TARGET_COMMANDS.has(command) && targetLevel > 0 && targetLevel >= actorLevel && actorLevel < 6) {
      await reply(
        client,
        cfg,
        peerId,
        `⛔ [id${actor.userId}|${actor.name}], вы не можете использовать данную команду, она выше вашего уровня!`,
        out,
      );
      return out;
    }
  }

  /* --- система уровней прав: требование к самой команде ---
     Проверяется для всех команд, включая !стафф, которая требует
     Младшего Модератора даже при открытых правах для всех. */
  const required = requiredLevelFor(command);
  const bypassOpenRights = cfg.allowAllUsers && actorLevel === 0 && command !== "staff";
  if (required > 0 && actorLevel < required && !bypassOpenRights) {
    await reply(
      client,
      cfg,
      peerId,
      `⛔ [id${actor.userId}|${actor.name}], вы не можете использовать данную команду, она выше вашего уровня!`,
      out,
    );
    return out;
  }

  switch (command) {
    case "kick": {
      await applyKick(client, cfg, chat, target as ModerationTarget, targetArgs, actor, ctx.source, out);
      return out;
    }
    case "mute": {
      const { durationSeconds, reason } = splitDuration(targetArgs, cfg.defaultMuteSeconds);
      await applyMute(client, cfg, chat, target as ModerationTarget, durationSeconds, reason, actor, ctx.source, out);
      return out;
    }
    case "unmute": {
      await applyUnmute(client, cfg, chat, target as ModerationTarget, actor, ctx.source, out);
      return out;
    }
    case "warn": {
      await applyWarn(client, cfg, chat, target as ModerationTarget, targetArgs, actor, ctx.source, out);
      return out;
    }
    case "unwarn": {
      // \b в JS не понимает кириллицу, поэтому границы слова задаём пробелами.
      const all = /(^|\s)(все|всё|all)(\s|$)/i.test(targetArgs);
      await applyUnwarn(client, cfg, chat, target as ModerationTarget, all, actor, ctx.source, out);
      return out;
    }
    case "warns": {
      const member = target as ModerationTarget;
      await reply(
        client,
        cfg,
        peerId,
        `📊 ${mention(member.userId, member.name)}: предупреждений ${member.member.warns}/${cfg.warnLimit}` +
          (member.member.muteUntil ? `, мьют до ${member.member.muteUntil.toLocaleString("ru-RU")}` : "") +
          (member.member.isBanned ? ", в чёрном списке" : ""),
        out,
      );
      return out;
    }
    case "ban": {
      const { durationSeconds, reason } = splitDuration(targetArgs, 0);
      await applyBan(client, cfg, chat, target as ModerationTarget, durationSeconds, reason, actor, ctx.source, out);
      return out;
    }
    case "unban": {
      await applyUnban(client, cfg, chat, target as ModerationTarget, actor, ctx.source, out);
      return out;
    }
    case "banlist": {
      const banned = await db
        .select()
        .from(members)
        .where(and(eq(members.chatId, chat.chatId), eq(members.isBanned, true)));
      if (banned.length === 0) {
        await reply(client, cfg, peerId, "✅ Чёрный список беседы пуст.", out);
      } else {
        const lines = banned.map(
          (row) =>
            `• ${mention(row.vkUserId, row.displayName)}${row.banUntil ? ` до ${row.banUntil.toLocaleString("ru-RU")}` : " навсегда"} — ${row.banReason || "без причины"}`,
        );
        await reply(client, cfg, peerId, `⛔ Чёрный список (${banned.length}):\n${lines.join("\n")}`, out);
      }
      return out;
    }
    case "userstats": {
      // Без аргумента — карточка того, кто написал; с id/упоминанием — чужая.
      let view: ModerationTarget = { userId: actor.userId, name: actor.name, member: actorMember };
      if (parts.length > 0 || replyUserId) {
        const resolved = await resolveTargetWithReply(client, chat.chatId, parts, replyUserId);
        if (!resolved.target) {
          await reply(
            client,
            cfg,
            peerId,
            `⚠️ Не понял, чью статистику показать «${parts[0] ?? ""}». Укажите id, @упоминание или ссылку.`,
            out,
          );
          return out;
        }
        view = resolved.target;
      }

      const profile = await loadProfile(cfg, chat, view.member);
      const stats = await getUserXp(chat.chatId, view.userId);
      const roleLines = await describeRoleLines(view.member);

      await reply(
        client,
        cfg,
        peerId,
        renderStatsCard({
          name: profile.name,
          userId: view.userId,
          username: profile.username,
          xp: stats.xp,
          messages: stats.messages,
          roleLines,
        }),
        out,
      );
      return out;
    }
    case "checkban": {
      // Аргумент необязателен: без него проверяем того, кто написал команду.
      let reportId = actor.userId;
      let reportName = actor.name;
      if (parts.length > 0 || replyUserId) {
        const resolved = await resolveTargetWithReply(client, chat.chatId, parts, replyUserId);
        if (resolved.target) {
          reportId = resolved.target.userId;
          reportName = resolved.target.name;
        }
      }
      const report = await getBanReport(reportId, reportName);
      await reply(client, cfg, peerId, renderBanReport(report), out);
      return out;
    }
    case "banall": {
      const t = target as ModerationTarget;
      const { durationSeconds, reason } = splitDuration(targetArgs, 0);

      await setGlobalBan({
        userId: t.userId,
        displayName: t.name,
        reason,
        bannedBy: actor.userId,
        bannedByName: actor.name,
        seconds: durationSeconds,
      });

      const record: ActionRecord = {
        action: "banall",
        targetUserId: t.userId,
        targetName: t.name,
        reason,
        durationSeconds,
        result: "applied",
        errorText: "",
        expiresAt: durationSeconds > 0 ? new Date(Date.now() + durationSeconds * 1000) : null,
      };
      await logAction(chat.chatId, record, actor.userId, actor.name, ctx.source);
      out.actions.push(record);

      await reply(
        client,
        cfg,
        peerId,
        `🌐 ${mention(t.userId, t.name)} получает блокировку во всех беседах${
          durationSeconds > 0 ? ` до ${formatDuration(durationSeconds)}` : " навсегда"
        }.${reason ? ` Причина: ${reason}` : ""}`,
        out,
      );

      // И в текущей беседе тоже закрываем доступ — кроме владельца этой беседы:
      // его из его же беседы исключить нельзя (блокировка при этом записана).
      if ((await targetIsProtected(client, cfg, chat.chatId, t.userId)) === "chat-owner") {
        await reply(
          client,
          cfg,
          peerId,
          `ℹ️ ${mention(t.userId, t.name)} — владелец этой беседы: глобальная блокировка записана, но из этой беседы исключить его нельзя.`,
          out,
        );
      } else {
        await applyBan(client, cfg, chat, t, durationSeconds, reason, actor, ctx.source, out);
      }
      return out;
    }
    case "gpurge": {
      // Всё после цели — причина (срока у чистки нет: она действует до /амнистии).
      await applyGlobalPurge(
        client,
        cfg,
        chat,
        target as ModerationTarget,
        targetArgs,
        actor,
        ctx.source,
        out,
      );
      return out;
    }
    case "amnesty": {
      await applyAmnesty(client, cfg, chat, target as ModerationTarget, actor, ctx.source, out);
      return out;
    }
    case "unbanall": {
      const t = target as ModerationTarget;
      const removed = await removeGlobalBan(t.userId);

      const record: ActionRecord = {
        action: "unbanall",
        targetUserId: t.userId,
        targetName: t.name,
        reason: "снята блокировка во всех беседах",
        durationSeconds: null,
        result: removed ? "applied" : "local",
        errorText: "",
        expiresAt: null,
      };
      await logAction(chat.chatId, record, actor.userId, actor.name, ctx.source);
      out.actions.push(record);

      await reply(
        client,
        cfg,
        peerId,
        removed
          ? `🌐 Снята блокировка во всех беседах с ${mention(t.userId, t.name)}.`
          : `ℹ️ У ${mention(t.userId, t.name)} не было блокировки во всех беседах.`,
        out,
      );
      return out;
    }
    case "grantmod":
    case "grantsmod":
    case "moderator":
    case "grantsadmin":
    case "granthead": {
      const level =
        command === "grantmod"
          ? 1
          : command === "grantsmod"
            ? 2
            : command === "moderator"
              ? 3
              : command === "grantsadmin"
                ? 4
                : 5;
      await grantRank({
        client,
        cfg,
        chat,
        target: target as ModerationTarget,
        level,
        actor,
        actorMember,
        peerId,
        source: ctx.source,
        out,
      });
      return out;
    }
    case "unmoderator": {
      const t = target as ModerationTarget;
      const actorLevel = await levelOf(actorMember, cfg);
      const targetLevel = await levelOf(t.member, cfg);

      if (targetLevel >= 6) {
        await reply(client, cfg, peerId, `⛔ Нельзя снять ранг с владельца беседы.`, out);
        return out;
      }
      if (targetLevel >= actorLevel && actorLevel < 6) {
        await reply(client, cfg, peerId, `⛔ Вы не выше «${rankTitle(t.member.role)}» по рангу.`, out);
        return out;
      }
      if (actorLevel < 3 && !(cfg.allowAllUsers && actorLevel === 0)) {
        await reply(client, cfg, peerId, `⛔ Снимать ранги может Администратор (3) и выше.`, out);
        return out;
      }

      await patchMember(chat.chatId, t.userId, { role: "member" });
      const record: ActionRecord = {
        action: "rank_revoke",
        targetUserId: t.userId,
        targetName: t.name,
        reason: `снят ранг «${rankTitle(t.member.role)}»`,
        durationSeconds: null,
        result: "applied",
        errorText: "",
        expiresAt: null,
      };
      await logAction(chat.chatId, record, actor.userId, actor.name, ctx.source);
      out.actions.push(record);
      await reply(
        client,
        cfg,
        peerId,
        `🎖 ${mention(t.userId, t.name)} понижен до «Участник» (0 ур.).`,
        out,
      );
      return out;
    }
    case "rank": {
      let view = { userId: actor.userId, name: actor.name, member: actorMember };
      if (parts.length > 0 || replyUserId) {
        const resolved = await resolveTargetWithReply(client, chat.chatId, parts, replyUserId);
        if (resolved.target) view = resolved.target;
      }
      const level = await levelOf(view.member, cfg);
      const lines = RANKS.map(
        (rank) =>
          `${rank.level === level ? "➤" : " "} ${rank.level}. ${rank.title}` +
          (rank.level === 0
            ? ""
            : rank.grantCommand
              ? ` — ${rank.grantCommand}`
              : " — только по роли creator в ВК"),
      );
      const globalRow = await getGlobalRole(view.userId);
      const globalLine = globalRow
        ? `\n🌍 Глобальная роль: «${globalRoleMeta(globalRow.role)?.title ?? globalRow.role}»`
        : "";

      await reply(
        client,
        cfg,
        peerId,
        `🎖 ${mention(view.userId, view.name)}: «${rankOfLevel(level).title}» — ${level} уровень${globalLine}\n\n${lines.join("\n")}`,
        out,
      );
      return out;
    }
    case "staff": {
      const all = await db.select().from(members).where(eq(members.chatId, chat.chatId));
      const admins = all
        .filter((row) => rankLevel(row.role) >= 1)
        .sort(
          (a, b) => rankLevel(b.role) - rankLevel(a.role) || a.displayName.localeCompare(b.displayName, "ru"),
        );

      if (admins.length === 0) {
        await reply(client, cfg, peerId, "🛡 Администрации в этой беседе пока нет.", out);
        return out;
      }

      const groups = new Map<number, MemberRow[]>();
      for (const row of admins) {
        const level = rankLevel(row.role);
        groups.set(level, [...(groups.get(level) ?? []), row]);
      }

      const lines: string[] = [`🛡 Состав администрации «${chat.title}»`, ""];
      for (const [level, rows] of [...groups.entries()].sort((a, b) => b[0] - a[0])) {
        const rank = rankOfLevel(level);
        lines.push(`${level}. ${rank.title} — ${rows.length} ${pluralWord(rows.length, "человек", "человека", "человек")}`);
        for (const row of rows) {
          const nick = row.nick ? ` · ник «${row.nick}»` : "";
          const ownerMark = level === 6 ? " 👑" : "";
          lines.push(`• ${mention(row.vkUserId, row.displayName)}${ownerMark}${nick}`);
        }
        lines.push("");
      }
      // Глобальные роли здесь не показываются: они только в /гстафф.
      lines.push(`Всего в администрации: ${admins.length}`);

      await reply(client, cfg, peerId, lines.join("\n"), out);
      return out;
    }
    case "setnick": {
      const args = parts.join(" ").trim();
      const usage = `ℹ️ Использование: ${cfg.commandPrefix}ник <ник> — свой, ${cfg.commandPrefix}ник <id> <ник> — чужой, ${cfg.commandPrefix}ник снять — убрать.`;
      if (!args) {
        await reply(client, cfg, peerId, usage, out);
        return out;
      }

      // Если первый токен — id или упоминание, это чужой ник.
      const parsed = parseUserRef(parts[0] ?? "");
      let targetUserId = actor.userId;
      let targetName = actor.name;
      let nickText = args;

      if (parsed.numeric !== null) {
        if (parts.length < 2) {
          await reply(client, cfg, peerId, usage, out);
          return out;
        }
        targetUserId = parsed.numeric;
        nickText = parts.slice(1).join(" ").trim();

        // Ник людям с глобальной ролью может ставить только Генеральный Директор.
        if (!isBotOwner(cfg, actor.userId)) {
          const targetGR = await getGlobalRole(targetUserId);
          if (targetGR) {
            await reply(
              client,
              cfg,
              peerId,
              `⛔ Ник людям с глобальной ролью может ставить только Генеральный Директор.`,
              out,
            );
            return out;
          }
        }

        // Свой ник может поставить каждый, чужой — только с Младшего Модератора.
        if (targetUserId !== actor.userId && actorLevel < 1 && !cfg.allowAllUsers) {
          await reply(
            client,
            cfg,
            peerId,
            `⛔ Менять ник другим участникам может Младший Модератор (1 уровень) и выше. Свой ник: ${cfg.commandPrefix}ник <ник>`,
            out,
          );
          return out;
        }
        const found = await getMember(chat.chatId, targetUserId);
        targetName = found?.displayName ?? `id${targetUserId}`;
      }

      const removeWords = ["снять", "убрать", "удалить", "нет", "remove", "clear", "off"];
      if (removeWords.includes(nickText.toLowerCase())) {
        await upsertMember(chat.chatId, targetUserId, targetName);
        await patchMember(chat.chatId, targetUserId, { nick: "" });
        const record: ActionRecord = {
          action: "nick_remove",
          targetUserId,
          targetName,
          reason: "ник снят",
          durationSeconds: null,
          result: "applied",
          errorText: "",
          expiresAt: null,
        };
        await logAction(chat.chatId, record, actor.userId, actor.name, ctx.source);
        out.actions.push(record);
        await reply(client, cfg, peerId, `🧹 Ник снят с ${mention(targetUserId, targetName)}.`, out);
        return out;
      }

      const nick = nickText.slice(0, 32);
      await upsertMember(chat.chatId, targetUserId, targetName);
      await patchMember(chat.chatId, targetUserId, { nick });

      const record: ActionRecord = {
        action: "nick_set",
        targetUserId,
        targetName,
        reason: `ник «${nick}»`,
        durationSeconds: null,
        result: "applied",
        errorText: "",
        expiresAt: null,
      };
      await logAction(chat.chatId, record, actor.userId, actor.name, ctx.source);
      out.actions.push(record);
      await reply(
        client,
        cfg,
        peerId,
        `✏️ ${mention(targetUserId, targetName)} теперь известен под ником «${nick}».`,
        out,
      );
      return out;
    }
    case "nicks": {
      const all = await db.select().from(members).where(eq(members.chatId, chat.chatId));
      const withNicks = all
        .filter((row) => row.nick.trim().length > 0)
        .sort((a, b) => a.displayName.localeCompare(b.displayName, "ru"));

      const lines = ["Список пользователей с именами:"];
      if (withNicks.length === 0) {
        lines.push("Пока никому ник не выдан.");
      } else {
        for (const row of withNicks) {
          lines.push(`${mention(row.vkUserId, row.displayName)} - ${row.nick}.`);
        }
      }

      await reply(client, cfg, peerId, lines.join("\n"), out);
      return out;
    }
    case "maindeputy":
    case "deputy":
    case "tester": {
      const t = target as ModerationTarget;
      const roleKey: GlobalRoleKey =
        command === "maindeputy"
          ? "main_deputy"
          : command === "deputy"
            ? "deputy"
            : "tester";
      const meta = globalRoleMeta(roleKey);

      // Глобальную роль выдаёт только Генеральный Директор (владелец бота).
      if (!isBotOwner(cfg, actor.userId)) {
        await reply(client, cfg, peerId, "⛔ Глобальную роль может выдать только Генеральный Директор.", out);
        return out;
      }
      if (isBotOwner(cfg, t.userId)) {
        await reply(
          client,
          cfg,
          peerId,
          "⛔ Генеральный Директор только один — у него глобальная роль уже есть.",
          out,
        );
        return out;
      }

      await setGlobalRole({
        userId: t.userId,
        role: roleKey,
        grantedBy: actor.userId,
        grantedByName: actor.name,
      });

      const record: ActionRecord = {
        action: "global_role_grant",
        targetUserId: t.userId,
        targetName: t.name,
        reason: meta?.title ?? roleKey,
        durationSeconds: null,
        result: "applied",
        errorText: "",
        expiresAt: null,
      };
      await logAction(chat.chatId, record, actor.userId, actor.name, ctx.source);
      out.actions.push(record);

      await reply(
        client,
        cfg,
        peerId,
        `🌍 ${mention(t.userId, t.name)} получает глобальную роль «${meta?.title ?? roleKey}».`,
        out,
      );
      return out;
    }
    case "removeglobalrole": {
      const t = target as ModerationTarget;

      if (!isBotOwner(cfg, actor.userId)) {
        await reply(client, cfg, peerId, "⛔ Снять глобальную роль может только Генеральный Директор.", out);
        return out;
      }
      if (isBotOwner(cfg, t.userId)) {
        await reply(client, cfg, peerId, "⛔ Роль Генерального Директора снять нельзя — она единственная.", out);
        return out;
      }

      const removed = await removeGlobalRole(t.userId);
      const record: ActionRecord = {
        action: "global_role_revoke",
        targetUserId: t.userId,
        targetName: t.name,
        reason: removed ? `снята роль «${globalRoleMeta(removed.role)?.title ?? removed.role}»` : "глобальной роли не было",
        durationSeconds: null,
        result: removed ? "applied" : "local",
        errorText: "",
        expiresAt: null,
      };
      await logAction(chat.chatId, record, actor.userId, actor.name, ctx.source);
      out.actions.push(record);

      await reply(
        client,
        cfg,
        peerId,
        removed
          ? `🌍 Снята глобальная роль с ${mention(t.userId, t.name)}.`
          : `ℹ️ У ${mention(t.userId, t.name)} не было глобальной роли.`,
        out,
      );
      return out;
    }
    case "globalrole": {
      let viewId = actor.userId;
      let viewName = actor.name;
      let specific = false;

      if (parts.length > 0 || replyUserId) {
        const resolved = await resolveTargetWithReply(client, chat.chatId, parts, replyUserId);
        if (resolved.target) {
          viewId = resolved.target.userId;
          viewName = resolved.target.name;
          specific = true;
        }
      }

      if (specific) {
        const row = await getGlobalRole(viewId);
        const meta = row ? globalRoleMeta(row.role) : null;
        await reply(
          client,
          cfg,
          peerId,
          `🌍 ${mention(viewId, viewName)}: ${
            meta ? `«${meta.title}»` : "глобальной роли нет"
          }`,
          out,
        );
        return out;
      }

      await reply(client, cfg, peerId, await renderGlobalStaff(cfg), out);
      return out;
    }
    case "gstaff": {
      await reply(client, cfg, peerId, await renderGlobalStaff(cfg), out);
      return out;
    }
    case "ghelp": {
      await replyRich(client, cfg, peerId, renderGlobalHelp(cfg.commandPrefix), out);
      return out;
    }
    case "news":
    case "anon": {
      // Текст после команды. Если команду отправили ответом на сообщение —
      // рассылается текст исходного сообщения.
      // Внимание: у /новости нет цели, поэтому аргументы лежат в parts, а не в targetArgs.
      let newsText = parts.join(" ");
      if (newsText.length === 0 && ctx.replyToText) newsText = ctx.replyToText;
      newsText = newsText.trim();
      if (!newsText) {
        await reply(
          client,
          cfg,
          peerId,
          `ℹ️ Использование: ${cfg.commandPrefix}${command === "anon" ? "аноним" : "новости"} <текст>. Текст можно взять ответом на сообщение.`,
          out,
        );
        return out;
      }

      await broadcastNews({
        client,
        cfg,
        chat,
        text: newsText,
        actor,
        source: ctx.source,
        out,
        anonymous: command === "anon",
      });
      return out;
    }
    case "clean": {
      // /чистка: удалить сообщение, на которое ответили (и саму команду).
      const rm = ctx.replyMessage;
      if (!rm || !rm.conversationMessageId) {
        await reply(
          client,
          cfg,
          peerId,
          `ℹ️ Ответьте командой ${cfg.commandPrefix}чистка на сообщение, которое нужно удалить.`,
          out,
        );
        return out;
      }

      const authorId = rm.fromId ?? 0;
      const authorName = authorId > 0 ? await nameOf(authorId, cfg) : "бота";

      if (await isProtectedAuthor(cfg, chat.chatId, actor.userId, actorLevel, authorId)) {
        await reply(
          client,
          cfg,
          peerId,
          `⛔ Сообщение «${authorName}» удалить нельзя: участник не ниже вас по рангу или защищён.`,
          out,
        );
        return out;
      }

      const targetCmid = rm.conversationMessageId;
      const cmids = ctx.conversationMessageId ? [targetCmid, ctx.conversationMessageId] : [targetCmid];
      const report = await deleteTracked(client, chat.chatId, peerId, cmids);

      const failure = report.failed.find((item) => item.cmid === targetCmid);
      const alreadyGone = report.gone.includes(targetCmid);

      const record: ActionRecord = {
        action: "clean",
        targetUserId: authorId > 0 ? authorId : null,
        targetName: authorName,
        reason: failure
          ? `не удалось: ${failure.error}`
          : alreadyGone
            ? "сообщение уже было удалено"
            : "сообщение удалено",
        durationSeconds: null,
        result: failure ? "error" : report.simulated ? "local" : "applied",
        errorText: failure?.error ?? "",
        expiresAt: null,
      };
      await logAction(chat.chatId, record, actor.userId, actor.name, ctx.source);
      out.actions.push(record);

      const lines: string[] = [];
      if (failure) lines.push(`⚠️ Не удалось удалить сообщение: ${failure.error}`);
      else if (alreadyGone) lines.push("ℹ️ Это сообщение уже удалено.");
      else lines.push(`🧹 Сообщение «${authorName}» удалено · ${actor.name}`);
      if (report.simulated) lines.push("🧪 Демо-режим: в VK ничего не удалялось.");

      await reply(client, cfg, peerId, lines.join("\n"), out);
      return out;
    }
    case "massclean": {
      // /массчистка [id] [N]: много сообщений сразу — по журналу, который ведёт бот.
      const rm = ctx.replyMessage;
      let rest = parts.join(" ").trim();
      let userTarget: ModerationTarget | null = null;

      const usage = [
        "ℹ️ Использование:",
        `${cfg.commandPrefix}массчистка 20 — последние 20 сообщений беседы (по умолчанию ${MASS_CLEAN_DEFAULT}, максимум ${MASS_CLEAN_MAX})`,
        `${cfg.commandPrefix}массчистка — ответом на сообщение: все сообщения этого участника`,
        `${cfg.commandPrefix}массчистка @id123 30 — последние 30 сообщений участника`,
      ].join("\n");

      if (parts.length > 0 && isExplicitRef(parts[0])) {
        const resolved = await resolveTarget(client, chat.chatId, rest, "");
        if (!resolved.target) {
          await reply(client, cfg, peerId, `⚠️ Не понял, чьи сообщения чистить «${parts[0]}».\n${usage}`, out);
          return out;
        }
        userTarget = resolved.target;
        rest = resolved.remainingText.trim();
      } else if (rm && rm.fromId && rm.fromId > 0) {
        userTarget = await buildTargetFromId(client, chat.chatId, rm.fromId);
      }

      const countToken = rest.split(/\s+/)[0] ?? "";
      if (rest && !/^\d+$/.test(countToken)) {
        await reply(client, cfg, peerId, usage, out);
        return out;
      }
      const requested = countToken ? Number(countToken) : null;
      const limit = Math.min(
        Math.max(requested ?? (userTarget ? MASS_CLEAN_MAX : MASS_CLEAN_DEFAULT), 1),
        MASS_CLEAN_MAX,
      );

      if (
        userTarget &&
        (await isProtectedAuthor(cfg, chat.chatId, actor.userId, actorLevel, userTarget.userId))
      ) {
        await reply(
          client,
          cfg,
          peerId,
          `⛔ Сообщения «${userTarget.name}» чистить нельзя: участник не ниже вас по рангу или защищён.`,
          out,
        );
        return out;
      }

      const recorded = await getRecentMessages(chat.chatId, {
        limit,
        fromId: userTarget?.userId,
        excludeCmid: ctx.conversationMessageId ?? null,
      });

      // В режиме «последние N» сообщения тех, кто не ниже вас по рангу, пропускаются.
      let skipped = 0;
      const allowed: number[] = [];
      const verdicts = new Map<number, boolean>();
      for (const row of recorded) {
        if (userTarget) {
          allowed.push(row.cmid);
          continue;
        }
        let blocked = verdicts.get(row.fromId);
        if (blocked === undefined) {
          blocked = await isProtectedAuthor(cfg, chat.chatId, actor.userId, actorLevel, row.fromId);
          verdicts.set(row.fromId, blocked);
        }
        if (blocked) skipped += 1;
        else allowed.push(row.cmid);
      }

      if (allowed.length === 0) {
        await reply(
          client,
          cfg,
          peerId,
          recorded.length === 0
            ? "ℹ️ Нечего удалять: бот не видел сообщений, подходящих под условие. Он запоминает только сообщения, пришедшие после его запуска (хранит 3 суток)."
            : `ℹ️ Удалять нечего: все ${skipped} найденных сообщений принадлежат участникам не ниже вас по рангу.`,
          out,
        );
        return out;
      }

      const toDelete = ctx.conversationMessageId ? [...allowed, ctx.conversationMessageId] : allowed;
      const report = await deleteTracked(client, chat.chatId, peerId, toDelete);

      const deleted = allowed.filter((id) => report.deleted.includes(id)).length;
      const gone = allowed.filter((id) => report.gone.includes(id)).length;
      const failed = report.failed.filter((item) => allowed.includes(item.cmid));
      const reasons = [...new Set(failed.map((item) => item.error))].slice(0, 2);

      const lines = ["🧹 Массовая чистка — готово"];
      if (userTarget) lines.push(`🎯 Участник: «${userTarget.name}»`);
      lines.push(`🗑 Удалено сообщений: ${deleted}`);
      if (skipped > 0) lines.push(`🛡 Пропущено (участники не ниже вас по рангу): ${skipped}`);
      if (gone > 0) lines.push(`ℹ️ Уже были удалены: ${gone}`);
      if (failed.length > 0) lines.push(`⚠️ Не удалось удалить: ${failed.length} — ${reasons.join("; ")}`);
      if (report.simulated) lines.push("🧪 Демо-режим: в VK ничего не удалялось.");

      const record: ActionRecord = {
        action: "massclean",
        targetUserId: userTarget?.userId ?? null,
        targetName: userTarget?.name ?? "последние сообщения беседы",
        reason: `удалено ${deleted}, пропущено ${skipped}, не удалось ${failed.length}`,
        durationSeconds: null,
        result: failed.length > 0 && deleted === 0 ? "error" : report.simulated ? "local" : "applied",
        errorText: reasons.join("; ").slice(0, 250),
        expiresAt: null,
      };
      await logAction(chat.chatId, record, actor.userId, actor.name, ctx.source);
      out.actions.push(record);

      await reply(client, cfg, peerId, lines.join("\n"), out);
      return out;
    }
    case "info": {
      await reply(client, cfg, peerId, cfg.infoText, out);
      return out;
    }
    case "editinfo": {
      // /редактирование [текст|сброс] — или ответом на сообщение с новым текстом.
      const arg = parts.join(" ").trim();
      const reset = ["сброс", "reset", "поумолчанию", "стандарт", "default"].includes(arg.toLowerCase());

      if (reset) {
        await updateConfig({ infoText: DEFAULT_INFO_TEXT });
        const record: ActionRecord = {
          action: "editinfo",
          targetUserId: null,
          targetName: "текст /информация",
          reason: "восстановлен стандартный текст",
          durationSeconds: null,
          result: "applied",
          errorText: "",
          expiresAt: null,
        };
        await logAction(chat.chatId, record, actor.userId, actor.name, ctx.source);
        out.actions.push(record);
        await reply(client, cfg, peerId, `✅ Текст /информация восстановлен по умолчанию.\n\n${DEFAULT_INFO_TEXT}`, out);
        return out;
      }

      const nextText = arg.length > 0 ? arg : ctx.replyToText ?? "";
      if (nextText.trim().length === 0) {
        await reply(
          client,
          cfg,
          peerId,
          [
            `ℹ️ Текущий текст /информация:`,
            "",
            cfg.infoText,
            "",
            "Как изменить:",
            `• ${cfg.commandPrefix}редактирование <новый текст>`,
            `• ответом на сообщение с новым текстом: ${cfg.commandPrefix}редактирование`,
            `• ${cfg.commandPrefix}редактирование сброс — вернуть стандартный`,
          ].join("\n"),
          out,
        );
        return out;
      }

      await updateConfig({ infoText: nextText });
      const record: ActionRecord = {
        action: "editinfo",
        targetUserId: null,
        targetName: "текст /информация",
        reason: nextText.length > 70 ? `${nextText.slice(0, 70)}…` : nextText,
        durationSeconds: null,
        result: "applied",
        errorText: "",
        expiresAt: null,
      };
      await logAction(chat.chatId, record, actor.userId, actor.name, ctx.source);
      out.actions.push(record);
      await reply(client, cfg, peerId, `✅ Текст /информация обновлён:\n\n${nextText}`, out);
      return out;
    }
    case "newslist": {
      const page = /^\d+$/.test(parts[0] ?? "") ? Number(parts[0]) : null;
      const items = await listNewsWithStats(client.dryRun);
      await replyRich(client, cfg, peerId, renderNewsList(items, page, cfg.commandPrefix), out);
      return out;
    }
    case "newsclean": {
      const token = (parts[0] ?? "").replace(/^№/, "");
      if (!/^\d+$/.test(token) || Number(token) <= 0) {
        await reply(
          client,
          cfg,
          peerId,
          `ℹ️ Использование: ${cfg.commandPrefix}чисткановости <номер>. Номера — в ${cfg.commandPrefix}списокновостей.`,
          out,
        );
        return out;
      }

      const number = Number(token);
      const news = await getNewsByNumber(client.dryRun, number);
      if (!news) {
        await reply(
          client,
          cfg,
          peerId,
          `⚠️ Новость №${number} не найдена. Список: ${cfg.commandPrefix}списокновостей`,
          out,
        );
        return out;
      }
      if (news.cleanedAt) {
        await reply(client, cfg, peerId, `ℹ️ Новость №${number} уже удалена из бесед.`, out);
        return out;
      }

      const cleaned = await cleanNews(client, news, actor.name);
      const by = (outcome: string) => cleaned.chats.filter((row) => row.outcome === outcome);
      const titleList = (rows: { title: string }[]) =>
        rows.slice(0, 8).map((row) => `«${row.title}»`).join(", ") +
        (rows.length > 8 ? ` и ещё ${rows.length - 8}` : "");

      // Текст удаляемой новости — в отчёте, чтобы опечатка в номере не прошла незамеченной.
      const preview = news.text.replace(/\s+/g, " ").trim();
      const lines = [
        `🗑 Чистка новости №${number}: «${preview.length > 60 ? `${preview.slice(0, 60)}…` : preview}»`,
      ];
      if (cleaned.chats.length === 0) lines.push("У этой новости не было доставленных сообщений — удалять нечего.");
      if (by("deleted").length > 0) lines.push(`✅ Удалено из бесед: ${by("deleted").length} — ${titleList(by("deleted"))}`);
      if (by("simulated").length > 0) {
        lines.push(`🧪 Демо-режим, в VK не удалялось: ${by("simulated").length} — ${titleList(by("simulated"))}`);
      }
      if (by("gone").length > 0) lines.push(`ℹ️ Уже было удалено: ${titleList(by("gone"))}`);
      if (by("failed").length > 0) {
        lines.push(
          `⚠️ Не удалось: ${by("failed")
            .map((row) => `«${row.title}» — ${row.error}`)
            .join("; ")}`,
        );
      }
      if (by("no_id").length > 0) {
        lines.push(`❓ Нет id сообщения (отправлено до обновления бота): ${titleList(by("no_id"))}`);
      }
      lines.push(
        cleaned.completed
          ? "✅ Новость удалена отовсюду."
          : `Удалено не везде — повторите ${cfg.commandPrefix}чисткановости ${number}: бот добавит недостающие.`,
      );

      const record: ActionRecord = {
        action: "newsclean",
        targetUserId: null,
        targetName: `новость №${number}`,
        reason: `удалено ${by("deleted").length + by("simulated").length + by("gone").length}, не удалось ${by("failed").length + by("no_id").length}`,
        durationSeconds: null,
        result: cleaned.completed ? (client.dryRun ? "local" : "applied") : "error",
        errorText: by("failed")
          .map((row) => `${row.title}: ${row.error}`)
          .join("; ")
          .slice(0, 250),
        expiresAt: null,
      };
      await logAction(chat.chatId, record, actor.userId, actor.name, ctx.source);
      out.actions.push(record);

      await reply(client, cfg, peerId, lines.join("\n"), out);
      return out;
    }
    case "chatid": {
      // /чатид [id] [добавить|убрать]: ID беседы и управление её местом в связке.
      let targetChat: ChatRow = chat;
      let action: "add" | "remove" | null = null;
      let requestedId: number | null = null;

      for (const token of parts) {
        const lower = token.toLowerCase();
        if (/^\d+$/.test(token) && requestedId === null) requestedId = Number(token);
        else if (["добавить", "add", "+", "вступить"].includes(lower)) action = "add";
        else if (["убрать", "удалить", "remove", "-", "кик"].includes(lower)) action = "remove";
      }

      if (requestedId !== null && requestedId !== chat.chatId) {
        let found = await findChat(requestedId);
        if (!found) {
          // Бот мог быть в беседе, но ещё не получал оттуда сообщений: спрашиваем у VK.
          const settings = await fetchChatSettings(client, peerFromChatId(requestedId));
          if (settings.title) {
            found = await ensureChat(requestedId, settings.title, { activate: true });
            if (settings.ownerId) await patchChatOwner(requestedId, settings.ownerId);
          }
        }
        if (!found) {
          await reply(
            client,
            cfg,
            peerId,
            `⚠️ Беседа ${requestedId} не найдена: похоже, бот в ней не состоит. Добавьте бота в беседу — она появится в базе автоматически.`,
            out,
          );
          return out;
        }
        targetChat = found;
      }

      let note = "";
      if (action) {
        const bundle = await getBundle();
        if (!bundle) {
          note = `ℹ️ Связки ещё нет — сначала создайте её: ${cfg.commandPrefix}связка`;
        } else if (action === "add") {
          note = (await addChatToBundle(bundle.id, targetChat.chatId))
            ? `✅ «${targetChat.title}» добавлена в связку`
            : `ℹ️ «${targetChat.title}» уже в связке`;
        } else {
          note = (await removeChatFromBundle(bundle.id, targetChat.chatId))
            ? `➖ «${targetChat.title}» убрана из связки`
            : `ℹ️ «${targetChat.title}» не было в связке`;
        }
      }

      const info = await renderChatInfo(targetChat.chatId, cfg.commandPrefix, note || undefined);
      if (!info) {
        await reply(client, cfg, peerId, `⚠️ Беседа ${targetChat.chatId} не найдена в базе бота.`, out);
        return out;
      }
      await replyRich(client, cfg, peerId, info.rich, out, info.keyboard ?? undefined);
      return out;
    }
    case "sync": {
      // Синхронизация подключает беседу: участники, имена, роли, название,
      // владелец беседы и попытка выдать «звёздочку» (права администратора).
      const peerId = peerFromChatId(chat.chatId);
      const wasActivated = !!chat.activatedAt;
      const newlyActivated = await activateChat(chat.chatId);

      const settings = await fetchChatSettings(client, peerId);
      const ownerChanged =
        settings.ownerId && settings.ownerId !== chat.ownerUserId
          ? await patchChatOwner(chat.chatId, settings.ownerId)
          : false;
      const titleChanged =
        settings.title && settings.title !== chat.title
          ? await patchChatTitle(chat.chatId, settings.title)
          : false;

      const result = await syncChatFromVk(chat.chatId);
      const lines = [`🔄 Синхронизация «${settings.title ?? chat.title}» (беседа ${chat.chatId})`];

      if (result.ok) {
        lines.push(`• Участников в VK: ${result.total}`);
        lines.push(`• Записей в базе: ${result.members}`);
        if (result.admins > 0) lines.push(`• Администраторов: ${result.admins}`);
        lines.push(`• Название беседы: ${titleChanged ? "обновлено" : "актуально"}`);
        lines.push(
          `• Владелец беседы: ${ownerChanged ? "определён и сохранён" : chat.ownerUserId ? `id${chat.ownerUserId}` : "не определён"}`,
        );
      } else if (result.simulated) {
        lines.push("🧪 Демо-режим: токен сообщества не задан, из VK ничего не подтянуто.");
        lines.push(`• Записей в базе: ${result.members}`);
      } else {
        lines.push(`⚠️ Не удалось получить состав беседы: ${result.error ?? "неизвестная ошибка"}`);
        lines.push(`• Записей в базе: ${result.members}`);
        lines.push("Проверьте, что бот добавлен в беседу и у сообщества есть права «Сообщения сообщества».");
      }

      /* ⭐ Звёздочка: права администратора беседы.
         ВК не даёт сообществу выдавать права (метод messages.setMemberRole
         требует токен пользователя) — бот пробует и сообщает результат честно. */
      if (result.ok) {
        const conversation = await fetchConversationMembers(client, peerId);
        const runner = conversation.find((item) => item.member_id === actor.userId);
        const community = conversation.find((item) => item.member_id < 0);

        if (runner?.is_admin) {
          lines.push("⭐ Звёздочка: у вас уже есть права администратора беседы.");
        } else {
          const star = await setChatMemberRole(client, peerId, actor.userId, "admin");
          if (star.ok) {
            lines.push("⭐ Звёздочка выдана: вы администратор беседы.");
          } else {
            lines.push(
              "⭐ Звёздочка не выдана: ВК не разрешает сообществу выдавать права администратора " +
                `(${star.error}). Назначьте себя вручную: откройте название беседы → участники → «Назадминстратором».`,
            );
          }
        }

        if (community?.is_admin) {
          lines.push("⭐ Сообщество: права администратора есть — бот может удалять сообщения и исключать.");
        } else {
          lines.push(
            "⚠️ Сообществу не выданы права администратора беседы — бот не сможет удалять сообщения и исключать участников. Назначьте сообществу права администратора: название беседы → участники → «Назадминстратором».",
          );
        }
      }

      if (newlyActivated) {
        lines.push("✅ Беседа подключена: теперь бот работает в ней — команды, мьюты, баны, статистика.");
      } else if (wasActivated) {
        lines.push("✅ Беседа уже была подключена — состав обновлён.");
      }

      await reply(client, cfg, peerId, lines.join("\n"), out);
      return out;
    }
    case "link": {
      const sub = (parts[0] ?? "").toLowerCase();
      const arg = parts.slice(1).join(" ").trim();
      const peerId = peerFromChatId(chat.chatId);
      const help = [
        "🔗 Команды связки:",
        `${cfg.commandPrefix}связка — создать связку и добавить эту беседу`,
        `${cfg.commandPrefix}связка добавить [id] — присоединить беседу`,
        `${cfg.commandPrefix}связка убрать [id] — убрать беседу из связки`,
        `${cfg.commandPrefix}связка список — беседы связки`,
        `${cfg.commandPrefix}связка новости <текст> — рассылка только в беседы связки`,
        `${cfg.commandPrefix}связка удалить — разобрать связку`,
      ].join("\n");

      const bundle = await getBundle();

      // Без подкоманды: связки нет — создаём и добавляем эту беседу; есть — показываем статус.
      if (!sub) {
        if (!bundle) {
          const created = await createBundle("Связка");
          await addChatToBundle(created.id, chat.chatId);
          await reply(
            client,
            cfg,
            peerId,
            `🔗 Связка создана: «${created.name}»\n` +
              `✅ Добавлена беседа «${chat.title}» (${chat.chatId})\n\n${help}`,
            out,
          );
          return out;
        }
        await reply(client, cfg, peerId, await renderBundleStatus(bundle.id, bundle.name, chat.chatId), out);
        return out;
      }

      if (!bundle && !["создать", "create", "сделать"].includes(sub)) {
        await reply(
          client,
          cfg,
          peerId,
          `ℹ️ Связки ещё нет. Создайте: ${cfg.commandPrefix}связка создать`,
          out,
        );
        return out;
      }

      switch (sub) {
        case "создать":
        case "create":
        case "сделать": {
          const created = await createBundle("Связка");
          const added = await addChatToBundle(created.id, chat.chatId);
          await reply(
            client,
            cfg,
            peerId,
            `🔗 Связка: «${created.name}»\n` +
              (added ? `✅ Беседа «${chat.title}» (${chat.chatId}) добавлена.` : `ℹ️ Беседа «${chat.title}» уже в связке.`) +
              `\nВсего бесед: ${await countBundleChats(created.id)}\n\n${help}`,
            out,
          );
          return out;
        }
        case "добавить":
        case "add":
        case "вступить": {
          const targetChatId = /^\d+$/.test(arg) ? Number(arg) : chat.chatId;
          let target = targetChatId === chat.chatId ? chat : await findChat(targetChatId);
          if (!target) {
            // Бот мог быть в беседе, но ещё не получал оттуда сообщений:
            // пробуем узнать её у VK и завести запись в базе.
            const settings = await fetchChatSettings(client, peerFromChatId(targetChatId));
            if (settings.title) {
              target = await ensureChat(targetChatId, settings.title, { activate: true });
              if (settings.ownerId) await patchChatOwner(targetChatId, settings.ownerId);
            }
          }
          if (!target) {
            await reply(
              client,
              cfg,
              peerId,
              `⚠️ Беседа ${targetChatId} не найдена: похоже, бот в ней не состоит. Добавьте бота в беседу — она появится в базе автоматически, и тогда её можно присоединить.`,
              out,
            );
            return out;
          }
          const added = await addChatToBundle(bundle!.id, target.chatId);
          await reply(
            client,
            cfg,
            peerId,
            added
              ? `🔗 «${target.title}» (${target.chatId}) добавлена в связку. Всего: ${await countBundleChats(bundle!.id)}`
              : `ℹ️ «${target.title}» уже в связке.`,
            out,
          );
          return out;
        }
        case "убрать":
        case "remove":
        case "кик": {
          const targetChatId = /^\d+$/.test(arg) ? Number(arg) : chat.chatId;
          const removed = await removeChatFromBundle(bundle!.id, targetChatId);
          await reply(
            client,
            cfg,
            peerId,
            removed
              ? `🔗 Беседа ${targetChatId} убрана из связки. Осталось: ${await countBundleChats(bundle!.id)}`
              : `ℹ️ Беседы ${targetChatId} не было в связке.`,
            out,
          );
          return out;
        }
        case "список":
        case "list":
        case "показать": {
          await reply(client, cfg, peerId, await renderBundleStatus(bundle!.id, bundle!.name, chat.chatId), out);
          return out;
        }
        case "новости":
        case "рассылка":
        case "news": {
          // Рассылка по связке — как и /новости, только для людей с глобальной ролью.
          if (!isBotOwner(cfg, actor.userId) && !(await getGlobalRole(actor.userId))) {
            await reply(
              client,
              cfg,
              peerId,
              `⛔ ${mention(actor.userId, actor.name)}, рассылка доступна только людям с глобальной ролью.`,
              out,
            );
            return out;
          }

          let newsText = arg;
          if (newsText.length === 0 && ctx.replyToText) newsText = ctx.replyToText;
          newsText = newsText.trim();
          if (!newsText) {
            await reply(
              client,
              cfg,
              peerId,
              `ℹ️ Использование: ${cfg.commandPrefix}связка новости <текст>.`,
              out,
            );
            return out;
          }

          const bundleChats = await listBundleChats(bundle!.id);
          if (bundleChats.length === 0) {
            await reply(client, cfg, peerId, "🔗 В связке пока нет бесед.", out);
            return out;
          }

          await broadcastNews({
            client,
            cfg,
            chat,
            text: newsText,
            actor,
            source: ctx.source,
            out,
            onlyChatIds: bundleChats.map((row) => row.chatId),
            scopeLabel: "беседам связки",
          });
          return out;
        }
        case "удалить":
        case "delete":
        case "убратьсвязку": {
          const count = await countBundleChats(bundle!.id);
          await deleteBundle();
          await reply(
            client,
            cfg,
            peerId,
            `🗑 Связка «${bundle!.name}» удалена (${count} ${pluralWord(count, "беседа", "беседы", "бесед")} вышло из состава).`,
            out,
          );
          return out;
        }
        default: {
          await reply(client, cfg, peerId, help, out);
          return out;
        }
      }
    }
    case "stats": {
      const stats = await getChatStats(chat.chatId);
      const text = [
        `📊 Статистика «${chat.title}»`,
        `• Участников в базе: ${stats.total}`,
        `• Мьютов активных: ${stats.muted}`,
        `• В чёрном списке: ${stats.banned}`,
        `• Предупреждений всего: ${stats.warns}`,
        `• Действий модерации: ${stats.actions}`,
      ].join("\n");
      await reply(client, cfg, peerId, text, out);
      return out;
    }
    case "settings": {
      const words = parseWordList(cfg.forbiddenWords);
      const text = [
        "⚙️ Настройки модерации:",
        `• Префикс команд: ${cfg.commandPrefix}`,
        `• Лимит варнов: ${cfg.warnLimit}`,
        `• Наказание за варны: ${cfg.warnAction} (${formatDuration(cfg.warnMuteSeconds)})`,
        `• Мьют по умолчанию: ${formatDuration(cfg.defaultMuteSeconds)}`,
        `• Автомодерация: ${cfg.autoModEnabled ? "включена" : "выключена"}${words.length ? `, слова: ${words.join(", ")}` : ""}`,
        `• Права на команды: ${cfg.allowAllUsers ? "все участники" : "только модераторы"}`,
        `• Подключение к VK: ${client.dryRun ? "демо-режим (без токена)" : "онлайн"}`,
      ].join("\n");
      await reply(client, cfg, peerId, text, out);
      return out;
    }
    case "help": {
      // Игровое меню: сетка кнопок «Уровень 0–6». Глобальные команды здесь не показываются.
      await replyRich(
        client,
        cfg,
        peerId,
        renderMenu(actorLevel, cfg.commandPrefix),
        out,
        buildMenuKeyboard({ selected: null, owner: actor.userId }),
      );
      return out;
    }
    case "games": {
      // Панель мини-игр: та же схема, что у /помощь — сообщение с кнопками,
      // которое редактируется при нажатии (см. lib/menu.ts).
      await replyRich(
        client,
        cfg,
        peerId,
        renderGamesMenu(),
        out,
        buildGamesKeyboard(),
      );
      return out;
    }
    case "vkid": {
      // Ссылка на профиль: своя или чужая (id, @упоминание, ссылка, ответ на сообщение).
      let view = { userId: actor.userId, name: actor.name, member: actorMember };
      if (parts.length > 0 || replyUserId) {
        const resolved = await resolveTargetWithReply(client, chat.chatId, parts, replyUserId);
        if (!resolved.target) {
          await reply(
            client,
            cfg,
            peerId,
            `⚠️ Не понял, чей id показать «${parts[0] ?? ""}». Укажите id, @упоминание или ответьте на сообщение.`,
            out,
          );
          return out;
        }
        view = resolved.target;
      }

      await reply(
        client,
        cfg,
        peerId,
        `VK ID ${mention(view.userId, view.name)}:\nhttps://vk.com/id${view.userId}`,
        out,
      );
      return out;
    }
    case "gnick": {
      const t = target as ModerationTarget;
      const nickValue = targetArgs.trim().slice(0, 32);
      if (!nickValue) {
        await reply(client, cfg, peerId, `ℹ️ Использование: ${cfg.commandPrefix}гник <id> <ник>. Снять: ${cfg.commandPrefix}гник <id> снять.`, out);
        return out;
      }
      const removing = ["снять","убрать","удалить","remove","clear","off"].includes(nickValue.toLowerCase());
      const finalNick = removing ? "" : nickValue;
      await db.update(members).set({ nick: finalNick }).where(eq(members.vkUserId, t.userId));
      const record: ActionRecord = {
        action: removing ? "nick_remove" : "nick_set",
        targetUserId: t.userId,
        targetName: t.name,
        reason: removing ? "ник снят глобально" : `глобальный ник «${finalNick}»`,
        durationSeconds: null,
        result: "applied",
        errorText: "",
        expiresAt: null,
      };
      await logAction(chat.chatId, record, actor.userId, actor.name, ctx.source);
      out.actions.push(record);
      await reply(client, cfg, peerId,
        removing
          ? `🧹 Глобальный ник снят с [id${t.userId}|${t.name}] во всех беседах.`
          : `✏️ [id${t.userId}|${t.name}] теперь известен под ником «${finalNick}» во всех беседах.`,
        out);
      return out;
    }
    case "gkick": {
      const t = target as ModerationTarget;
      const reason = targetArgs.trim();
      if (isBotOwner(cfg, t.userId)) {
        await reply(client, cfg, peerId, `⛔ Нельзя исключить владельца бота.`, out);
        return out;
      }
      const allChats = await db.select().from(chats).where(eq(chats.isActive, true));
      const gkickTargets = client.dryRun ? allChats.filter((row) => row.isDemo) : allChats.filter((row) => !row.isDemo);
      let kicked = 0, skipped = 0;
      const failed: string[] = [];
      for (const row of gkickTargets) {
        const owner = await getChatOwnerId(client, cfg, row.chatId);
        if (owner === t.userId) { skipped += 1; continue; }
        const result = await kickMember(client, row.chatId, t.userId);
        if (result.ok) {
          kicked += 1;
          await db.update(members).set({ isMember: false }).where(and(eq(members.chatId, row.chatId), eq(members.vkUserId, t.userId)));
        } else if (!result.simulated) {
          failed.push(`«${row.title}»`);
        }
        await new Promise((resolve) => setTimeout(resolve, 200));
      }
      const kRecord: ActionRecord = {
        action: "kick",
        targetUserId: t.userId,
        targetName: t.name,
        reason: `глобальный кик из ${kicked} бесед${reason ? ` · ${reason}` : ""}`,
        durationSeconds: null,
        result: failed.length > 0 && kicked === 0 ? "error" : client.dryRun ? "local" : "applied",
        errorText: failed.join("; ").slice(0, 250),
        expiresAt: null,
      };
      await logAction(chat.chatId, kRecord, actor.userId, actor.name, ctx.source);
      out.actions.push(kRecord);
      const lines = [`🌐 Глобальный кик [id${t.userId}|${t.name}]`];
      if (kicked > 0) lines.push(`✅ Исключён из бесед: ${kicked}`);
      if (skipped > 0) lines.push(`🛡 Пропущено (владелец беседы): ${skipped}`);
      if (failed.length > 0) lines.push(`⚠️ Ошибка в: ${failed.join(", ")}`);
      if (client.dryRun) lines.push("🧪 Демо-режим: в VK ничего не отправлялось.");
      if (reason) lines.push(`📝 Причина: ${reason}`);
      await reply(client, cfg, peerId, lines.join("\\n"), out);
      return out;
    }
    case "blocklist": {
      const blocked = await listBlockedChats();
      if (blocked.length === 0) {
        await reply(client, cfg, peerId, "✅ Заблокированных бесед нет.", out);
        return out;
      }
      const lines = ["🔒 ЗАБЛОКИРОВАННЫЕ БЕСЕДЫ", "━━━━━━━━━━━━━━━━━━"];
      blocked.forEach((row, index) => {
        lines.push(`${index + 1}. «${row.title}» (id ${row.chatId})`);
        lines.push(`   📅 ${row.blockedAt.toLocaleString("ru-RU")} · ${row.blockedByName || "—"}`);
        if (row.reason) lines.push(`   📝 ${row.reason}`);
      });
      lines.push("━━━━━━━━━━━━━━━━━━");
      lines.push(`Снять блокировку: ${cfg.commandPrefix}амнистиягруппы <id беседы>`);
      await reply(client, cfg, peerId, lines.join("\n"), out);
      return out;
    }
    case "unblockgroup": {
      const idStr = parts[0]?.replace(/\D/g, "") ?? "";
      if (!idStr) {
        await reply(client, cfg, peerId, `ℹ️ Использование: ${cfg.commandPrefix}амнистиягруппы <id беседы>. Список: ${cfg.commandPrefix}блокгруппы`, out);
        return out;
      }
      const targetChatId = Number(idStr);
      const removed = await unblockChats([targetChatId]);
      if (removed === 0) {
        await reply(client, cfg, peerId, `ℹ️ Беседа ${targetChatId} не была в блок-листе.`, out);
        return out;
      }
      const record: ActionRecord = {
        action: "chat_removed",
        targetUserId: null,
        targetName: `беседа ${targetChatId}`,
        reason: "снята блокировка (амнистиягруппы)",
        durationSeconds: null,
        result: "applied",
        errorText: "",
        expiresAt: null,
      };
      await logAction(chat.chatId, record, actor.userId, actor.name, ctx.source);
      out.actions.push(record);
      await reply(
        client,
        cfg,
        peerId,
        `✅ Беседа ${targetChatId} разблокирована. Бот снова работает в ней.`,
        out,
      );
      return out;
    }
    case "restore": {
      // /восстановить: запрос Генеральному Директору в личные сообщения, с кнопками Да/Нет.
      const blocked = await listBlockedChats();
      if (blocked.length === 0) {
        await reply(client, cfg, peerId, "✅ Заблокированных бесед нет — восстанавливать нечего.", out);
        return out;
      }
      const pending = await getPendingRestoreRequest();
      if (pending) {
        await reply(
          client,
          cfg,
          peerId,
          `⏳ Запрос уже отправлен и ждёт решения Генерального Директора (№${pending.id}).`,
          out,
        );
        return out;
      }
      if (!cfg.ownerId) {
        await reply(client, cfg, peerId, "⚠️ Получатель запросов не настроен.", out);
        return out;
      }

      const request = await createRestoreRequest({
        sourceChatId: chat.chatId,
        requesterId: actor.userId,
        requesterName: actor.name,
        chatIds: blocked.map((row) => row.chatId),
      });

      const restoreGroup = await fetchGroupInfo(client);
      const dmText = renderRestoreRequest({
        requesterId: actor.userId,
        requesterName: actor.name,
        groupName: restoreGroup?.name ?? "Uranium Manager",
        chats: blocked.map((row) => ({ chatId: row.chatId, title: row.title })),
      });

      let delivered = false;
      let deliveryError = "";
      if (client.dryRun) {
        deliveryError = "демо-режим: запрос в личные сообщения не отправлялся";
      } else {
        const sent = await sendText(client, cfg.ownerId, dmText.text, buildRestoreKeyboard(request.id), dmText.items);
        delivered = sent.ok;
        if (!sent.ok) deliveryError = sent.error;
      }

      const record: ActionRecord = {
        action: "restore_request",
        targetUserId: null,
        targetName: `запрос №${request.id} · ${blocked.length} бесед`,
        reason: `просит восстановить: ${actor.name}`,
        durationSeconds: null,
        result: delivered ? "applied" : client.dryRun ? "local" : "error",
        errorText: delivered ? "" : deliveryError,
        expiresAt: null,
      };
      await logAction(chat.chatId, record, actor.userId, actor.name, ctx.source);
      out.actions.push(record);

      if (delivered) {
        await reply(
          client,
          cfg,
          peerId,
          `✅ Запрос №${request.id} отправлен Генеральному Директору. Вердикт придёт в эту беседу.`,
          out,
        );
      } else if (client.dryRun) {
        await reply(client, cfg, peerId, `🧪 ${deliveryError}.\n✅ Запрос №${request.id} сформирован.`, out);
      } else {
        await reply(client, cfg, peerId, `⚠️ Не удалось отправить запрос: ${deliveryError}.`, out);
      }
      return out;
    }
    case "bug": {
      // Баг-репорт уходит разработчику в личные сообщения сообщества.
      let report = parts.join(" ").trim();
      if (!report && ctx.replyToText) report = ctx.replyToText.trim();
      if (!report) {
        await reply(
          client,
          cfg,
          peerId,
          `ℹ️ Использование: ${cfg.commandPrefix}баг <описание проблемы>. Можно ответом на сообщение с описанием.`,
          out,
        );
        return out;
      }

      const recipient = cfg.ownerId;
      if (!recipient) {
        await reply(client, cfg, peerId, "⚠️ Получатель баг-репортов не настроен.", out);
        return out;
      }

      const dm = [
        "🐞 НОВЫЙ БАГ-РЕПОРТ",
        "━━━━━━━━━━━━━━━━━━━━",
        `Из беседы: «${chat.title}» (id ${chat.chatId})`,
        `Отправил: ${mention(actor.userId, actor.name)} — id${actor.userId}`,
        "",
        report,
        "━━━━━━━━━━━━━━━━━━━━",
        new Date().toLocaleString("ru-RU"),
      ].join("\n");

      let delivered = false;
      let deliveryError = "";
      if (client.dryRun) {
        deliveryError = "в личные сообщения не отправлялось";
      } else {
        const sent = await sendText(client, recipient, dm);
        delivered = sent.ok;
        if (!sent.ok) deliveryError = sent.error;
      }

      const record: ActionRecord = {
        action: "bug",
        targetUserId: actor.userId,
        targetName: actor.name,
        reason: report.length > 90 ? `${report.slice(0, 90)}…` : report,
        durationSeconds: null,
        result: delivered ? "applied" : client.dryRun ? "local" : "error",
        errorText: delivered ? "" : deliveryError,
        expiresAt: null,
      };
      await logAction(chat.chatId, record, actor.userId, actor.name, ctx.source);
      out.actions.push(record);

      if (delivered) {
        await reply(client, cfg, peerId, "✅ Спасибо! Баг отправлен разработчику.", out);
      } else if (client.dryRun) {
        await reply(client, cfg, peerId, `🧪 Демо-режим: ${deliveryError}.\n✅ Спасибо! Баг принят.`, out);
      } else {
        await reply(
          client,
          cfg,
          peerId,
          `⚠️ Не удалось отправить баг: ${deliveryError}. Описание сохранено в журнале бота — отправьте позже.`,
          out,
        );
      }
      return out;
    }
    case "deletechat": {
      // /удаление [связка]: предупреждение в беседу, выход бота, чистка базы.
      const arg = (parts[0] ?? "").toLowerCase();
      const removeBundle = ["связка", "связку", "связки", "все", "всех", "bundle"].includes(arg);
      const removeCurrent = ["", "беседа", "беседу", "чат", "текущая", "current"].includes(arg);

      // Неизвестный аргумент — не удаляем молча, а показываем подсказку.
      if (!removeBundle && !removeCurrent) {
        await reply(
          client,
          cfg,
          peerId,
          [
            `ℹ️ Использование:`,
            `• ${cfg.commandPrefix}удаление — удалить эту беседу из бота (бот выйдет сам)`,
            `• ${cfg.commandPrefix}удаление связка — удалить все беседы связки`,
          ].join("\n"),
          out,
        );
        return out;
      }

      if (removeBundle && actorLevel < 5) {
        await reply(
          client,
          cfg,
          peerId,
          `⛔ Удаление связки требует уровень «${rankOfLevel(5).title}» (5), у вас — «${rankTitle(actorMember.role)}» (${actorLevel} ур.).`,
          out,
        );
        return out;
      }

      const group = await fetchGroupInfo(client);
      const groupName = group?.name ?? "Uranium Manager";
      const groupId = await getBotGroupId(client);

      const warning = [
        "━━━━━━━━━━━━━━━━━━━━",
        `⚠️WARNING: Ваша беседа была удалена ${mention(actor.userId, actor.name)} из списка бесед бота.`,
        `⛔${groupName} прекращает свою работу в вашей беседе до разблокировки.`,
        `Восстановить: ${cfg.commandPrefix}восстановить (из любой рабочей беседы)`,
        "━━━━━━━━━━━━━━━━━━━━",
      ].join("\n");

      const leaveOne = async (target: ChatRow): Promise<"left" | "failed" | "demo"> => {
        if (client.dryRun) return "demo";
        if (!groupId) return "failed";
        const left = await kickMember(client, target.chatId, -groupId);
        if (!left.ok) return "failed";
        await removeChatFromDb(target.chatId);
        return "left";
      };

      if (!removeBundle) {
        // Беседа попадает в блок-лист: бот не вернётся в неё без /восстановить.
        if (!client.dryRun) {
          await blockChat({
            chatId: chat.chatId,
            title: chat.title,
            reason: "удалена командой /удаление",
            blockedBy: actor.userId,
            blockedByName: actor.name,
          });
        }
        await sendRemovalWarning(client, peerId, warning, out);
        const outcome = await leaveOne(chat);

        if (outcome === "left") {
          const record: ActionRecord = {
            action: "chat_removed",
            targetUserId: null,
            targetName: `беседа ${chat.chatId} «${chat.title}»`,
            reason: "удалена из списка бота, бот вышел",
            durationSeconds: null,
            result: "applied",
            errorText: "",
            expiresAt: null,
          };
          await logAction(chat.chatId, record, actor.userId, actor.name, ctx.source);
          out.actions.push(record);
        } else if (outcome === "demo") {
          out.replies.push("🧪 Демо-режим: бот не покидал беседу и записи не удалял.");
        } else {
          await reply(
            client,
            cfg,
            peerId,
            groupId
              ? "⚠️ Не удалось покинуть беседу — ошибка ВК. Беседа осталась в списке бота, попробуйте позже."
              : "⚠️ Не удалось определить id сообщества, бот не смог выйти. Беседа осталась в списке бота.",
            out,
          );
        }
        return out;
      }

      const bundle = await getBundle();
      if (!bundle) {
        await reply(client, cfg, peerId, `ℹ️ Связки нет — удалять нечего.`, out);
        return out;
      }
      const bundleChats = await listBundleChats(bundle.id);
      if (bundleChats.length === 0) {
        await reply(client, cfg, peerId, `ℹ️ В связке «${bundle.name}» нет бесед.`, out);
        return out;
      }

      // 1. Блокируем каждую беседу связки и шлём предупреждение.
      for (const row of bundleChats) {
        if (!client.dryRun) {
          await blockChat({
            chatId: row.chatId,
            title: row.title,
            reason: `связка «${bundle.name}» удалена командой /удаление`,
            blockedBy: actor.userId,
            blockedByName: actor.name,
          });
        }
        await sendRemovalWarning(client, peerFromChatId(row.chatId), warning, out);
        await new Promise((resolve) => setTimeout(resolve, 200));
      }

      // 2. Сводка в текущую беседу (до выхода из неё).
      const summary = [
        `🧹 Связка «${bundle.name}» удалена из бота`,
        `• Бесед в связке: ${bundleChats.length}`,
        client.dryRun
          ? "🧪 Демо-режим: бот не покидал беседы, записи не удалял."
          : groupId
            ? `• Бот выходит из бесед…`
            : "⚠️ Не удалось определить id сообщества.",
      ].join("\n");
      await reply(client, cfg, peerId, summary, out);

      // 3. Выход из каждой беседы связки и чистка базы.
      let left = 0;
      const failed: string[] = [];
      for (const row of bundleChats) {
        const outcome = await leaveOne(row);
        if (outcome === "left") left += 1;
        else if (outcome === "failed") failed.push(`«${row.title}»`);
        await new Promise((resolve) => setTimeout(resolve, 250));
      }
      // В демо-режиме ничего не трогаем: связка и беседы остаются как были.
      if (!client.dryRun) await deleteBundle();

      const record: ActionRecord = {
        action: "chat_removed",
        targetUserId: null,
        targetName: `связка «${bundle.name}» (${bundleChats.length} бесед)`,
        reason: client.dryRun
          ? "демо-режим: только имитация"
          : `бот вышел из ${left} из ${bundleChats.length}${failed.length ? `, не вышло: ${failed.join(", ")}` : ""}`,
        durationSeconds: null,
        result: client.dryRun ? "local" : failed.length > 0 && left === 0 ? "error" : "applied",
        errorText: failed.join("; ").slice(0, 250),
        expiresAt: null,
      };
      await logAction(chat.chatId, record, actor.userId, actor.name, ctx.source);
      out.actions.push(record);
      return out;
    }
    case "ping": {
      await reply(client, cfg, peerId, "🏓 Понг! Бот на связи.", out);
      return out;
    }
    default: {
      await reply(client, cfg, peerId, "Команда не реализована.", out);
      return out;
    }
  }

}

function renderPurgeReport(
  target: ModerationTarget,
  results: PurgeChatResult[],
  reason: string,
): string {
  const by = (status: PurgeStatus) => results.filter((row) => row.status === status);
  const titles = (rows: PurgeChatResult[]) =>
    rows
      .slice(0, 8)
      .map((row) => `«${row.title}»`)
      .join(", ") + (rows.length > 8 ? ` и ещё ${rows.length - 8}` : "");

  const kicked = by("kicked");
  const absent = by("not_in_chat");
  const noRights = by("no_rights");
  const owners = by("protected");
  const simulated = by("simulated");

  const lines = [`🧹 Глобальная чистка (/гбанпл): ${mention(target.userId, target.name)}`];
  if (results.length === 0) lines.push("Бесед, где есть бот, не найдено.");
  if (kicked.length) lines.push(`✅ Исключён из бесед: ${kicked.length} — ${titles(kicked)}`);
  if (absent.length) lines.push(`ℹ️ Не состоял в беседах: ${absent.length}`);
  if (noRights.length) {
    lines.push(
      `⚠️ Не хватило прав: ${noRights.length} — ${titles(noRights)}. Бот молча игнорирует его сообщения там.`,
    );
  }
  if (owners.length) {
    lines.push(
      `🛡 Он владелец беседы (исключить нельзя): ${owners.length} — ${titles(owners)}. Бот игнорирует его сообщения там.`,
    );
  }
  if (simulated.length) {
    lines.push(`🧪 Демо-режим, в VK не отправлялось: ${simulated.length} — ${titles(simulated)}`);
  }
  if (reason) lines.push(`Причина: ${reason}`);
  lines.push("Снять блокировку: /амнистия");
  return lines.join("\n");
}

/** /гбанпл: исключить из всех бесед бота; где не хватает прав — игнорировать сообщения. */
async function applyGlobalPurge(
  client: VkClient,
  cfg: ModerationConfig,
  chat: ChatRow,
  target: ModerationTarget,
  reason: string,
  actor: Actor,
  source: Source,
  out: EngineResult,
): Promise<void> {
  await setPurge({
    userId: target.userId,
    displayName: target.name,
    reason,
    issuedBy: actor.userId > 0 ? actor.userId : null,
    issuedByName: actor.name,
  });

  const results = await purgeFromAllChats({
    client,
    userId: target.userId,
    isProtectedInChat: async (chatId) => (await getChatOwnerId(client, cfg, chatId)) === target.userId,
  });

  const kickedChatIds = results.filter((row) => row.status === "kicked").map((row) => row.chatId);
  if (kickedChatIds.length > 0) {
    await db
      .update(members)
      .set({ isMember: false })
      .where(and(eq(members.vkUserId, target.userId), inArray(members.chatId, kickedChatIds)));
  }

  const count = (status: PurgeStatus) => results.filter((row) => row.status === status).length;
  const summary = `исключён: ${count("kicked")}, нет прав: ${count("no_rights")}, владелец беседы: ${count("protected")}`;

  const record: ActionRecord = {
    action: "gpurge",
    targetUserId: target.userId,
    targetName: target.name,
    reason: [reason, summary].filter(Boolean).join(" — "),
    durationSeconds: null,
    result: client.dryRun ? "local" : "applied",
    errorText: "",
    expiresAt: null,
  };
  await logAction(chat.chatId, record, actor.userId, actor.name, source);
  out.actions.push(record);

  await reply(
    client,
    cfg,
    peerFromChatId(chat.chatId),
    renderPurgeReport(target, results, reason),
    out,
  );
}

/** /амнистия: снимает гбан, гбанпл и блокировки в беседах. */
async function applyAmnesty(
  client: VkClient,
  cfg: ModerationConfig,
  chat: ChatRow,
  target: ModerationTarget,
  actor: Actor,
  source: Source,
  out: EngineResult,
): Promise<void> {
  const hadGlobalBan = await removeGlobalBan(target.userId);
  const hadPurge = await removePurge(target.userId);
  const lifted = await db
    .update(members)
    .set({ isBanned: false, banUntil: null, banReason: "" })
    .where(and(eq(members.vkUserId, target.userId), eq(members.isBanned, true)))
    .returning({ chatId: members.chatId });

  const summary = [
    `гбан: ${hadGlobalBan ? "снят" : "не было"}`,
    `гбанпл: ${hadPurge ? "снят" : "не было"}`,
    `в беседах: ${lifted.length > 0 ? `снято ${lifted.length}` : "не было"}`,
  ].join(", ");

  const record: ActionRecord = {
    action: "amnesty",
    targetUserId: target.userId,
    targetName: target.name,
    reason: summary,
    durationSeconds: null,
    result: hadGlobalBan || hadPurge || lifted.length > 0 ? "applied" : "local",
    errorText: "",
    expiresAt: null,
  };
  await logAction(chat.chatId, record, actor.userId, actor.name, source);
  out.actions.push(record);

  const lines = [
    `🕊 Амнистия: ${mention(target.userId, target.name)}`,
    `• Глобальная блокировка (гбан): ${hadGlobalBan ? "снята ✅" : "не было"}`,
    `• Глобальная чистка (гбанпл): ${hadPurge ? "снята ✅" : "не было"}`,
    `• Блокировки в беседах: ${lifted.length > 0 ? `снято ${lifted.length} ✅` : "не было"}`,
  ];
  if (hadPurge) {
    lines.push("ℹ️ Бот остаётся в беседах — после разблокировки он снова заработает.");
  }

  await reply(client, cfg, peerFromChatId(chat.chatId), lines.join("\n"), out);
}

/** Выдача уровня прав с проверкой всех ограничений. */
async function grantRank(params: {
  client: VkClient;
  cfg: ModerationConfig;
  chat: ChatRow;
  target: ModerationTarget;
  level: number;
  actor: Actor;
  actorMember: MemberRow;
  peerId: number;
  source: Source;
  out: EngineResult;
}): Promise<void> {
  const { client, cfg, chat, target, level, actor, actorMember, peerId, source, out } = params;
  const rank = rankOfLevel(level);
  const actorLevel = await levelOf(actorMember, cfg);
  const targetLevel = await levelOf(target.member, cfg);

  const refuse = async (text: string) => reply(client, cfg, peerId, text, out);

  if (level >= 6) {
    await refuse(
      "⛔ 6-й уровень «Владелец беседы» командами не выдаётся — его получает только настоящий владелец сообщества ВК.",
    );
    return;
  }
  if (targetLevel >= 6) {
    await refuse(`⛔ Нельзя изменить ранг владельца беседы ${mention(target.userId, target.name)}.`);
    return;
  }
  if (targetLevel === level) {
    await refuse(`ℹ️ ${mention(target.userId, target.name)} уже имеет ранг «${rank.title}».`);
    return;
  }

  const need = requiredLevelToGrant(level);
  if (actorLevel < need) {
    await refuse(
      `⛔ Чтобы выдать «${rank.title}» (${level} ур.), нужен уровень «${rankOfLevel(need).title}» (${need}), ` +
        `у вас — «${rankOfLevel(actorLevel).title}» (${actorLevel} ур.).`,
    );
    return;
  }
  if (targetLevel >= actorLevel) {
    await refuse(
      `⛔ Нельзя выдать ранг равному или выше стоящему: ${mention(target.userId, target.name)} — ` +
        `«${rankTitle(target.member.role)}» (${targetLevel} ур.), у вас — ${actorLevel} ур.`,
    );
    return;
  }

  await patchMember(chat.chatId, target.userId, { role: rank.key });

  const record: ActionRecord = {
    action: "rank_grant",
    targetUserId: target.userId,
    targetName: target.name,
    reason: `ранг «${rank.title}» (${level} ур.)`,
    durationSeconds: null,
    result: "applied",
    errorText: "",
    expiresAt: null,
  };
  await logAction(chat.chatId, record, actor.userId, actor.name, source);
  out.actions.push(record);

  await reply(
    client,
    cfg,
    peerId,
    `🎖 ${mention(target.userId, target.name)} получает ранг «${rank.title}» — ${level} уровень.`,
    out,
  );
}

/** Отделяет длительность от причины: "2ч флуд" → { 7200, "флуд" }. */
function splitDuration(argsText: string, defaultSeconds: number): { durationSeconds: number; reason: string } {
  const parts = argsText.split(/\s+/).filter(Boolean);
  if (parts.length === 0) return { durationSeconds: defaultSeconds, reason: "" };

  const candidate = parts[0].replace(/^(на|время|вр|на\s*)$/i, "");
  const isDurationLike =
    /^(навсегда|вечно|perm|inf|0)$/i.test(candidate) ||
    /^\d+(\.\d+)?\s*(с|сек|sec|м|мин|min|ч|час|h|д|день|дн|d|нед|неделю|w)?$/i.test(candidate);

  if (isDurationLike) {
    const parsed = parseDurationSafe(candidate);
    if (parsed !== null) {
      return { durationSeconds: parsed, reason: parts.slice(1).join(" ") };
    }
  }
  return { durationSeconds: defaultSeconds, reason: argsText };
}

function parseDurationSafe(input: string): number | null {
  const value = input.trim().toLowerCase();
  if (!value) return null;
  if (["навсегда", "вечно", "perm", "inf"].includes(value)) return 0;
  if (/^\d+$/.test(value)) return Number(value) * 60;
  const matches = [...value.matchAll(/(\d+)\s*(с|сек|sec|м|мин|min|ч|час|h|д|день|дн|d|нед|неделю|w)/g)];
  if (matches.length === 0) return null;
  const units: Record<string, number> = {
    с: 1, сек: 1, sec: 1, м: 60, мин: 60, min: 60, ч: 3600, час: 3600, h: 3600,
    д: 86400, день: 86400, дн: 86400, d: 86400, нед: 604800, неделю: 604800, w: 604800,
  };
  let total = 0;
  for (const match of matches) {
    total += Number(match[1]) * (units[match[2]] ?? 0);
  }
  return total > 0 ? total : 0;
}

export async function getChatStats(chatId: number) {
  const [memberStats] = await db
    .select({
      total: sql<number>`count(*)::int`,
      muted: sql<number>`count(*) filter (where ${members.muteUntil} is not null and ${members.muteUntil} > now())::int`,
      banned: sql<number>`count(*) filter (where ${members.isBanned} = true)::int`,
      warns: sql<number>`coalesce(sum(${members.warns}), 0)::int`,
    })
    .from(members)
    .where(eq(members.chatId, chatId));

  const [actionStats] = await db
    .select({ actions: sql<number>`count(*)::int` })
    .from(modActions)
    .where(eq(modActions.chatId, chatId));

  return {
    total: memberStats?.total ?? 0,
    muted: memberStats?.muted ?? 0,
    banned: memberStats?.banned ?? 0,
    warns: memberStats?.warns ?? 0,
    actions: actionStats?.actions ?? 0,
  };
}

/** Действие из веб-панели. */
export async function runDashboardAction(params: {
  chatId: number;
  action: CommandName | "unmute";
  targetRef: string;
  reason?: string;
  durationSeconds?: number | null;
  dryRun?: boolean;
}): Promise<EngineResult> {
  const cfg = await getConfig();
  const client = createVkClient({
    token: cfg.resolvedToken,
    apiVersion: cfg.apiVersion,
    dryRun: params.dryRun ?? !cfg.hasToken,
  });
  const out = emptyResult(client.dryRun);
  const chat = await ensureChat(params.chatId, undefined, { activate: true });
  const actor: Actor = { userId: 0, name: "Панель управления" };

  const resolved = await resolveTarget(client, params.chatId, params.targetRef, "");
  if (!resolved.target) {
    out.replies.push(`⚠️ Не удалось найти участника «${params.targetRef}».`);
    return out;
  }

  const target = resolved.target;
  const seconds = params.durationSeconds ?? null;

  // Владелец бота защищён от любых наказаний — в том числе из панели.
  if (TARGET_COMMANDS.has(params.action) && isBotOwner(cfg, target.userId)) {
    out.replies.push(`⛔ ${target.name} — владелец бота. Ему нельзя выдать наказание.`);
    return out;
  }

  // Владельца беседы нельзя исключить из неё (бан тоже исключает).
  if (params.action === "kick" || params.action === "ban") {
    const protection = await targetIsProtected(client, cfg, params.chatId, target.userId);
    if (protection === "chat-owner") {
      out.replies.push(`⛔ ${target.name} — владелец этой беседы, исключить его нельзя.`);
      return out;
    }
  }

  switch (params.action) {
    case "kick":
      await applyKick(client, cfg, chat, target, params.reason ?? "", actor, "dashboard", out);
      break;
    case "mute":
      await applyMute(client, cfg, chat, target, seconds ?? cfg.defaultMuteSeconds, params.reason ?? "", actor, "dashboard", out);
      break;
    case "unmute":
      await applyUnmute(client, cfg, chat, target, actor, "dashboard", out);
      break;
    case "warn":
      await applyWarn(client, cfg, chat, target, params.reason ?? "", actor, "dashboard", out);
      break;
    case "unwarn":
      await applyUnwarn(client, cfg, chat, target, true, actor, "dashboard", out);
      break;
    case "ban":
      await applyBan(client, cfg, chat, target, seconds ?? 0, params.reason ?? "", actor, "dashboard", out);
      break;
    case "unban":
      await applyUnban(client, cfg, chat, target, actor, "dashboard", out);
      break;
    case "banall": {
      await setGlobalBan({
        userId: target.userId,
        displayName: target.name,
        reason: params.reason ?? "",
        bannedBy: actor.userId,
        bannedByName: actor.name,
        seconds: seconds ?? 0,
      });
      const record: ActionRecord = {
        action: "banall",
        targetUserId: target.userId,
        targetName: target.name,
        reason: params.reason ?? "",
        durationSeconds: seconds ?? 0,
        result: "applied",
        errorText: "",
        expiresAt: seconds && seconds > 0 ? new Date(Date.now() + seconds * 1000) : null,
      };
      await logAction(params.chatId, record, actor.userId, actor.name, "dashboard");
      out.actions.push(record);
      out.replies.push(
        `🌐 ${target.name} получает блокировку во всех беседах${seconds ? ` на ${formatDuration(seconds)}` : " навсегда"}.`,
      );
      if ((await targetIsProtected(client, cfg, params.chatId, target.userId)) === "chat-owner") {
        out.replies.push(
          `ℹ️ ${target.name} — владелец этой беседы: блокировка записана, но исключить его отсюда нельзя.`,
        );
      } else {
        await applyBan(client, cfg, chat, target, seconds ?? 0, params.reason ?? "", actor, "dashboard", out);
      }
      break;
    }
    case "gpurge": {
      await applyGlobalPurge(client, cfg, chat, target, params.reason ?? "", actor, "dashboard", out);
      break;
    }
    case "amnesty": {
      await applyAmnesty(client, cfg, chat, target, actor, "dashboard", out);
      break;
    }
    case "unbanall": {
      const removed = await removeGlobalBan(target.userId);
      const record: ActionRecord = {
        action: "unbanall",
        targetUserId: target.userId,
        targetName: target.name,
        reason: "снята блокировка во всех беседах",
        durationSeconds: null,
        result: removed ? "applied" : "local",
        errorText: "",
        expiresAt: null,
      };
      await logAction(params.chatId, record, actor.userId, actor.name, "dashboard");
      out.actions.push(record);
      out.replies.push(
        removed
          ? `🌐 Снята блокировка во всех беседах с ${target.name}.`
          : `ℹ️ У ${target.name} не было глобальной блокировки.`,
      );
      break;
    }
    case "grantmod":
    case "grantsmod":
    case "moderator":
    case "grantsadmin":
    case "granthead": {
      const level =
        params.action === "grantmod"
          ? 1
          : params.action === "grantsmod"
            ? 2
            : params.action === "moderator"
              ? 3
              : params.action === "grantsadmin"
                ? 4
                : 5;
      // Панель действует с полными правами (от владельца бота).
      const panelActor = { ...target.member, vkUserId: cfg.ownerId || 0, role: "group_owner" } as MemberRow;
      await grantRank({
        client,
        cfg,
        chat,
        target,
        level,
        actor,
        actorMember: panelActor,
        peerId: peerFromChatId(params.chatId),
        source: "dashboard",
        out,
      });
      break;
    }
    case "unmoderator": {
      if ((await levelOf(target.member, cfg)) >= 6) {
        out.replies.push("⛔ Нельзя снять ранг с владельца беседы.");
        break;
      }
      await patchMember(params.chatId, target.userId, { role: "member" });
      const record: ActionRecord = {
        action: "rank_revoke",
        targetUserId: target.userId,
        targetName: target.name,
        reason: "снят ранг (панель)",
        durationSeconds: null,
        result: "applied",
        errorText: "",
        expiresAt: null,
      };
      await logAction(params.chatId, record, actor.userId, actor.name, "dashboard");
      out.actions.push(record);
      out.replies.push(`🎖 ${target.name} понижен до «Участник» (0 ур.).`);
      break;
    }
    case "maindeputy":
    case "deputy":
    case "tester": {
      // Глобальную роль из панели выдаёт владелец бота (Генеральный Директор).
      const roleKey: GlobalRoleKey =
        params.action === "maindeputy"
          ? "main_deputy"
          : params.action === "deputy"
            ? "deputy"
            : "tester";
      if (isBotOwner(cfg, target.userId)) {
        out.replies.push("⛔ Генеральный Директор только один — у него роль уже есть.");
        break;
      }
      await setGlobalRole({
        userId: target.userId,
        role: roleKey,
        grantedBy: cfg.ownerId || null,
        grantedByName: actor.name,
      });
      const grantRecord: ActionRecord = {
        action: "global_role_grant",
        targetUserId: target.userId,
        targetName: target.name,
        reason: globalRoleMeta(roleKey)?.title ?? roleKey,
        durationSeconds: null,
        result: "applied",
        errorText: "",
        expiresAt: null,
      };
      await logAction(params.chatId, grantRecord, cfg.ownerId || null, actor.name, "dashboard");
      out.actions.push(grantRecord);
      out.replies.push(
        `🌍 ${target.name} получает глобальную роль «${globalRoleMeta(roleKey)?.title ?? roleKey}».`,
      );
      break;
    }
    case "removeglobalrole": {
      if (isBotOwner(cfg, target.userId)) {
        out.replies.push("⛔ Роль Генерального Директора снять нельзя.");
        break;
      }
      const removedRole = await removeGlobalRole(target.userId);
      const revokeRecord: ActionRecord = {
        action: "global_role_revoke",
        targetUserId: target.userId,
        targetName: target.name,
        reason: removedRole ? `снята роль «${globalRoleMeta(removedRole.role)?.title ?? removedRole.role}»` : "роли не было",
        durationSeconds: null,
        result: removedRole ? "applied" : "local",
        errorText: "",
        expiresAt: null,
      };
      await logAction(params.chatId, revokeRecord, cfg.ownerId || null, actor.name, "dashboard");
      out.actions.push(revokeRecord);
      out.replies.push(
        removedRole ? `🌍 Снята глобальная роль с ${target.name}.` : `ℹ️ У ${target.name} не было глобальной роли.`,
      );
      break;
    }
    default:
      out.replies.push("Неизвестное действие.");
  }

  if (client.dryRun) {
    out.replies.push("ℹ️ Демо-режим: токен сообщества не задан, действие сохранено в базе, но в VK не отправлено.");
  }

  return out;
}

/** Снимает истёкшие мьюты и баны (вызывается кроном или вручную). */
export async function expireSanctions(): Promise<{ mutes: number; bans: number }> {
  const cfg = await getConfig();
  const client = createVkClient({ token: cfg.resolvedToken, apiVersion: cfg.apiVersion });

  const expiredMutes = await db
    .update(members)
    .set({ muteUntil: null, muteReason: "" })
    .where(and(sql`${members.muteUntil} is not null`, sql`${members.muteUntil} <= now()`))
    .returning();

  const expiredBans = await db
    .update(members)
    .set({ isBanned: false, banUntil: null, banReason: "" })
    .where(and(eq(members.isBanned, true), sql`${members.banUntil} is not null`, sql`${members.banUntil} <= now()`))
    .returning();

  for (const row of expiredMutes) {
    await logAction(
      row.chatId,
      {
        action: "unmute",
        targetUserId: row.vkUserId,
        targetName: row.displayName,
        reason: "срок мьюта истёк",
        durationSeconds: null,
        result: "applied",
        errorText: "",
        expiresAt: null,
      },
      0,
      "Планировщик",
      "cron",
    );
    if (cfg.notifyOnAction) {
      await sendText(client, peerFromChatId(row.chatId), `🔊 Мьют ${mention(row.vkUserId, row.displayName)} истёк.`);
    }
  }

  for (const row of expiredBans) {
    await logAction(
      row.chatId,
      {
        action: "unban",
        targetUserId: row.vkUserId,
        targetName: row.displayName,
        reason: "срок бана истёк",
        durationSeconds: null,
        result: "applied",
        errorText: "",
        expiresAt: null,
      },
      0,
      "Планировщик",
      "cron",
    );
    if (cfg.notifyOnAction) {
      await sendText(client, peerFromChatId(row.chatId), `✅ Бан ${mention(row.vkUserId, row.displayName)} истёк.`);
    }
  }

  return { mutes: expiredMutes.length, bans: expiredBans.length };
}
