import { and, eq, inArray, notInArray, sql } from "drizzle-orm";
import { db } from "@/db";
import { chats, members } from "@/db/schema";
import { ensureChat } from "@/lib/moderation";
import { getConfig } from "@/lib/config";
import {
  createVkClient,
  fetchConversationMembers,
  fetchConversations,
  fetchUsers,
  peerFromChatId,
  vkUserName,
} from "@/lib/vk";

/**
 * Находит беседы, в которые добавлен бот, и регистрирует их в панели.
 * Достаточно один раз добавить сообщество в беседу и нажать «Найти беседы».
 */
export async function discoverChats(): Promise<{
  ok: boolean;
  chats: { chatId: number; title: string }[];
  error?: string;
}> {
  const cfg = await getConfig();
  const client = createVkClient({ token: cfg.resolvedToken, apiVersion: cfg.apiVersion });
  if (client.dryRun) {
    return { ok: false, chats: [], error: "демо-режим: токен сообщества не задан" };
  }

  const found = await fetchConversations(client);
  if (found.length === 0) {
    return { ok: false, chats: [], error: "бесед с ботом не найдено — добавьте сообщество в беседу ВКонтакте" };
  }

  const registered: { chatId: number; title: string }[] = [];
  for (const info of found) {
    await ensureChat(info.chatId, info.title, { activate: true });
    registered.push({ chatId: info.chatId, title: info.title });
  }
  return { ok: true, chats: registered };
}

/**
 * Синхронизация участников беседы из VK: подтягивает актуальный список,
 * имена и флаги администраторов. Используется кнопкой «Синхронизировать»
 * и Long Poll воркером.
 */
export async function syncChatFromVk(chatId: number): Promise<{
  ok: boolean;
  total: number;
  admins: number;
  /** Сколько записей об участниках сейчас в базе бота по этой беседе. */
  members: number;
  error?: string;
  simulated: boolean;
}> {
  const cfg = await getConfig();
  const client = createVkClient({ token: cfg.resolvedToken, apiVersion: cfg.apiVersion });
  if (client.dryRun) {
    return { ok: false, total: 0, admins: 0, members: 0, simulated: true, error: "демо-режим: токен сообщества не задан" };
  }

  const peerId = peerFromChatId(chatId);
  const conversationMembers = await fetchConversationMembers(client, peerId);
  if (conversationMembers.length === 0) {
    return { ok: false, total: 0, admins: 0, members: 0, simulated: false, error: "не удалось получить участников беседы" };
  }

  const humanIds = conversationMembers.map((item) => item.member_id).filter((id) => id > 0);
  const users = await fetchUsers(client, humanIds.slice(0, 200).map((id) => String(id)));
  const nameMap = new Map<number, string>();
  for (const user of users) {
    nameMap.set(user.id, vkUserName(user));
  }

  for (const item of conversationMembers) {
    if (item.member_id <= 0) continue;
    const name = nameMap.get(item.member_id) ?? `id${item.member_id}`;
    const role = item.is_admin ? "admin" : undefined;
    await db
      .insert(members)
      .values({
        chatId,
        vkUserId: item.member_id,
        displayName: name,
        ...(role ? { role } : {}),
        isMember: true,
      })
      .onConflictDoUpdate({
        target: [members.chatId, members.vkUserId],
        set: {
          displayName: nameMap.has(item.member_id) ? name : `id${item.member_id}`,
          isMember: true,
          ...(role ? { role } : {}),
        },
      });
  }

  if (humanIds.length > 0) {
    // Тех, кого нет в актуальном списке, помечаем как выбывших.
    await db
      .update(members)
      .set({ isMember: false })
      .where(and(eq(members.chatId, chatId), notInArray(members.vkUserId, humanIds)));
    await db
      .update(members)
      .set({ isMember: true })
      .where(and(eq(members.chatId, chatId), inArray(members.vkUserId, humanIds)));
  }

  const adminCount = conversationMembers.filter((item) => item.is_admin).length;
  await db.update(chats).set({ lastActivityAt: new Date() }).where(eq(chats.chatId, chatId));

  const [memberCount] = await db
    .select({ total: sql<number>`count(*)::int` })
    .from(members)
    .where(eq(members.chatId, chatId));

  return {
    ok: true,
    total: conversationMembers.length,
    admins: adminCount,
    members: memberCount?.total ?? 0,
    simulated: false,
  };
}
