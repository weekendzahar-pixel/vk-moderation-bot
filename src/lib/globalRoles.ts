import { desc, eq } from "drizzle-orm";
import { db } from "@/db";
import { globalRoles } from "@/db/schema";
import { getConfig } from "@/lib/config";

export type GlobalRoleKey = "general_director" | "main_deputy" | "deputy" | "tester";

export type GlobalRoleMeta = {
  key: GlobalRoleKey;
  title: string;
  short: string;
  /** Команда выдачи (только для ГД её нет — он один и он же владелец бота). */
  command: string | null;
  /** Какой эффективный уровень прав даёт роль в беседах. */
  level: number;
};

/**
 * Три глобальные роли. Выдаёт только Генеральный Директор —
 * он же владелец бота (aldanovodintsovchernookiy, id 844764586).
 */
export const GLOBAL_ROLES: GlobalRoleMeta[] = [
  {
    key: "general_director",
    title: "Генеральный Директор",
    short: "ГД",
    command: null,
    level: 6,
  },
  {
    key: "main_deputy",
    title: "Осн. Заместитель Генерального Директора",
    short: "Осн. зам. ГД",
    command: "/основнойзаместитель",
    level: 5,
  },
  {
    key: "deputy",
    title: "Заместитель Генерального Директора",
    short: "зам. ГД",
    command: "/заместитель",
    level: 4,
  },
  {
    key: "tester",
    title: "Тестировщик",
    short: "тестировщик",
    command: "/тестировщик",
    level: 3,
  },
];

export type GlobalRoleRow = typeof globalRoles.$inferSelect;

export function globalRoleMeta(key: string): GlobalRoleMeta | null {
  return GLOBAL_ROLES.find((role) => role.key === key) ?? null;
}

export function globalRoleTitle(key: string): string {
  return globalRoleMeta(key)?.title ?? "";
}

export async function getGlobalRole(userId: number): Promise<GlobalRoleRow | null> {
  const rows = await db.select().from(globalRoles).where(eq(globalRoles.vkUserId, userId)).limit(1);
  return rows[0] ?? null;
}

/** Все глобальные роли: vkUserId → строка. */
export async function getGlobalRoleMap(): Promise<Map<number, GlobalRoleRow>> {
  const rows = await db.select().from(globalRoles);
  return new Map(rows.map((row) => [row.vkUserId, row]));
}

export async function listGlobalRoles(): Promise<GlobalRoleRow[]> {
  return db.select().from(globalRoles).orderBy(desc(globalRoles.createdAt)).limit(50);
}

/**
 * Выдать глобальную роль. Генеральный Директор может быть только один:
 * перед записью убираем роль у остальных.
 */
export async function setGlobalRole(params: {
  userId: number;
  role: GlobalRoleKey;
  grantedBy: number | null;
  grantedByName: string;
}): Promise<GlobalRoleRow> {
  if (params.role === "general_director") {
    const others = await db.select().from(globalRoles).where(eq(globalRoles.role, "general_director"));
    for (const row of others) {
      if (row.vkUserId !== params.userId) {
        await db.delete(globalRoles).where(eq(globalRoles.vkUserId, row.vkUserId));
      }
    }
  }

  const inserted = await db
    .insert(globalRoles)
    .values({
      vkUserId: params.userId,
      role: params.role,
      grantedBy: params.grantedBy,
      grantedByName: params.grantedByName,
    })
    .onConflictDoUpdate({
      target: globalRoles.vkUserId,
      set: {
        role: params.role,
        grantedBy: params.grantedBy,
        grantedByName: params.grantedByName,
        createdAt: new Date(),
      },
    })
    .returning();
  return inserted[0];
}

export async function removeGlobalRole(userId: number): Promise<GlobalRoleRow | null> {
  const deleted = await db.delete(globalRoles).where(eq(globalRoles.vkUserId, userId)).returning();
  return deleted[0] ?? null;
}

/**
 * Генеральный Директор — всегда владелец бота и всегда только один.
 * Подстраховка: при первом обращении создаём для него строку.
 */
export async function ensureGeneralDirector(): Promise<number> {
  const cfg = await getConfig();
  if (!cfg.ownerId) return 0;

  const existing = await getGlobalRole(cfg.ownerId);
  if (existing?.role === "general_director") return cfg.ownerId;

  await setGlobalRole({
    userId: cfg.ownerId,
    role: "general_director",
    grantedBy: null,
    grantedByName: "владелец бота",
  });
  return cfg.ownerId;
}
