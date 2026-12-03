import { and, desc, eq, isNull, or, sql } from "drizzle-orm";
import { db } from "@/db";
import { chats, globalBans, members } from "@/db/schema";
import { createVkClient, fetchUser, vkUserName } from "@/lib/vk";
import { getConfig } from "@/lib/config";
import { getPurge } from "@/lib/purge";

export type GlobalBanRow = typeof globalBans.$inferSelect;

export const PLAYERS_CATEGORY = "игроки";

/* ------------------------------------------------------------ глобальный бан */

export async function getGlobalBan(userId: number): Promise<GlobalBanRow | null> {
  const rows = await db.select().from(globalBans).where(eq(globalBans.vkUserId, userId)).limit(1);
  return rows[0] ?? null;
}

/** Действует ли глобальный бан прямо сейчас. */
export async function getActiveGlobalBan(userId: number): Promise<GlobalBanRow | null> {
  const row = await getGlobalBan(userId);
  if (!row) return null;
  if (row.expiresAt && row.expiresAt.getTime() <= Date.now()) return null;
  return row;
}

export async function setGlobalBan(params: {
  userId: number;
  displayName: string;
  reason: string;
  bannedBy: number | null;
  bannedByName: string;
  seconds: number;
}): Promise<GlobalBanRow> {
  const expiresAt = params.seconds > 0 ? new Date(Date.now() + params.seconds * 1000) : null;
  const inserted = await db
    .insert(globalBans)
    .values({
      vkUserId: params.userId,
      displayName: params.displayName,
      reason: params.reason,
      bannedBy: params.bannedBy,
      bannedByName: params.bannedByName,
      expiresAt,
    })
    .onConflictDoUpdate({
      target: globalBans.vkUserId,
      set: {
        displayName: params.displayName,
        reason: params.reason,
        bannedBy: params.bannedBy,
        bannedByName: params.bannedByName,
        expiresAt,
        createdAt: new Date(),
      },
    })
    .returning();
  return inserted[0];
}

export async function removeGlobalBan(userId: number): Promise<boolean> {
  const deleted = await db.delete(globalBans).where(eq(globalBans.vkUserId, userId)).returning();
  return deleted.length > 0;
}

export async function listGlobalBans(): Promise<GlobalBanRow[]> {
  return db.select().from(globalBans).orderBy(desc(globalBans.createdAt)).limit(100);
}

/* ------------------------------------------------------------------ отчёт */

export type BanEntry = {
  chatId: number;
  title: string;
  category: string;
  reason: string;
  until: Date | null;
};

export type BanReport = {
  userId: number;
  name: string;
  global: { reason: string; until: Date | null; byName: string } | null;
  /** Глобальная чистка (/гбанпл). */
  purge: { reason: string; at: Date; byName: string } | null;
  playersChats: BanEntry[];
  allChats: BanEntry[];
};

/** Имя участника: берём из любой беседы, иначе спрашиваем у VK. */
async function resolveName(userId: number, hint?: string): Promise<string> {
  if (hint && hint.trim().length > 0 && hint !== `id${userId}`) return hint.trim();

  const rows = await db
    .select({ displayName: members.displayName })
    .from(members)
    .where(eq(members.vkUserId, userId))
    .orderBy(desc(members.lastMessageAt))
    .limit(1);
  const stored = rows[0]?.displayName;
  if (stored && stored !== `id${userId}`) return stored;

  const cfg = await getConfig();
  const client = createVkClient({ token: cfg.resolvedToken, apiVersion: cfg.apiVersion });
  const user = await fetchUser(client, String(userId));
  return user ? vkUserName(user) : `id${userId}`;
}

/** Полный отчёт о блокировках пользователя. */
export async function getBanReport(userId: number, nameHint?: string): Promise<BanReport> {
  const name = await resolveName(userId, nameHint);

  const global = await getActiveGlobalBan(userId);
  const purge = await getPurge(userId);

  const rows = await db
    .select({
      chatId: members.chatId,
      reason: members.banReason,
      until: members.banUntil,
      title: chats.title,
      category: chats.category,
      isDemo: chats.isDemo,
    })
    .from(members)
    .leftJoin(chats, eq(chats.chatId, members.chatId))
    .where(
      and(
        eq(members.vkUserId, userId),
        eq(members.isBanned, true),
        or(isNull(members.banUntil), sql`${members.banUntil} > now()`),
      ),
    )
    .orderBy(desc(members.chatId));

  const allChats: BanEntry[] = rows.map((row) => ({
    chatId: row.chatId,
    title: row.title ?? `Беседа ${row.chatId}`,
    category: row.category ?? "",
    reason: row.reason,
    until: row.until,
  }));

  const playersChats = allChats.filter(
    (entry) => entry.category.trim().toLowerCase() === PLAYERS_CATEGORY,
  );

  return {
    userId,
    name,
    global: global
      ? { reason: global.reason, until: global.expiresAt, byName: global.bannedByName }
      : null,
    purge: purge ? { reason: purge.reason, at: purge.createdAt, byName: purge.issuedByName } : null,
    playersChats,
    allChats,
  };
}

function formatUntil(date: Date | null): string {
  if (!date) return "навсегда";
  return `до ${date.toLocaleString("ru-RU", { day: "2-digit", month: "2-digit", year: "numeric", hour: "2-digit", minute: "2-digit" })}`;
}

/** Текст ответа для чата (формат из ТЗ). */
export function renderBanReport(report: BanReport): string {
  const lines: string[] = [];
  lines.push("🔒 Информация о блокировках");
  lines.push(`Пользователь: ${report.name} (id${report.userId})`);
  lines.push("");

  lines.push(
    report.global
      ? `Блокировка во всех беседах — Есть, ${formatUntil(report.global.until)}${
          report.global.reason ? ` · причина: ${report.global.reason}` : ""
        }`
      : "Блокировка во всех беседах — Нету",
  );

  lines.push(
    report.playersChats.length > 0
      ? `Блокировка в беседах игроков — ${report.playersChats.length} ${plural(
          report.playersChats.length,
          "беседа",
          "беседы",
          "бесед",
        )}: ${report.playersChats.map((entry) => `«${entry.title}»`).join(", ")}`
      : "Блокировка в беседах игроков — Нету",
  );

  if (report.allChats.length === 0) {
    lines.push("Блокировки в беседах: Нету");
  } else {
    lines.push(`Блокировки в беседах: ${report.allChats.length}`);
    report.allChats.slice(0, 12).forEach((entry, index) => {
      const category = entry.category ? ` [${entry.category}]` : "";
      const reason = entry.reason ? ` · причина: ${entry.reason}` : "";
      lines.push(`${index + 1}. «${entry.title}»${category} — ${formatUntil(entry.until)}${reason}`);
    });
    if (report.allChats.length > 12) {
      lines.push(`… и ещё ${report.allChats.length - 12}`);
    }
  }

  // Эта строка появляется только если на человеке есть глобальная чистка (/гбанпл),
  // поэтому привычный формат отчёта не меняется.
  if (report.purge) {
    lines.push(
      `Глобальная чистка (гбанпл) — Есть${report.purge.reason ? ` · причина: ${report.purge.reason}` : ""}`,
    );
  }

  return lines.join("\n");
}

function plural(count: number, one: string, few: string, many: string): string {
  const mod10 = count % 10;
  const mod100 = count % 100;
  if (mod10 === 1 && mod100 !== 11) return one;
  if (mod10 >= 2 && mod10 <= 4 && (mod100 < 10 || mod100 >= 20)) return few;
  return many;
}
