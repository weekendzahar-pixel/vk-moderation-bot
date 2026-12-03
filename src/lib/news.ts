import { asc, eq, inArray, sql } from "drizzle-orm";
import { db } from "@/db";
import { chats, newsDeliveries, newsPosts } from "@/db/schema";
import { RichText, type FormattedText } from "@/lib/format";
import { deleteMessages, humanizeDeleteError, peerFromChatId, type VkClient } from "@/lib/vk";

/**
 * Новости: хранение разосланных новостей, список с номерами и удаление
 * новости из всех бесед по номеру.
 */

export type NewsRow = typeof newsPosts.$inferSelect;
export type DeliveryRow = typeof newsDeliveries.$inferSelect;

export const NEWS_PAGE_SIZE = 8;
export const ANON_SIGNATURE = "Отправила: Ваша Команда Бота";

const LINE = "━━━━━━━━━━━━━━━━━━";

function formatWhen(date: Date): string {
  return new Intl.DateTimeFormat("ru-RU", {
    timeZone: "Europe/Moscow",
    day: "2-digit",
    month: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
  })
    .format(date)
    .replace(",", "");
}

/** Текст новости, как он уходит в беседы. Анонимная — без имени отправителя. */
export function buildNewsPayload(params: { text: string; anonymous: boolean; authorName: string }): string {
  const date = new Date().toLocaleString("ru-RU", { day: "2-digit", month: "2-digit", year: "numeric" });
  const footer = params.anonymous ? ANON_SIGNATURE : `Отправил: ${params.authorName} · ${date}`;
  return ["📣 НОВОСТИ", LINE, params.text, LINE, footer].join("\n");
}

export async function createNews(params: {
  isDemo: boolean;
  text: string;
  anonymous: boolean;
  scope: "all" | "bundle";
  authorId: number | null;
  authorName: string;
  sourceChatId: number;
}): Promise<NewsRow> {
  const [top] = await db
    .select({ value: sql<number>`coalesce(max(${newsPosts.number}), 0)::int` })
    .from(newsPosts)
    .where(eq(newsPosts.isDemo, params.isDemo));

  const inserted = await db
    .insert(newsPosts)
    .values({
      isDemo: params.isDemo,
      number: (top?.value ?? 0) + 1,
      text: params.text,
      anonymous: params.anonymous,
      scope: params.scope,
      authorId: params.authorId,
      authorName: params.authorName,
      sourceChatId: params.sourceChatId,
    })
    .returning();
  return inserted[0];
}

export async function addDelivery(
  newsId: number,
  chatId: number,
  conversationMessageId: number | null,
  status: "sent" | "failed" | "simulated",
  errorText = "",
): Promise<void> {
  await db.insert(newsDeliveries).values({ newsId, chatId, conversationMessageId, status, errorText });
}

export async function getNewsByNumber(isDemo: boolean, number: number): Promise<NewsRow | null> {
  const rows = await db.select().from(newsPosts).where(eq(newsPosts.isDemo, isDemo));
  return rows.find((row) => row.number === number) ?? null;
}

export async function getDeliveries(newsId: number): Promise<DeliveryRow[]> {
  return db.select().from(newsDeliveries).where(eq(newsDeliveries.newsId, newsId));
}

export type NewsListItem = NewsRow & { delivered: number; total: number };

export async function listNewsWithStats(isDemo: boolean): Promise<NewsListItem[]> {
  const rows = await db
    .select()
    .from(newsPosts)
    .where(eq(newsPosts.isDemo, isDemo))
    .orderBy(asc(newsPosts.number));
  if (rows.length === 0) return [];

  const deliveries = await db
    .select()
    .from(newsDeliveries)
    .where(inArray(newsDeliveries.newsId, rows.map((row) => row.id)));

  return rows.map((row) => {
    const own = deliveries.filter((item) => item.newsId === row.id);
    return {
      ...row,
      total: own.length,
      delivered: own.filter((item) => item.status !== "failed").length,
    };
  });
}

/** Список новостей с номерами. По умолчанию показывается последняя страница. */
export function renderNewsList(
  items: NewsListItem[],
  requestedPage: number | null,
  prefix: string,
): FormattedText {
  const rt = new RichText();
  rt.bold("📰 СПИСОК НОВОСТЕЙ").add(`\n${LINE}\n`);

  if (items.length === 0) {
    rt.add("Новостей пока нет. Разослать: ").bold(`${prefix}новости <текст>`);
    return rt.build();
  }

  const pages = Math.max(1, Math.ceil(items.length / NEWS_PAGE_SIZE));
  const page = Math.min(Math.max(requestedPage ?? pages, 1), pages);
  const slice = items.slice((page - 1) * NEWS_PAGE_SIZE, page * NEWS_PAGE_SIZE);

  for (const item of slice) {
    const where = item.scope === "bundle" ? "связка" : "все беседы";
    const text = item.text.replace(/\s+/g, " ").trim();
    const short = text.length > 90 ? `${text.slice(0, 90)}…` : text;

    rt.bold(`№${item.number}`).add(` · ${formatWhen(item.createdAt)} · ${where} · доставлено ${item.delivered}/${item.total}\n`);
    rt.add(`   «${short}»\n`);
    rt.add(
      item.anonymous
        ? `   🎭 аноним · отправил: ${item.authorName || "неизвестно"}\n`
        : `   👤 ${item.authorName || "неизвестно"}\n`,
    );
    if (item.cleanedAt) rt.add(`   🗑 удалена из чатов ${formatWhen(item.cleanedAt)}\n`);
    rt.add("\n");
  }

  rt.add(`${LINE}\nСтраница ${page} из ${pages} · всего новостей: ${items.length}\n`);
  if (page < pages) rt.add("Дальше: ").bold(`${prefix}списокновостей ${page + 1}`).add("\n");
  if (page > 1) rt.add("Назад: ").bold(`${prefix}списокновостей ${page - 1}`).add("\n");
  rt.add("Удалить из всех чатов: ").bold(`${prefix}чисткановости <номер>`);
  return rt.build();
}

export async function markNewsCleaned(newsId: number, byName: string): Promise<void> {
  await db
    .update(newsPosts)
    .set({ cleanedAt: new Date(), cleanedByName: byName })
    .where(eq(newsPosts.id, newsId));
}

export type NewsCleanChat = {
  chatId: number;
  title: string;
  outcome: "deleted" | "simulated" | "gone" | "failed" | "no_id";
  error?: string;
};

/**
 * Удаляет новость из всех бесед, где она лежит. Повторный вызов добирает то,
 * что не удалось с первого раза.
 */
export async function cleanNews(
  client: VkClient,
  news: NewsRow,
  byName: string,
): Promise<{ chats: NewsCleanChat[]; completed: boolean }> {
  const deliveries = await getDeliveries(news.id);
  const titleRows = await db.select({ chatId: chats.chatId, title: chats.title }).from(chats);
  const titles = new Map(titleRows.map((row) => [row.chatId, row.title]));

  const results: NewsCleanChat[] = [];

  for (const delivery of deliveries) {
    // Не дошла до беседы или уже удалена — делать нечего.
    if (delivery.status === "failed" || delivery.status === "deleted") continue;
    const title = titles.get(delivery.chatId) ?? `Беседа ${delivery.chatId}`;

    // Демо-доставка (симулятор): в ВК ничего не отправлялось, поэтому и id сообщения нет —
    // достаточно снять отметку.
    if (delivery.status === "simulated") {
      await db.update(newsDeliveries).set({ status: "deleted" }).where(eq(newsDeliveries.id, delivery.id));
      results.push({ chatId: delivery.chatId, title, outcome: "simulated" });
      continue;
    }

    if (!delivery.conversationMessageId) {
      results.push({ chatId: delivery.chatId, title, outcome: "no_id" });
      continue;
    }

    const batch = await deleteMessages(client, peerFromChatId(delivery.chatId), [delivery.conversationMessageId]);

    if (batch.simulated) {
      // Доставка настоящая, а токена нет — удалить из ВК невозможно.
      results.push({ chatId: delivery.chatId, title, outcome: "failed", error: "токен сообщества не задан" });
      continue;
    }

    const item = batch.items[0];
    if (item?.ok) {
      await db.update(newsDeliveries).set({ status: "deleted", errorText: "" }).where(eq(newsDeliveries.id, delivery.id));
      results.push({ chatId: delivery.chatId, title, outcome: "deleted" });
    } else if (/can not be found|not found/i.test(item?.error ?? "")) {
      await db.update(newsDeliveries).set({ status: "deleted", errorText: "уже удалено" }).where(eq(newsDeliveries.id, delivery.id));
      results.push({ chatId: delivery.chatId, title, outcome: "gone" });
    } else {
      const error = humanizeDeleteError(item?.error ?? "");
      await db
        .update(newsDeliveries)
        .set({ status: "delete_failed", errorText: error })
        .where(eq(newsDeliveries.id, delivery.id));
      results.push({ chatId: delivery.chatId, title, outcome: "failed", error });
    }

    // Небольшая пауза, чтобы не упереться в лимиты ВК.
    await new Promise((resolve) => setTimeout(resolve, 150));
  }

  const completed = results.every((row) => row.outcome !== "failed" && row.outcome !== "no_id");
  if (completed) await markNewsCleaned(news.id, byName);
  return { chats: results, completed };
}
