import { and, desc, eq, gte, sql } from "drizzle-orm";
import { db } from "@/db";
import { chats, members, modActions, pollState } from "@/db/schema";
import { ensureDemoData } from "@/lib/demo";
import { getConfig } from "@/lib/config";
import { createVkClient, fetchGroupInfo } from "@/lib/vk";
import { ensurePollLoop, getPollerStatus } from "@/lib/poller";
import { ensureGeneralDirector, listGlobalRoles } from "@/lib/globalRoles";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

export async function GET() {
  await ensureDemoData();
  // Страховка: если фоновый Long Poll ещё не поднялся — поднимаем сейчас.
  await ensurePollLoop();
  // Генеральный Директор — всегда владелец бота и всегда только один.
  await ensureGeneralDirector();
  const cfg = await getConfig();
  const globalRoleRows = await listGlobalRoles();

  const [chatStats] = await db
    .select({
      chats: sql<number>`count(*)::int`,
    })
    .from(chats);

  const [memberStats] = await db
    .select({
      total: sql<number>`count(*)::int`,
      active: sql<number>`count(*) filter (where ${members.isMember} = true)::int`,
      muted: sql<number>`count(*) filter (where ${members.muteUntil} is not null and ${members.muteUntil} > now())::int`,
      banned: sql<number>`count(*) filter (where ${members.isBanned} = true)::int`,
      warns: sql<number>`coalesce(sum(${members.warns}), 0)::int`,
    })
    .from(members);

  const since = new Date(Date.now() - 24 * 3600 * 1000);
  const [actionStats] = await db
    .select({
      total: sql<number>`count(*)::int`,
      today: sql<number>`count(*) filter (where ${modActions.createdAt} >= ${since.toISOString()})::int`,
      kicks: sql<number>`count(*) filter (where ${modActions.action} = 'kick')::int`,
      mutes: sql<number>`count(*) filter (where ${modActions.action} = 'mute')::int`,
      warns: sql<number>`count(*) filter (where ${modActions.action} = 'warn')::int`,
      bans: sql<number>`count(*) filter (where ${modActions.action} = 'ban')::int`,
      automod: sql<number>`count(*) filter (where ${modActions.action} = 'automod')::int`,
    })
    .from(modActions);

  const recent = await db
    .select({
      id: modActions.id,
      chatId: modActions.chatId,
      chatTitle: chats.title,
      action: modActions.action,
      targetUserId: modActions.targetUserId,
      targetName: modActions.targetName,
      actorName: modActions.actorName,
      reason: modActions.reason,
      durationSeconds: modActions.durationSeconds,
      result: modActions.result,
      source: modActions.source,
      createdAt: modActions.createdAt,
    })
    .from(modActions)
    .leftJoin(chats, eq(chats.chatId, modActions.chatId))
    .orderBy(desc(modActions.createdAt))
    .limit(12);

  const chatList = await db
    .select({
      chatId: chats.chatId,
      title: chats.title,
      isDemo: chats.isDemo,
      lastActivityAt: chats.lastActivityAt,
      total: sql<number>`count(${members.id})::int`,
      muted: sql<number>`count(*) filter (where ${members.muteUntil} is not null and ${members.muteUntil} > now())::int`,
      banned: sql<number>`count(*) filter (where ${members.isBanned} = true)::int`,
      warns: sql<number>`coalesce(sum(${members.warns}), 0)::int`,
    })
    .from(chats)
    .leftJoin(members, and(eq(members.chatId, chats.chatId), eq(members.isMember, true)))
    .groupBy(chats.chatId, chats.title, chats.isDemo, chats.lastActivityAt)
    .orderBy(desc(chats.lastActivityAt))
    .limit(8);

  const [topWarned] = await db
    .select({
      vkUserId: members.vkUserId,
      displayName: members.displayName,
      chatId: members.chatId,
      warns: members.warns,
    })
    .from(members)
    .where(gte(members.warns, 1))
    .orderBy(desc(members.warns))
    .limit(5);

  const [poll] = await db.select().from(pollState).where(eq(pollState.id, 1)).limit(1);

  const group = cfg.hasToken
    ? await fetchGroupInfo(createVkClient({ token: cfg.resolvedToken, apiVersion: cfg.apiVersion }))
    : null;

  return Response.json({
    ok: true,
    group,
    globalRoles: globalRoleRows,
    config: {
      hasToken: cfg.hasToken,
      prefix: cfg.commandPrefix,
      warnLimit: cfg.warnLimit,
      warnAction: cfg.warnAction,
      autoModEnabled: cfg.autoModEnabled,
      autoModWords: cfg.forbiddenWords,
      allowAllUsers: cfg.allowAllUsers,
      notifyOnAction: cfg.notifyOnAction,
      defaultMuteSeconds: cfg.defaultMuteSeconds,
      pollEnabled: cfg.pollEnabled,
      commandsEnabled: cfg.commandsEnabled,
      ownerId: cfg.ownerId,
      ownerName: cfg.ownerName,
    },
    poller: getPollerStatus(),
    stats: {
      chats: chatStats?.chats ?? 0,
      members: memberStats?.total ?? 0,
      activeMembers: memberStats?.active ?? 0,
      muted: memberStats?.muted ?? 0,
      banned: memberStats?.banned ?? 0,
      warns: memberStats?.warns ?? 0,
      actions: actionStats?.total ?? 0,
      actionsToday: actionStats?.today ?? 0,
      kicks: actionStats?.kicks ?? 0,
      mutes: actionStats?.mutes ?? 0,
      warnActions: actionStats?.warns ?? 0,
      bans: actionStats?.bans ?? 0,
      automod: actionStats?.automod ?? 0,
    },
    recent,
    chats: chatList,
    topWarned: topWarned ? [topWarned] : [],
    longPoll: {
      lastRunAt: poll?.lastRunAt ?? null,
      processedCount: poll?.processedCount ?? 0,
    },
  });
}
