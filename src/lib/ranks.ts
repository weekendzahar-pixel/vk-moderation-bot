import { eq } from "drizzle-orm";
import { db } from "@/db";
import { botConfig, members, type MemberRow } from "@/db/schema";
import { getConfig, type ModerationConfig } from "@/lib/config";
import { createVkClient, fetchGroupCreatorId } from "@/lib/vk";
import { getGlobalRole, globalRoleMeta } from "@/lib/globalRoles";

import { rankLevel, type Rank, type RankKey } from "@/lib/ranksMeta";

export {
  RANKS,
  rankByKey,
  rankLevel,
  rankOfLevel,
  rankTitle,
  requiredLevelFor,
  requiredLevelToGrant,
  rankTone,
  type Rank,
  type RankKey,
} from "@/lib/ranksMeta";

/* --------------------------------------------------- владелец сообщества */

let cachedCreator: { id: number; at: number } | null = null;

/**
 * Настоящий владелец сообщества (роль creator в VK).
 * Кэшируется в bot_config.group_owner_id; обновляется при `force`.
 */
export async function getGroupOwnerId(options: { force?: boolean } = {}): Promise<number> {
  const cfg = await getConfig();
  if (!options.force && cfg.groupOwnerId > 0) return cfg.groupOwnerId;

  if (cachedCreator && Date.now() - cachedCreator.at < 60_000 && !options.force) {
    return cachedCreator.id;
  }

  const groupId = await getGroupId(cfg);
  if (!groupId) return cfg.groupOwnerId;

  const client = createVkClient({ token: cfg.resolvedToken, apiVersion: cfg.apiVersion });
  const creatorId = await fetchGroupCreatorId(client, groupId);
  if (!creatorId) return cfg.groupOwnerId;

  await db
    .update(botConfig)
    .set({ groupOwnerId: creatorId, updatedAt: new Date() })
    .where(eq(botConfig.id, 1));
  cachedCreator = { id: creatorId, at: Date.now() };
  return creatorId;
}

async function getGroupId(cfg: ModerationConfig): Promise<number | null> {
  const { pollState } = await import("@/db/schema");
  const rows = await db.select().from(pollState).where(eq(pollState.id, 1)).limit(1);
  return rows[0]?.groupId ?? null;
}

/**
 * Владелец беседы (6-й уровень) получает ранг автоматически —
 * только если VK подтверждает роль creator.
 */
export async function applyGroupOwnerRole(
  chatId: number,
  userId: number,
): Promise<boolean> {
  const ownerId = await getGroupOwnerId();
  if (!ownerId || ownerId !== userId) return false;

  await db
    .insert(members)
    .values({ chatId, vkUserId: userId, displayName: `id${userId}`, role: "group_owner", isMember: true })
    .onConflictDoUpdate({
      target: [members.chatId, members.vkUserId],
      set: { role: "group_owner" },
    });
  return true;
}

/** Эффективный уровень участника: учитывает владельца бота. */
export function effectiveLevel(member: MemberRow, cfg: ModerationConfig): number {
  const stored = rankLevel(member.role);
  if (cfg.ownerId > 0 && member.vkUserId === cfg.ownerId) return Math.max(stored, 6);
  return stored;
}

/**
 * Уровень прав с учётом глобальных ролей:
 * Генеральный Директор — 6, Осн. Заместитель — 5, Заместитель — 4.
 */
export async function levelOf(member: MemberRow, cfg: ModerationConfig): Promise<number> {
  let level = effectiveLevel(member, cfg);
  const row = await getGlobalRole(member.vkUserId);
  if (row) {
    const meta = globalRoleMeta(row.role);
    if (meta) level = Math.max(level, meta.level);
  }
  return level;
}
