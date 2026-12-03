import { and, desc, eq, inArray, lt, ne } from "drizzle-orm";
import { db } from "@/db";
import { chatMessages, members, type MemberRow } from "@/db/schema";
import type { ModerationConfig } from "@/lib/config";
import { levelOf } from "@/lib/ranks";
import { deleteMessages, humanizeDeleteError, type VkClient } from "@/lib/vk";

/**
 * Чистка сообщений: /чистка (одно сообщение) и /массчистка (много сразу).
 *
 * ВК не отдаёт боту историю беседы (messages.getHistory для сообщества закрыт),
 * поэтому бот запоминает id всех сообщений, которые ему пришли, и /массчистка
 * удаляет по этому журналу. Хранятся только id и автор — без текста — 3 суток.
 */

export const MASS_CLEAN_MAX = 100;
export const MASS_CLEAN_DEFAULT = 10;
const RETENTION_MS = 3 * 24 * 3600 * 1000;

/** Запомнить сообщение (вызывается для каждого входящего сообщения беседы). */
export async function recordChatMessage(chatId: number, cmid: number, fromId: number): Promise<void> {
  if (fromId <= 0 || cmid <= 0) return;
  await db
    .insert(chatMessages)
    .values({ chatId, conversationMessageId: cmid, fromUserId: fromId })
    .onConflictDoNothing();
  // Чистим старые записи изредка, чтобы не нагружать каждую вставку.
  if (Math.random() < 0.02) await pruneChatMessages();
}

export async function pruneChatMessages(): Promise<void> {
  await db.delete(chatMessages).where(lt(chatMessages.createdAt, new Date(Date.now() - RETENTION_MS)));
}

export type RecordedMessage = { cmid: number; fromId: number };

/** Последние записанные сообщения беседы (новые первыми). */
export async function getRecentMessages(
  chatId: number,
  options: { limit: number; fromId?: number; excludeCmid?: number | null },
): Promise<RecordedMessage[]> {
  const conditions = [eq(chatMessages.chatId, chatId)];
  if (options.fromId) conditions.push(eq(chatMessages.fromUserId, options.fromId));
  if (options.excludeCmid) conditions.push(ne(chatMessages.conversationMessageId, options.excludeCmid));

  return db
    .select({ cmid: chatMessages.conversationMessageId, fromId: chatMessages.fromUserId })
    .from(chatMessages)
    .where(and(...conditions))
    .orderBy(desc(chatMessages.id))
    .limit(options.limit);
}

export async function forgetMessages(chatId: number, cmids: number[]): Promise<void> {
  if (cmids.length === 0) return;
  await db
    .delete(chatMessages)
    .where(and(eq(chatMessages.chatId, chatId), inArray(chatMessages.conversationMessageId, cmids)));
}

/** Уровень допуска участника в беседе (с учётом глобальных ролей и владельца бота). */
export async function userLevel(cfg: ModerationConfig, chatId: number, userId: number): Promise<number> {
  const rows = await db
    .select()
    .from(members)
    .where(and(eq(members.chatId, chatId), eq(members.vkUserId, userId)))
    .limit(1);
  const member = rows[0] ?? ({ vkUserId: userId, role: "member" } as MemberRow);
  return levelOf(member, cfg);
}

/**
 * Нельзя удалять сообщения владельца бота и тех, кто не ниже тебя по рангу
 * (свои сообщения — можно). Сообщения бота (автор < 0) удалять можно.
 */
export async function isProtectedAuthor(
  cfg: ModerationConfig,
  chatId: number,
  actorId: number,
  actorLevel: number,
  authorId: number,
): Promise<boolean> {
  if (authorId <= 0 || authorId === actorId) return false;
  if (cfg.ownerId > 0 && authorId === cfg.ownerId) return true;
  if (actorLevel >= 6) return false;
  return (await userLevel(cfg, chatId, authorId)) >= actorLevel;
}

export type DeleteReport = {
  /** Подтверждено ВК (в демо-режиме — имитация). */
  deleted: number[];
  /** Сообщений уже не существовало. */
  gone: number[];
  failed: { cmid: number; error: string }[];
  simulated: boolean;
};

/** Удаляет сообщения беседы и убирает их из журнала бота. */
export async function deleteTracked(
  client: VkClient,
  chatId: number,
  peerId: number,
  cmids: number[],
): Promise<DeleteReport> {
  const batch = await deleteMessages(client, peerId, cmids);
  const report: DeleteReport = { deleted: [], gone: [], failed: [], simulated: batch.simulated };

  for (const item of batch.items) {
    if (batch.simulated || item.ok) report.deleted.push(item.cmid);
    else if (/can not be found|not found/i.test(item.error ?? "")) report.gone.push(item.cmid);
    else report.failed.push({ cmid: item.cmid, error: humanizeDeleteError(item.error ?? "") });
  }

  await forgetMessages(chatId, [...report.deleted, ...report.gone]);
  return report;
}
