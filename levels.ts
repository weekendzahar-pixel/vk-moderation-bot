import { and, eq, sql } from "drizzle-orm";
import { db } from "@/db";
import { chatXp, type ChatXpRow } from "@/db/schema";

/**
 * Система уровней в беседе.
 *
 * XP только за сообщения в чате:
 *   +1  за каждое сообщение
 *   +5  за первое сообщение за день («первый вход»)
 *   +10 бонус за каждые 10 сообщений
 *
 * Уровень N требует 50 × N² XP (1 → 50, 2 → 200, 3 → 450, 4 → 800 …).
 */

export const XP_PER_MESSAGE = 1;
export const XP_DAILY_BONUS = 5;
export const XP_STREAK_EVERY = 10;
export const XP_STREAK_BONUS = 10;
export const XP_LEVEL_FACTOR = 50;

const DAY_TIMEZONE = "Europe/Moscow";
const BAR_BLOCKS = 10;
const LINE = "━━━━━━━━━━━━━━━━━━";

/** Сколько XP нужно, чтобы достичь уровня. */
export function xpForLevel(level: number): number {
  if (level <= 0) return 0;
  return XP_LEVEL_FACTOR * level * level;
}

/** Текущий уровень по сумме XP (0 — пока не набрано 50 XP). */
export function levelForXp(xp: number): number {
  const safe = Math.max(0, Math.floor(xp));
  let level = Math.floor(Math.sqrt(safe / XP_LEVEL_FACTOR));
  while (xpForLevel(level + 1) <= safe) level += 1;
  while (level > 0 && xpForLevel(level) > safe) level -= 1;
  return level;
}

export type LevelProgress = {
  level: number;
  xp: number;
  /** XP, с которого начался текущий уровень. */
  start: number;
  /** XP, нужный для следующего уровня. */
  next: number;
  /** (xp − start) / (next − start), целые проценты 0–99. */
  percent: number;
  filled: number;
  bar: string;
  toNext: number;
};

export function levelProgress(xp: number): LevelProgress {
  const safe = Math.max(0, Math.floor(xp));
  const level = levelForXp(safe);
  const start = xpForLevel(level);
  const next = xpForLevel(level + 1);
  const span = next - start;
  const ratio = span > 0 ? (safe - start) / span : 0;
  const percent = Math.max(0, Math.min(99, Math.floor(ratio * 100)));
  const filled = Math.floor(percent / 10);
  return {
    level,
    xp: safe,
    start,
    next,
    percent,
    filled,
    bar: "█".repeat(filled) + "░".repeat(BAR_BLOCKS - filled),
    toNext: Math.max(0, next - safe),
  };
}

/** Дата для «первого входа за день» — по московскому времени. */
export function dayKey(date: Date = new Date()): string {
  return new Intl.DateTimeFormat("sv-SE", {
    timeZone: DAY_TIMEZONE,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(date);
}

export type XpAward = {
  gained: number;
  base: number;
  dailyBonus: number;
  streakBonus: number;
  xp: number;
  messages: number;
  oldLevel: number;
  newLevel: number;
  leveledUp: boolean;
};

/** Начисляет XP за одно обычное сообщение. */
export async function awardMessageXp(
  chatId: number,
  userId: number,
  now: Date = new Date(),
): Promise<XpAward> {
  const today = dayKey(now);

  await db.insert(chatXp).values({ chatId, vkUserId: userId }).onConflictDoNothing();

  const selected = await db
    .select()
    .from(chatXp)
    .where(and(eq(chatXp.chatId, chatId), eq(chatXp.vkUserId, userId)))
    .limit(1);
  const before = selected[0] as ChatXpRow;

  const messagesAfter = before.messages + 1;
  const dailyBonus = before.lastActiveDay !== today ? XP_DAILY_BONUS : 0;
  const streakBonus = messagesAfter % XP_STREAK_EVERY === 0 ? XP_STREAK_BONUS : 0;
  const gained = XP_PER_MESSAGE + dailyBonus + streakBonus;

  const updated = await db
    .update(chatXp)
    .set({
      xp: sql`${chatXp.xp} + ${gained}`,
      messages: sql`${chatXp.messages} + 1`,
      lastActiveDay: today,
      updatedAt: now,
    })
    .where(and(eq(chatXp.chatId, chatId), eq(chatXp.vkUserId, userId)))
    .returning();

  const after = updated[0] ?? { ...before, xp: before.xp + gained, messages: messagesAfter };
  const oldLevel = levelForXp(before.xp);
  const newLevel = levelForXp(after.xp);

  if (after.level !== newLevel) {
    await db
      .update(chatXp)
      .set({ level: newLevel })
      .where(and(eq(chatXp.chatId, chatId), eq(chatXp.vkUserId, userId)));
  }

  return {
    gained,
    base: XP_PER_MESSAGE,
    dailyBonus,
    streakBonus,
    xp: after.xp,
    messages: after.messages,
    oldLevel,
    newLevel,
    leveledUp: newLevel > oldLevel,
  };
}

export async function getUserXp(chatId: number, userId: number): Promise<{ xp: number; messages: number }> {
  const rows = await db
    .select({ xp: chatXp.xp, messages: chatXp.messages })
    .from(chatXp)
    .where(and(eq(chatXp.chatId, chatId), eq(chatXp.vkUserId, userId)))
    .limit(1);
  return rows[0] ?? { xp: 0, messages: 0 };
}

/** Ник из VK: только латиница/цифры/точка/подчёркивание и не «id123». */
export function cleanUsername(screenName: string | null | undefined): string | null {
  const value = (screenName ?? "").trim();
  if (!value) return null;
  if (!/^[A-Za-z0-9_.]+$/.test(value)) return null;
  if (/^(id|club|public|event)\d+$/i.test(value)) return null;
  return value;
}

/** Поздравление с новым уровнем. */
export function renderLevelUp(mentionText: string, award: XpAward): string {
  const progress = levelProgress(award.xp);
  const lines = [
    `🎉 Поздравляем, ${mentionText}!`,
    `🏆 Новый уровень — ${award.newLevel}-й!`,
    `⭐ ${award.xp} XP · до ${award.newLevel + 1}-го уровня: ${progress.toNext} XP`,
  ];
  return lines.join("\n");
}

/** Карточка статистики для команды /стата. */
export function renderStatsCard(params: {
  name: string;
  userId: number;
  username: string | null;
  xp: number;
  messages: number;
  roleLines: string[];
}): string {
  const progress = levelProgress(params.xp);
  const [roleMain, ...roleExtra] = params.roleLines.length > 0 ? params.roleLines : ["Участник"];

  const lines = [
    LINE,
    `👤 ${params.name}`,
    `🆔 ID${params.userId}`,
    ...(params.username ? [`@${params.username}`] : []),
    LINE,
    `🏆 Уровень ${progress.level}`,
    `[${progress.bar}] ${progress.percent}%`,
    `⭐ ${progress.xp} / ${progress.next} XP`,
    `До ${progress.level + 1}-го уровня: ${progress.toNext} XP`,
    LINE,
    `🛡️ Роль: ${roleMain}`,
    ...roleExtra,
    LINE,
    `💬 Сообщений: ${params.messages}`,
  ];
  return lines.join("\n");
}
