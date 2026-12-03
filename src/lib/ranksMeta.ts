import { commandSpec, type CommandName } from "@/lib/commands";

/**
 * Шесть уровней административных прав в беседе (чистые данные,
 * без обращения к базе — можно импортировать в клиентских компонентах).
 *
 * 0 — участник
 * 1 — Младший Модератор      /мод
 * 2 — Старший Модератор      /смод
 * 3 — Администратор          /админ
 * 4 — Старший Администратор  /садмин
 * 5 — Руководитель Модерации /рук
 * 6 — Владелец беседы        только по роли creator в ВКонтакте
 */

export type RankKey =
  | "member"
  | "junior_mod"
  | "senior_mod"
  | "admin"
  | "senior_admin"
  | "mod_head"
  | "group_owner";

export type Rank = {
  key: RankKey;
  level: number;
  title: string;
  short: string;
  grantCommand: string | null;
  grantBy: string;
};

export const RANKS: Rank[] = [
  { key: "member", level: 0, title: "Участник", short: "участник", grantCommand: null, grantBy: "—" },
  {
    key: "junior_mod",
    level: 1,
    title: "Младший Модератор",
    short: "мл. модератор",
    grantCommand: "/мод",
    grantBy: "Администратор (3)",
  },
  {
    key: "senior_mod",
    level: 2,
    title: "Старший Модератор",
    short: "ст. модератор",
    grantCommand: "/смод",
    grantBy: "Администратор (3)",
  },
  {
    key: "admin",
    level: 3,
    title: "Администратор",
    short: "администратор",
    grantCommand: "/админ",
    grantBy: "Руководитель Модерации (5)",
  },
  {
    key: "senior_admin",
    level: 4,
    title: "Старший Администратор",
    short: "ст. администратор",
    grantCommand: "/садмин",
    grantBy: "Руководитель Модерации (5)",
  },
  {
    key: "mod_head",
    level: 5,
    title: "Руководитель Модерации",
    short: "руководитель",
    grantCommand: "/рук",
    grantBy: "Владелец беседы (6)",
  },
  {
    key: "group_owner",
    level: 6,
    title: "Владелец беседы",
    short: "владелец беседы",
    grantCommand: null,
    grantBy: "только по роли creator в ВКонтакте",
  },
];

const LEGACY_LEVELS: Record<string, number> = {
  member: 0,
  junior_mod: 1,
  senior_mod: 2,
  moderator: 2, // значение из ранних версий
  admin: 3,
  senior_admin: 4,
  mod_head: 5,
  group_owner: 6,
};

/** Числовой уровень роли (0–6). */
export function rankLevel(role: string | null | undefined): number {
  if (!role) return 0;
  return LEGACY_LEVELS[role] ?? 0;
}

export function rankByKey(key: string): Rank {
  return RANKS.find((rank) => rank.key === key) ?? RANKS[0];
}

export function rankOfLevel(level: number): Rank {
  return RANKS.find((rank) => rank.level === level) ?? RANKS[0];
}

export function rankTitle(role: string | null | undefined): string {
  return rankOfLevel(rankLevel(role)).title;
}

/** Минимальный уровень прав для команды. */
export function requiredLevelFor(command: CommandName): number {
  const spec = commandSpec(command);
  // Глобальные команды закрыты глобальной ролью, а не уровнем в беседе.
  return spec.global || spec.minGlobalRole ? 0 : spec.level;
}

/** Уровень, необходимый, чтобы выдать указанный ранг. */
export function requiredLevelToGrant(targetLevel: number): number {
  if (targetLevel <= 2) return 3; // Администратор выдаёт модераторские ранги
  if (targetLevel <= 4) return 5; // Руководитель выдаёт админские ранги
  if (targetLevel === 5) return 6; // Руководителя — только Владелец беседы
  return 7; // 6-й уровень командами не выдаётся
}

/** Цвет пилюли для уровня. */
export function rankTone(level: number): "neutral" | "info" | "warn" | "ok" | "violet" | "danger" {
  if (level >= 6) return "danger";
  if (level === 5) return "violet";
  if (level >= 3) return "info";
  if (level >= 1) return "warn";
  return "neutral";
}
