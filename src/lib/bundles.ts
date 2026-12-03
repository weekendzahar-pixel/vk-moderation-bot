import { and, eq, isNull, sql } from "drizzle-orm";
import { db } from "@/db";
import { bundles, chats, type ChatRow } from "@/db/schema";
import { RichText, type FormattedText } from "@/lib/format";
import type { VkKeyboard } from "@/lib/vk";

/**
 * Связка бесед — группа бесед с общими командами.
 *
 * Пока связка одна: `/связка создать` создаёт её и добавляет текущую беседу,
 * `/связка добавить` — присоединяет ещё. Рассылка `/связка новости` уходит
 * только в беседы связки, а не во все беседы бота.
 */

export type BundleRow = typeof bundles.$inferSelect;

/** Единственная связка (её id) либо null, если её ещё нет. */
export async function getBundle(): Promise<BundleRow | null> {
  const rows = await db.select().from(bundles).orderBy(bundles.id).limit(1);
  return rows[0] ?? null;
}

export async function createBundle(name: string): Promise<BundleRow> {
  const existing = await getBundle();
  if (existing) return existing;
  const inserted = await db.insert(bundles).values({ name: name.trim() || "Связка" }).returning();
  return inserted[0];
}

export async function deleteBundle(): Promise<number> {
  const bundle = await getBundle();
  if (!bundle) return 0;
  await db.update(chats).set({ bundleId: null }).where(eq(chats.bundleId, bundle.id));
  const deleted = await db.delete(bundles).where(eq(bundles.id, bundle.id)).returning();
  return deleted.length;
}

/** Беседы связки (по возрастанию id). */
export async function listBundleChats(bundleId: number): Promise<ChatRow[]> {
  return db.select().from(chats).where(eq(chats.bundleId, bundleId)).orderBy(chats.chatId);
}

/** Текущая беседа уже в связке? */
export async function isInBundle(bundleId: number, chatId: number): Promise<boolean> {
  const rows = await db
    .select({ id: chats.id })
    .from(chats)
    .where(and(eq(chats.bundleId, bundleId), eq(chats.chatId, chatId)))
    .limit(1);
  return rows.length > 0;
}

/** Добавляет беседу в связку. true — если её там не было. */
export async function addChatToBundle(bundleId: number, chatId: number): Promise<boolean> {
  const updated = await db
    .update(chats)
    .set({ bundleId })
    .where(and(eq(chats.chatId, chatId), isNull(chats.bundleId)))
    .returning({ id: chats.id });
  return updated.length > 0;
}

/** Убирает беседу из связки. true — если она там была. */
export async function removeChatFromBundle(bundleId: number, chatId: number): Promise<boolean> {
  const updated = await db
    .update(chats)
    .set({ bundleId: null })
    .where(and(eq(chats.chatId, chatId), eq(chats.bundleId, bundleId)))
    .returning({ id: chats.id });
  return updated.length > 0;
}

export async function countBundleChats(bundleId: number): Promise<number> {
  const rows = await db
    .select({ total: sql<number>`count(*)::int` })
    .from(chats)
    .where(eq(chats.bundleId, bundleId));
  return rows[0]?.total ?? 0;
}

/* ------------------------------------------------------------------ /чатид */

/** Кнопки под сообщением /чатид: c — всегда "b" (bundle), a — add | rm, k — ID беседы. */
export function encodeBundleButton(action: "add" | "rm", chatId: number): string {
  return JSON.stringify({ c: "b", a: action, k: chatId });
}

export function parseBundleButton(raw: unknown): { action: "add" | "rm"; chatId: number } | null {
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
  if (data.c !== "b" || (data.a !== "add" && data.a !== "rm")) return null;
  const chatId = Number(data.k);
  if (!Number.isInteger(chatId) || chatId <= 0) return null;
  return { action: data.a, chatId };
}

function pluralChats(count: number): string {
  const mod10 = count % 10;
  const mod100 = count % 100;
  if (mod10 === 1 && mod100 !== 11) return "беседа";
  if (mod10 >= 2 && mod10 <= 4 && (mod100 < 10 || mod100 >= 20)) return "беседы";
  return "бесед";
}

/**
 * Карточка беседы для /чатид: ID, peer ID и место в связке + кнопки управления
 * (если связка существует). null — беседы нет в базе бота.
 */
export async function renderChatInfo(
  chatId: number,
  prefix: string,
  note?: string,
): Promise<{ rich: FormattedText; keyboard: VkKeyboard | null } | null> {
  const rows = await db.select().from(chats).where(eq(chats.chatId, chatId)).limit(1);
  const chat = rows[0];
  if (!chat) return null;

  const bundle = await getBundle();
  const count = bundle ? await countBundleChats(bundle.id) : 0;
  const inBundle = !!bundle && chat.bundleId === bundle.id;

  const status = !bundle
    ? `⚪ связки ещё нет — создайте: ${prefix}связка`
    : inBundle
      ? `✅ в связке «${bundle.name}» (${count} ${pluralChats(count)})`
      : `➖ не в связке «${bundle.name}» (сейчас ${count} ${pluralChats(count)})`;

  const rt = new RichText();
  if (note) rt.add(`${note}\n\n`);
  rt.bold("🆔 ID БЕСЕДЫ").add("\n━━━━━━━━━━━━━━━━━━\n");
  rt.add(`📛 Название: «${chat.title}»\n`);
  rt.add("🔢 ID беседы: ").bold(String(chat.chatId)).add("\n");
  rt.add(`📡 Peer ID: ${2000000000 + chat.chatId}\n`);
  rt.add(`🔗 Связка: ${status}\n`);
  rt.add("━━━━━━━━━━━━━━━━━━\n");
  rt.add("Управление связкой:\n\n");
  rt.add("▶️ ").bold(`${prefix}чатид добавить`).add("\n    💬 добавить беседу в связку\n\n");
  rt.add("▶️ ").bold(`${prefix}чатид убрать`).add("\n    💬 убрать беседу из связки\n\n");
  rt.add("▶️ ").bold(`${prefix}чатид <id>`).add("\n    💬 карточка другой беседы");

  const keyboard: VkKeyboard | null = bundle
    ? {
        inline: true,
        buttons: [
          [
            {
              action: { type: "callback", label: "➕ В связку", payload: encodeBundleButton("add", chat.chatId) },
              color: "positive",
            },
            {
              action: { type: "callback", label: "➖ Из связки", payload: encodeBundleButton("rm", chat.chatId) },
              color: "negative",
            },
          ],
        ],
      }
    : null;

  return { rich: rt.build(), keyboard };
}
