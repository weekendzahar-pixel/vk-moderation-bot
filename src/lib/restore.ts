import { desc, eq, inArray } from "drizzle-orm";
import { db } from "@/db";
import { blockedChats, restoreRequests } from "@/db/schema";
import { RichText, type FormattedText } from "@/lib/format";
import { mention, type VkKeyboard } from "@/lib/vk";

/**
 * Блокировки бесед и запросы на восстановление.
 *
 * /удаление заносит беседу в blocked_chats: бот из неё уходит, а при повторном
 * добавлении сразу выходит с предупреждением — пока Генеральный Директор не
 * одобрит /восстановить, беседу снова добавить бесполезно.
 *
 * /восстановить отправляет запрос в личные сообщения Генерального Директора
 * с кнопками «Да» / «Нет»; решение принимает только он.
 */

const LINE = "━━━━━━━━━━━━━━━━━━━━";

export type BlockedChatRow = typeof blockedChats.$inferSelect;
export type RestoreRequestRow = typeof restoreRequests.$inferSelect;

export type RestoreDecision = "pending" | "approved" | "rejected";

/* ------------------------------------------------------------- блокировки */

export async function blockChat(params: {
  chatId: number;
  title: string;
  reason: string;
  blockedBy: number | null;
  blockedByName: string;
}): Promise<void> {
  await db
    .insert(blockedChats)
    .values({
      chatId: params.chatId,
      title: params.title,
      reason: params.reason,
      blockedBy: params.blockedBy,
      blockedByName: params.blockedByName,
    })
    .onConflictDoUpdate({
      target: blockedChats.chatId,
      set: {
        title: params.title,
        reason: params.reason,
        blockedBy: params.blockedBy,
        blockedByName: params.blockedByName,
        blockedAt: new Date(),
      },
    });
}

export async function isChatBlocked(chatId: number): Promise<boolean> {
  const rows = await db
    .select({ chatId: blockedChats.chatId })
    .from(blockedChats)
    .where(eq(blockedChats.chatId, chatId))
    .limit(1);
  return rows.length > 0;
}

export async function listBlockedChats(): Promise<BlockedChatRow[]> {
  return db.select().from(blockedChats).orderBy(desc(blockedChats.blockedAt)).limit(100);
}

/** Снимает блокировки с указанных бесед. Возвращает, сколько снято. */
export async function unblockChats(chatIds: number[]): Promise<number> {
  if (chatIds.length === 0) return 0;
  const removed = await db.delete(blockedChats).where(inArray(blockedChats.chatId, chatIds)).returning({ chatId: blockedChats.chatId });
  return removed.length;
}

/* --------------------------------------------------------------- запросы */

export async function getPendingRestoreRequest(): Promise<RestoreRequestRow | null> {
  const rows = await db
    .select()
    .from(restoreRequests)
    .where(eq(restoreRequests.status, "pending"))
    .orderBy(desc(restoreRequests.id))
    .limit(1);
  return rows[0] ?? null;
}

export async function getRestoreRequest(id: number): Promise<RestoreRequestRow | null> {
  const rows = await db.select().from(restoreRequests).where(eq(restoreRequests.id, id)).limit(1);
  return rows[0] ?? null;
}

export async function createRestoreRequest(params: {
  sourceChatId: number;
  requesterId: number;
  requesterName: string;
  chatIds: number[];
}): Promise<RestoreRequestRow> {
  const inserted = await db
    .insert(restoreRequests)
    .values({
      sourceChatId: params.sourceChatId,
      requesterId: params.requesterId,
      requesterName: params.requesterName,
      chatIds: params.chatIds.join(","),
    })
    .returning();
  return inserted[0];
}

export async function decideRestoreRequest(
  id: number,
  status: Exclude<RestoreDecision, "pending">,
  decidedBy: number,
): Promise<void> {
  await db
    .update(restoreRequests)
    .set({ status, decidedBy, decidedAt: new Date() })
    .where(eq(restoreRequests.id, id));
}

export function requestChatIds(request: RestoreRequestRow): number[] {
  return request.chatIds
    .split(",")
    .map((value) => Number(value.trim()))
    .filter((value) => Number.isFinite(value) && value > 0);
}

/* ------------------------------------------------------------ сообщения */

/** c — всегда "r" (restore); a — y (да) / n (нет); r — номер запроса. */
export type RestorePayload = { c: "r"; a: "y" | "n"; r: number };

export function encodeRestorePayload(payload: RestorePayload): string {
  return JSON.stringify(payload);
}

export function parseRestorePayload(raw: unknown): RestorePayload | null {
  let value: unknown = raw;
  if (typeof raw === "string") {
    try {
      value = JSON.parse(raw);
    } catch {
      return null;
    }
  }
  if (!value || typeof value !== "object") return null;
  const data = value as Record<string, unknown>;
  if (data.c !== "r") return null;
  if (data.a !== "y" && data.a !== "n") return null;
  const id = Number(data.r);
  if (!Number.isInteger(id) || id <= 0) return null;
  return { c: "r", a: data.a, r: id };
}

export function buildRestoreKeyboard(requestId: number): VkKeyboard {
  return {
    inline: true,
    buttons: [
      [
        {
          action: { type: "callback", label: "✅ Да", payload: encodeRestorePayload({ c: "r", a: "y", r: requestId }) },
          color: "positive",
        },
        {
          action: { type: "callback", label: "❌ Нет", payload: encodeRestorePayload({ c: "r", a: "n", r: requestId }) },
          color: "negative",
        },
      ],
    ],
  };
}

/**
 * Текст запроса в личные сообщения Генерального Директора:
 * кто просит, о чём, и какие беседы будут разблокированы.
 */
export function renderRestoreRequest(params: {
  requesterId: number;
  requesterName: string;
  groupName: string;
  chats: { chatId: number; title: string }[];
}): FormattedText {
  const rt = new RichText();
  rt.add(`${LINE}\n`);
  rt.add(`${mention(params.requesterId, params.requesterName)}, просит восстановить работоспособность `);
  rt.bold(params.groupName);
  rt.add(" в своих беседах, разрешить ему это?\n");
  rt.add("Да / Нет ?\n");
  rt.add(`${LINE}\n`);
  rt.add(`Будут разблокированы беседы: ${params.chats.length}\n`);
  for (const chat of params.chats.slice(0, 10)) {
    rt.add(`• «${chat.title}» (id ${chat.chatId})\n`);
  }
  if (params.chats.length > 10) rt.add(`… и ещё ${params.chats.length - 10}\n`);
  return rt.build();
}

/** Ответ бота после решения Генерального Директора. */
export function renderRestoreDecision(
  approved: boolean,
  count: number,
): FormattedText {
  return approved
    ? new RichText()
        .bold("✅ ВОССТАНОВЛЕНО")
        .add(`\n${LINE}\n`)
        .add(`Разблокировано бесед: ${count}.\n`)
        .add("Бота снова можно добавить в эти беседы — после добавления выполните /синхронизация.")
        .build()
    : new RichText()
        .bold("❌ ОТКЛОНЕНО")
        .add(`\n${LINE}\n`)
        .add("Восстановление не выполнено. Беседы остаются заблокированными.")
        .build();
}
