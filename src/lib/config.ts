import { eq } from "drizzle-orm";
import { db } from "@/db";
import { DEFAULT_INFO_TEXT } from "@/lib/infoText";
import { botConfig, type BotConfigRow } from "@/db/schema";

export type ModerationConfig = BotConfigRow & {
  hasToken: boolean;
  resolvedToken: string;
};

const DEFAULTS = {
  id: 1,
  communityToken: "",
  confirmCode: "modbot",
  apiSecret: "",
  apiVersion: "5.199",
  commandPrefix: "/",
  warnLimit: 3,
  warnAction: "mute",
  warnMuteSeconds: 600,
  defaultMuteSeconds: 600,
  autoModEnabled: true,
  forbiddenWords: "спам, реклама, мат",
  deleteMutedMessages: true,
  notifyOnAction: true,
  allowAllUsers: false,
  trustedUsers: "",
  pollEnabled: true,
  commandsEnabled: false,
  ownerId: 0,
  ownerName: "",
  groupOwnerId: 0,
  infoText: DEFAULT_INFO_TEXT,
};

/** Читает настройки, создавая строку по умолчанию при первом запуске. */
export async function getConfig(): Promise<ModerationConfig> {
  const rows = await db.select().from(botConfig).where(eq(botConfig.id, 1)).limit(1);
  let row = rows[0];

  if (!row) {
    const inserted = await db.insert(botConfig).values(DEFAULTS).onConflictDoNothing().returning();
    row = inserted[0] ?? (await db.select().from(botConfig).where(eq(botConfig.id, 1)).limit(1))[0];
  }

  if (!row) {
    row = { ...DEFAULTS, updatedAt: new Date() } as BotConfigRow;
  }

  const envToken = process.env.VK_COMMUNITY_TOKEN ?? process.env.VK_TOKEN ?? "";
  const resolvedToken = row.communityToken.trim() || envToken.trim();

  return {
    ...row,
    resolvedToken,
    hasToken: resolvedToken.length > 0,
  };
}

export type ConfigPatch = Partial<Omit<BotConfigRow, "id" | "updatedAt">>;

export async function updateConfig(patch: ConfigPatch): Promise<ModerationConfig> {
  await getConfig();
  const clean: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(patch)) {
    if (value === undefined) continue;
    clean[key] = value;
  }
  clean.updatedAt = new Date();

  await db.update(botConfig).set(clean).where(eq(botConfig.id, 1));
  return getConfig();
}

/** Список запрещённых слов (строка с запятыми / переносами строк). */
export function parseWordList(raw: string): string[] {
  return raw
    .split(/[\n,;]+/)
    .map((word) => word.trim().toLowerCase().replace(/ё/g, "е"))
    .filter((word) => word.length > 0);
}

/** Список доверенных id (строка с запятыми / переносами строк). */
export function parseIdList(raw: string): number[] {
  return raw
    .split(/[\n,;\s]+/)
    .map((value) => Number(value))
    .filter((value) => Number.isFinite(value) && value > 0);
}

const TIME_UNITS: Record<string, number> = {
  с: 1,
  sec: 1,
  secs: 1,
  м: 60,
  мин: 60,
  min: 60,
  mins: 60,
  ч: 3600,
  час: 3600,
  часа: 3600,
  часов: 3600,
  h: 3600,
  д: 86400,
  день: 86400,
  дн: 86400,
  дня: 86400,
  дней: 86400,
  d: 86400,
  w: 604800,
  нед: 604800,
  неделю: 604800,
};

/**
 * Парсит длительность: "10м", "2ч", "1д", "1ч30м", "45" (минуты),
 * "навсегда" / "perm" → 0 (бессрочно).
 */
export function parseDuration(input: string): number | null {
  const value = input.trim().toLowerCase();
  if (!value) return null;

  if (["навсегда", "вечно", "perm", "permanent", "inf", "0"].includes(value)) return 0;
  if (/^\d+$/.test(value)) return Number(value) * 60;

  const matches = [...value.matchAll(/(\d+)\s*(с|сек|sec|м|мин|min|ч|час|h|д|день|дн|d|нед|неделю|w)/g)];
  if (matches.length === 0) return null;

  let total = 0;
  for (const match of matches) {
    const amount = Number(match[1]);
    const unit = match[2];
    const multiplier = TIME_UNITS[unit] ?? 0;
    total += amount * multiplier;
  }
  return total > 0 ? total : 0;
}

function plural(count: number, one: string, few: string, many: string): string {
  const mod10 = count % 10;
  const mod100 = count % 100;
  if (mod10 === 1 && mod100 !== 11) return one;
  if (mod10 >= 2 && mod10 <= 4 && (mod100 < 10 || mod100 >= 20)) return few;
  return many;
}

/** Человекочитаемая длительность. */
export function formatDuration(seconds: number | null | undefined): string {
  if (seconds === null || seconds === undefined) return "—";
  if (seconds <= 0) return "навсегда";

  const days = Math.floor(seconds / 86400);
  const hours = Math.floor((seconds % 86400) / 3600);
  const minutes = Math.floor((seconds % 3600) / 60);
  const secs = seconds % 60;

  const parts: string[] = [];
  if (days > 0) parts.push(`${days} ${plural(days, "день", "дня", "дней")}`);
  if (hours > 0) parts.push(`${hours} ${plural(hours, "час", "часа", "часов")}`);
  if (minutes > 0) parts.push(`${minutes} ${plural(minutes, "минута", "минуты", "минут")}`);
  if (secs > 0 && parts.length === 0) parts.push(`${secs} ${plural(secs, "секунда", "секунды", "секунд")}`);
  return parts.length > 0 ? parts.join(" ") : "0 секунд";
}

export function pluralWord(count: number, one: string, few: string, many: string): string {
  return plural(count, one, few, many);
}
