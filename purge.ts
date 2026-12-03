import { eq } from "drizzle-orm";
import { and } from "drizzle-orm";
import { db } from "@/db";
import { chats, globalPurgeResults, globalPurges } from "@/db/schema";
import { fetchConversations, kickMember, type VkClient } from "@/lib/vk";

/**
 * Глобальная чистка (/гбанпл).
 *
 * Бот пытается исключить человека из каждой беседы, где он есть. Если прав
 * не хватает (или это владелец беседы), бот НЕ пытается ничего делать с
 * человеком, а просто полностью игнорирует его сообщения в этой беседе:
 * не отвечает, не считает XP, не выполняет его команды, не модерирует.
 */

export type GlobalPurgeRow = typeof globalPurges.$inferSelect;
export type PurgeResultRow = typeof globalPurgeResults.$inferSelect;

export type PurgeStatus = "kicked" | "not_in_chat" | "no_rights" | "protected" | "simulated";

/** При этих статусах бот игнорирует сообщения человека в беседе. */
const IGNORED_STATUSES: string[] = ["no_rights", "protected", "simulated"];

/** Через сколько пробуем исключить заново, если раньше не хватало прав. */
export const PURGE_RETRY_MS = 15 * 60 * 1000;

export function isIgnoredStatus(status: string): boolean {
  return IGNORED_STATUSES.includes(status);
}

/**
 * Разбор ошибки messages.removeChatUser.
 * 935 — «пользователя нет в беседе». Всё остальное (925 «вы не админ», 15, сетевые
 * ошибки) считаем нехваткой прав.
 */
export function classifyKickError(error: string): PurgeStatus {
  if (/^\s*935\b/.test(error) || /not found in chat|user not found/i.test(error)) return "not_in_chat";
  return "no_rights";
}

export async function getPurge(userId: number): Promise<GlobalPurgeRow | null> {
  const rows = await db.select().from(globalPurges).where(eq(globalPurges.vkUserId, userId)).limit(1);
  return rows[0] ?? null;
}

export async function listPurges(): Promise<GlobalPurgeRow[]> {
  return db.select().from(globalPurges).limit(200);
}

export async function setPurge(params: {
  userId: number;
  displayName: string;
  reason: string;
  issuedBy: number | null;
  issuedByName: string;
}): Promise<GlobalPurgeRow> {
  const inserted = await db
    .insert(globalPurges)
    .values({
      vkUserId: params.userId,
      displayName: params.displayName,
      reason: params.reason,
      issuedBy: params.issuedBy,
      issuedByName: params.issuedByName,
    })
    .onConflictDoUpdate({
      target: globalPurges.vkUserId,
      set: {
        displayName: params.displayName,
        reason: params.reason,
        issuedBy: params.issuedBy,
        issuedByName: params.issuedByName,
        createdAt: new Date(),
      },
    })
    .returning();
  return inserted[0];
}

/** Снимает чистку вместе с результатами по беседам. true — если она была. */
export async function removePurge(userId: number): Promise<boolean> {
  await db.delete(globalPurgeResults).where(eq(globalPurgeResults.vkUserId, userId));
  const deleted = await db.delete(globalPurges).where(eq(globalPurges.vkUserId, userId)).returning();
  return deleted.length > 0;
}

export async function getPurgeResult(userId: number, chatId: number): Promise<PurgeResultRow | null> {
  const rows = await db
    .select()
    .from(globalPurgeResults)
    .where(and(eq(globalPurgeResults.vkUserId, userId), eq(globalPurgeResults.chatId, chatId)))
    .limit(1);
  return rows[0] ?? null;
}

export async function setPurgeResult(
  userId: number,
  chatId: number,
  status: PurgeStatus,
  errorText: string,
): Promise<void> {
  await db
    .insert(globalPurgeResults)
    .values({ vkUserId: userId, chatId, status, errorText })
    .onConflictDoUpdate({
      target: [globalPurgeResults.vkUserId, globalPurgeResults.chatId],
      set: { status, errorText, updatedAt: new Date() },
    });
}

export type PurgeChatResult = {
  chatId: number;
  title: string;
  status: PurgeStatus;
  errorText: string;
};

/**
 * Исключает человека из всех бесед бота и запоминает результат по каждой.
 *
 * - Живой режим: обновляем список бесед из VK и реально вызываем removeChatUser.
 *   Демо-беседы только помечаются как simulated.
 * - Демо-режим (симулятор): VK не вызывается, затрагиваются только демо-беседы,
 *   чтобы проверка в симуляторе не меняла состояние живых бесед.
 */
export async function purgeFromAllChats(params: {
  client: VkClient;
  userId: number;
  isProtectedInChat: (chatId: number) => Promise<boolean>;
}): Promise<PurgeChatResult[]> {
  const { client, userId } = params;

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

  const list = await db.select().from(chats).where(eq(chats.isActive, true));
  const results: PurgeChatResult[] = [];

  for (const chat of list) {
    if (client.dryRun && !chat.isDemo) continue;

    let status: PurgeStatus;
    let errorText = "";

    if (await params.isProtectedInChat(chat.chatId)) {
      status = "protected";
    } else if (chat.isDemo || client.dryRun) {
      status = "simulated";
    } else {
      const result = await kickMember(client, chat.chatId, userId);
      if (result.ok) {
        status = "kicked";
      } else {
        status = classifyKickError(result.error);
        errorText = result.error;
      }
    }

    await setPurgeResult(userId, chat.chatId, status, errorText);
    results.push({ chatId: chat.chatId, title: chat.title, status, errorText });
  }

  return results;
}
