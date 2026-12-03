/**
 * Минимальный клиент VK API, который нужен боту модератора.
 *
 * Поддерживает "dry-run" режим: если токен сообщества не задан (или запрос
 * выполняется из симулятора), методы не ходят в сеть, а возвращают
 * `simulated: true`. Благодаря этому вся логика модерации (варны, муты,
 * баны, исключения) работает и в демо-режиме, и с живым сообществом.
 */

import type { FormatItem } from "@/lib/format";

export const PEER_OFFSET = 2000000000;

export type VkClient = {
  token: string;
  apiVersion: string;
  dryRun: boolean;
};

export type VkOk<T> = { ok: true; data: T };
export type VkFail = { ok: false; simulated: boolean; error: string };
export type VkResult<T> = VkOk<T> | VkFail;

const API_URL = "https://api.vk.com/method/";
const REQUEST_TIMEOUT_MS = 12000;

export function createVkClient(options: {
  token: string;
  apiVersion: string;
  dryRun?: boolean;
}): VkClient {
  return {
    token: options.token,
    apiVersion: options.apiVersion,
    dryRun: options.dryRun ?? !options.token,
  };
}

export function chatIdFromPeer(peerId: number): number {
  return peerId - PEER_OFFSET;
}

export function peerFromChatId(chatId: number): number {
  return PEER_OFFSET + chatId;
}

/** Упоминание вида [id123|Имя] — VK сам отрисует его кликабельным. */
export function mention(userId: number, name: string): string {
  return `[id${userId}|${name}]`;
}

async function call<T>(client: VkClient, method: string, params: Record<string, unknown>): Promise<VkResult<T>> {
  if (client.dryRun || !client.token) {
    return { ok: false, simulated: true, error: "dry-run" };
  }

  const body = new URLSearchParams();
  for (const [key, value] of Object.entries(params)) {
    if (value === undefined || value === null) continue;
    body.set(key, String(value));
  }
  body.set("access_token", client.token);
  body.set("v", client.apiVersion);

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS);

  try {
    const response = await fetch(`${API_URL}${method}`, {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body,
      signal: controller.signal,
      cache: "no-store",
    });
    const json = (await response.json()) as { response?: T; error?: { error_code: number; error_msg: string } };
    if (json.error) {
      return { ok: false, simulated: false, error: `${json.error.error_code}: ${json.error.error_msg}` };
    }
    return { ok: true, data: json.response as T };
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    return { ok: false, simulated: false, error: message };
  } finally {
    clearTimeout(timer);
  }
}

/** Кнопка inline-клавиатуры ВК (callback — нажатие приходит событием message_event). */
export type VkButton = {
  action: { type: "callback"; label: string; payload: string };
  color?: "primary" | "secondary" | "positive" | "negative";
};

export type VkKeyboard = { inline: true; buttons: VkButton[][] };

/** Отправить сообщение в беседу (при необходимости — с inline-клавиатурой). */
export async function sendText(
  client: VkClient,
  peerId: number,
  text: string,
  keyboard?: VkKeyboard,
  format?: FormatItem[],
): Promise<VkResult<number>> {
  return call<number>(client, "messages.send", {
    peer_id: peerId,
    message: text,
    random_id: Math.floor(Math.random() * 2_000_000_000),
    keyboard: keyboard ? JSON.stringify(keyboard) : undefined,
    format_data: formatParam(format),
  });
}

/** format_data для messages.send / messages.edit: жирный и курсив. */
function formatParam(format?: FormatItem[]): string | undefined {
  return format && format.length > 0 ? JSON.stringify({ version: 1, items: format }) : undefined;
}

/**
 * Отправить сообщение и узнать его conversation_message_id.
 * Нужно, чтобы позже удалить именно это сообщение (/чисткановости).
 * Для бесед VK отдаёт id только при отправке через peer_ids.
 */
export async function sendTextWithId(
  client: VkClient,
  peerId: number,
  text: string,
  format?: FormatItem[],
): Promise<VkResult<{ conversationMessageId: number | null }>> {
  const result = await call<
    {
      peer_id: number;
      message_id?: number;
      conversation_message_id?: number;
      error?: { code: number; description?: string };
    }[]
  >(client, "messages.send", {
    peer_ids: peerId,
    message: text,
    random_id: Math.floor(Math.random() * 2_000_000_000),
    format_data: formatParam(format),
  });
  if (!result.ok) return result;

  const item = Array.isArray(result.data) ? result.data[0] : undefined;
  if (!item) return { ok: false, simulated: false, error: "VK вернул пустой ответ" };
  if (item.error) {
    return { ok: false, simulated: false, error: `${item.error.code}: ${item.error.description ?? "ошибка отправки"}` };
  }
  return { ok: true, data: { conversationMessageId: item.conversation_message_id ?? null } };
}

/**
 * Изменить сообщение бота (так «листается» меню). Если keyboard не передан,
 * клавиатура убирается.
 */
export async function editMessage(
  client: VkClient,
  peerId: number,
  conversationMessageId: number,
  text: string,
  keyboard?: VkKeyboard,
  format?: FormatItem[],
): Promise<VkResult<unknown>> {
  // Если format_data не передать, ВК снимет жирный шрифт с отредактированного сообщения.
  return call<unknown>(client, "messages.edit", {
    peer_id: peerId,
    conversation_message_id: conversationMessageId,
    message: text,
    keyboard: JSON.stringify(keyboard ?? { inline: true, buttons: [] }),
    format_data: formatParam(format),
    dont_parse_links: 1,
  });
}

/**
 * Ответ на нажатие callback-кнопки. Без него у нажавшего «крутится» загрузка.
 * snackbar — короткая всплывающая подсказка только для нажавшего.
 */
export async function answerMenuEvent(
  client: VkClient,
  params: { eventId: string; userId: number; peerId: number; snackbar?: string },
): Promise<VkResult<unknown>> {
  return call<unknown>(client, "messages.sendMessageEventAnswer", {
    event_id: params.eventId,
    user_id: params.userId,
    peer_id: params.peerId,
    event_data: params.snackbar
      ? JSON.stringify({ type: "show_snackbar", text: params.snackbar.slice(0, 90) })
      : undefined,
  });
}

/**
 * Включает в Bots Long Poll событие message_event (нажатия callback-кнопок),
 * не трогая остальные события. Без него кнопки меню не будут реагировать.
 */
export async function ensureMessageEvents(
  client: VkClient,
  groupId: number,
): Promise<{ ok: boolean; changed: boolean; error?: string }> {
  const current = await call<{ events?: Record<string, number> }>(client, "groups.getLongPollSettings", {
    group_id: groupId,
  });
  if (!current.ok) return { ok: false, changed: false, error: current.error };

  const events = current.data?.events ?? {};
  if (events.message_event === 1) return { ok: true, changed: false };

  const params: Record<string, unknown> = { group_id: groupId, enabled: 1, api_version: client.apiVersion };
  for (const [key, value] of Object.entries(events)) params[key] = value;
  params.message_event = 1;

  const result = await call<number>(client, "groups.setLongPollSettings", params);
  if (!result.ok) return { ok: false, changed: false, error: result.error };
  return { ok: true, changed: true };
}

/** Исключить участника из беседы. */
export async function kickMember(
  client: VkClient,
  chatId: number,
  memberId: number,
): Promise<VkResult<unknown>> {
  return call<unknown>(client, "messages.removeChatUser", {
    chat_id: chatId,
    member_id: memberId,
  });
}

/** Вернуть участника в беседу (защита владельца бота от исключения). */
export async function addChatUser(
  client: VkClient,
  peerId: number,
  memberId: number,
): Promise<VkResult<unknown>> {
  return call<unknown>(client, "messages.addChatUser", {
    peer_id: peerId,
    member_id: memberId,
  });
}

/**
 * Свойства беседы: владелец (chat_settings.owner_id) и название.
 * Владельца беседы бот никогда не исключает.
 */
export async function fetchChatSettings(
  client: VkClient,
  peerId: number,
): Promise<{ ownerId: number | null; title: string | null }> {
  if (client.dryRun) return { ownerId: null, title: null };
  const result = await call<{
    items?: {
      peer?: { type?: string };
      chat_settings?: { owner_id?: number; admin_ids?: number[]; title?: string };
    }[];
  }>(client, "messages.getConversationsById", { peer_ids: peerId, fields: "" });

  if (!result.ok) return { ownerId: null, title: null };
  const item = result.data?.items?.[0];
  if (!item) return { ownerId: null, title: null };

  const settings = item.chat_settings;
  if (!settings) return { ownerId: null, title: null };

  const ownerId = settings.owner_id ?? settings.admin_ids?.[0] ?? null;
  return { ownerId: ownerId && ownerId > 0 ? ownerId : null, title: settings.title ?? null };
}

/** Удалить сообщение участника (так реализуется мьют). */
export async function deleteMessage(
  client: VkClient,
  peerId: number,
  conversationMessageId: number,
): Promise<VkResult<unknown>> {
  const batch = await deleteMessages(client, peerId, [conversationMessageId]);
  if (batch.simulated) return { ok: false, simulated: true, error: "dry-run" };
  const item = batch.items[0];
  if (item?.ok) return { ok: true, data: null };
  return { ok: false, simulated: false, error: item?.error ?? "не удалось удалить сообщение" };
}

export type DeleteItem = { cmid: number; ok: boolean; error?: string };
export type DeleteBatch = { items: DeleteItem[]; simulated: boolean };

/**
 * Удаляет сообщения беседы по их conversation_message_id (до 100 за запрос).
 * ВК отвечает успехом на сам запрос, а отказ по конкретному сообщению (нет прав,
 * сообщение не найдено) кладёт внутрь ответа — поэтому смотрим каждый элемент.
 */
export async function deleteMessages(
  client: VkClient,
  peerId: number,
  cmids: number[],
): Promise<DeleteBatch> {
  const unique = [...new Set(cmids.filter((id) => Number.isFinite(id) && id > 0))];
  if (unique.length === 0) return { items: [], simulated: false };
  if (client.dryRun || !client.token) {
    return { items: unique.map((cmid) => ({ cmid, ok: false })), simulated: true };
  }

  const items: DeleteItem[] = [];
  for (let start = 0; start < unique.length; start += 100) {
    const chunk = unique.slice(start, start + 100);
    const result = await call<
      { conversation_message_id: number; response?: number; error?: { code: number; description?: string } }[]
    >(client, "messages.delete", {
      peer_id: peerId,
      cmids: chunk.join(","),
      delete_for_all: 1,
    });

    if (!result.ok) {
      for (const cmid of chunk) items.push({ cmid, ok: false, error: result.error });
      continue;
    }

    const byId = new Map((Array.isArray(result.data) ? result.data : []).map((row) => [row.conversation_message_id, row]));
    for (const cmid of chunk) {
      const row = byId.get(cmid);
      if (row?.response === 1) items.push({ cmid, ok: true });
      else {
        items.push({
          cmid,
          ok: false,
          error: row?.error ? `${row.error.code}: ${row.error.description ?? ""}`.trim() : "ВК не подтвердил удаление",
        });
      }
    }
  }
  return { items, simulated: false };
}

/** Человеческое объяснение отказа ВК при удалении. */
export function humanizeDeleteError(error: string): string {
  if (/can not be found|not found/i.test(error)) return "сообщение уже удалено или не найдено";
  const code = Number(error.match(/^\s*(\d+)/)?.[1] ?? NaN);
  if (code === 924) return "ВК не даёт удалить это сообщение (возможно, прошло больше 24 часов)";
  if (code === 925 || code === 917) return "у бота нет прав администратора в этой беседе";
  return error || "неизвестная ошибка ВК";
}

export type VkUser = { id: number; first_name?: string; last_name?: string; screen_name?: string };

/** Получить имя пользователя по id / короткому адресу. */
export async function fetchUser(client: VkClient, ref: string): Promise<VkUser | null> {
  const result = await call<VkUser[]>(client, "users.get", { user_ids: ref, fields: "screen_name" });
  if (!result.ok) return null;
  return result.data?.[0] ?? null;
}

export function vkUserName(user: VkUser): string {
  return `${user.first_name ?? ""} ${user.last_name ?? ""}`.trim() || `id${user.id}`;
}

/** Несколько пользователей сразу (users.get поддерживает список через запятую). */
export async function fetchUsers(client: VkClient, refs: string[]): Promise<VkUser[]> {
  if (refs.length === 0) return [];
  const result = await call<VkUser[]>(client, "users.get", { user_ids: refs.join(","), fields: "screen_name" });
  if (!result.ok) return [];
  return result.data ?? [];
}

export type ConversationMember = {
  member_id: number;
  is_admin?: boolean;
  invited_by?: number;
};

/** Список участников беседы (нужен для синхронизации ролей администраторов). */
export async function fetchConversationMembers(
  client: VkClient,
  peerId: number,
): Promise<ConversationMember[]> {
  const result = await call<{ items?: ConversationMember[] }>(client, "messages.getConversationMembers", {
    peer_id: peerId,
    fields: "",
  });
  if (!result.ok) return [];
  return result.data?.items ?? [];
}

type LongPollServer = { server: string; key: string; ts: string };

export type GroupInfo = {
  id: number;
  name: string;
  screenName?: string;
  photo?: string;
};

/** Информация о сообществе, к которому привязан токен. */
export async function fetchGroupInfo(client: VkClient): Promise<GroupInfo | null> {
  if (client.dryRun) return null;
  const result = await call<{ groups?: { id: number; name: string; screen_name?: string; photo_100?: string }[] }>(
    client,
    "groups.getById",
    { fields: "name,screen_name,photo_100" },
  );
  if (!result.ok) return null;
  const group = result.data?.groups?.[0];
  if (!group) return null;
  return { id: group.id, name: group.name, screenName: group.screen_name, photo: group.photo_100 };
}

export type ConversationInfo = { peerId: number; chatId: number; title: string };

export type GroupManager = { id: number; role: string };

/**
 * Менеджеры сообщества. Роль `creator` — это настоящий владелец группы,
 * он же получает 6-й уровень прав в беседах.
 */
export async function fetchGroupManagers(client: VkClient, groupId: number): Promise<GroupManager[]> {
  if (client.dryRun) return [];
  const result = await call<{ items?: GroupManager[] }>(client, "groups.getMembers", {
    group_id: groupId,
    filter: "managers",
    count: 100,
  });
  if (!result.ok) return [];
  return result.data?.items ?? [];
}

/** id настоящего владельца сообщества (role = creator) либо null. */
export async function fetchGroupCreatorId(client: VkClient, groupId: number): Promise<number | null> {
  const managers = await fetchGroupManagers(client, groupId);
  const creator = managers.find((manager) => manager.role === "creator");
  return creator && creator.id > 0 ? creator.id : null;
}

/** Список диалогов сообщества — по нему находим беседы, куда добавлен бот. */
export async function fetchConversations(client: VkClient): Promise<ConversationInfo[]> {
  if (client.dryRun) return [];
  const result = await call<{
    items?: {
      conversation: {
        peer: { id: number; type: string };
        chat_settings?: { title?: string };
      };
    }[];
  }>(client, "messages.getConversations", { count: 50, filter: "all" });
  if (!result.ok) return [];

  const list: ConversationInfo[] = [];
  for (const item of result.data?.items ?? []) {
    const peer = item.conversation?.peer;
    if (!peer || peer.type !== "chat") continue;
    const chatId = peer.id - PEER_OFFSET;
    if (chatId <= 0) continue;
    list.push({ peerId: peer.id, chatId, title: item.conversation.chat_settings?.title ?? `Беседа ${chatId}` });
  }
  return list;
}

/** Long Poll сервер. Требует id сообщества. */
export async function getLongPollServer(client: VkClient, groupId: number): Promise<LongPollServer | null> {
  const result = await call<LongPollServer>(client, "groups.getLongPollServer", {
    group_id: groupId,
    lp_version: 3,
  });
  if (!result.ok) return null;
  return result.data;
}

export type LongPollUpdate = { type: string; object: Record<string, unknown> };

/** Один цикл Long Poll: ждём события до `waitSeconds` и возвращаем их. */
export async function pollLongPoll(
  client: VkClient,
  server: string,
  key: string,
  ts: string,
  waitSeconds: number,
): Promise<{ updates: LongPollUpdate[]; ts: string | null; failed?: number }> {
  if (client.dryRun || !client.token) return { updates: [], ts: null };

  const url = new URL(server);
  url.searchParams.set("act", "a_check");
  url.searchParams.set("key", key);
  url.searchParams.set("ts", ts);
  url.searchParams.set("wait", String(waitSeconds));
  url.searchParams.set("mode", "2");
  url.searchParams.set("version", "3");

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), (waitSeconds + 5) * 1000);

  try {
    const response = await fetch(url, { signal: controller.signal, cache: "no-store" });
    const json = (await response.json()) as {
      updates?: LongPollUpdate[];
      ts?: string;
      failed?: number;
    };
    return { updates: json.updates ?? [], ts: json.ts ?? null, failed: json.failed };
  } catch {
    return { updates: [], ts: null };
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Автор сообщения, на которое ответили (reply_message) либо которое переслали
 * (fwd_messages). Так цель команды можно задать «ответом на сообщение».
 * Сообщения сообществ (from_id < 0) не считаются.
 */
export function extractReplyTargetId(message: Record<string, unknown>): number | null {
  const reply = message.reply_message as { from_id?: unknown } | null | undefined;
  if (reply && typeof reply.from_id === "number" && reply.from_id > 0) return reply.from_id;

  const forwarded = message.fwd_messages as { from_id?: unknown }[] | null | undefined;
  if (Array.isArray(forwarded) && forwarded.length > 0) {
    const id = forwarded[0]?.from_id;
    if (typeof id === "number" && id > 0) return id;
  }
  return null;
}

/** Сообщение, на которое ответили командой: его id (для /чистка), автор и текст. */
export type ReplyMessageInfo = {
  conversationMessageId: number | null;
  /** Автор; отрицательный — сообщение сообщества (бота). */
  fromId: number | null;
  text: string | null;
};

/**
 * Недокументированный метод ВК: выдать или снять права администратора беседы
 * («звёздочку»). С токеном сообщества ВК отвечает ошибкой 27 «метод недоступен
 * при авторизации группы» — права выдаются только токеном пользователя, поэтому
 * бот пробует и честно сообщает, если не вышло.
 */
export async function setChatMemberRole(
  client: VkClient,
  peerId: number,
  memberId: number,
  role: "admin" | "member",
): Promise<VkResult<unknown>> {
  return call<unknown>(client, "messages.setMemberRole", {
    peer_id: peerId,
    member_id: memberId,
    role,
  });
}

/**
 * Берётся только reply_message: id пересланных сообщений относятся к другим беседам. */
export function extractReplyMessage(message: Record<string, unknown>): ReplyMessageInfo | null {
  const reply = message.reply_message as Record<string, unknown> | null | undefined;
  if (!reply || typeof reply !== "object") return null;
  const num = (value: unknown) => (typeof value === "number" && Number.isFinite(value) ? value : null);
  return {
    conversationMessageId: num(reply.conversation_message_id),
    fromId: num(reply.from_id),
    text: typeof reply.text === "string" ? reply.text : null,
  };
}

/** Текст сообщения, на которое ответили или которое переслали (для /новости). */
export function extractReplyText(message: Record<string, unknown>): string | null {
  const reply = message.reply_message as { text?: unknown } | null | undefined;
  if (reply && typeof reply.text === "string" && reply.text.trim().length > 0) return reply.text;

  const forwarded = message.fwd_messages as { text?: unknown }[] | null | undefined;
  if (Array.isArray(forwarded) && forwarded.length > 0) {
    const text = forwarded[0]?.text;
    if (typeof text === "string" && text.trim().length > 0) return text;
  }
  return null;
}

/**
 * Разбирает упоминание / ссылку / id из аргумента команды.
 * Понимает: [id123|Имя], @id123, https://vk.com/id123, id123, 123, durov.
 * Возвращает остаток строки — это причина наказания.
 */
export function parseUserRef(raw: string): { numeric: number | null; screenName: string | null; rest: string } {
  const input = raw.trim();
  const mention = input.match(/^\[id(-?\d+)\|([^\]]*)\]/);
  if (mention) {
    const rest = input.slice(mention[0].length).trim();
    return { numeric: Number(mention[1]), screenName: null, rest };
  }

  const parts = input.split(/\s+/);
  const first = parts[0] ?? "";
  const rest = parts.slice(1).join(" ").trim();

  // Ссылки вида vk.com/id123, vk.ru/durov, https://vk.ru/aldanovodintsovchernookiy.
  const url = first.match(/vk\.(?:com|ru)\/([A-Za-z0-9_.]+)/i);
  if (url) {
    const slug = url[1];
    const digits = slug.match(/^(?:id)?(\d+)$/i);
    if (digits) return { numeric: Number(digits[1]), screenName: null, rest };
    return { numeric: null, screenName: slug, rest };
  }

  const at = first.replace(/^@/, "");
  const digits = at.match(/^id(\d+)$/);
  if (digits) return { numeric: Number(digits[1]), screenName: null, rest };

  if (/^\d+$/.test(at)) return { numeric: Number(at), screenName: null, rest };

  if (/^[a-zA-Z0-9._-]{2,}$/.test(at)) {
    return { numeric: null, screenName: at, rest };
  }

  return { numeric: null, screenName: null, rest: input };
}
