import { and, desc, eq, sql, type SQL } from "drizzle-orm";
import { db } from "@/db";
import { chats, modActions } from "@/db/schema";
import { ensureDemoData } from "@/lib/demo";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

export async function GET(request: Request) {
  await ensureDemoData();
  const url = new URL(request.url);
  const chatId = Number(url.searchParams.get("chatId")) || null;
  const action = url.searchParams.get("action");
  const limit = Math.min(Math.max(Number(url.searchParams.get("limit")) || 60, 1), 200);

  const filters: SQL[] = [];
  if (chatId && chatId > 0) filters.push(eq(modActions.chatId, chatId));
  if (action && action !== "all") filters.push(eq(modActions.action, action));

  const rows = await db
    .select({
      id: modActions.id,
      chatId: modActions.chatId,
      chatTitle: chats.title,
      action: modActions.action,
      targetUserId: modActions.targetUserId,
      targetName: modActions.targetName,
      actorUserId: modActions.actorUserId,
      actorName: modActions.actorName,
      reason: modActions.reason,
      durationSeconds: modActions.durationSeconds,
      expiresAt: modActions.expiresAt,
      source: modActions.source,
      result: modActions.result,
      errorText: modActions.errorText,
      createdAt: modActions.createdAt,
    })
    .from(modActions)
    .leftJoin(chats, eq(chats.chatId, modActions.chatId))
    .where(filters.length > 0 ? and(...filters) : undefined)
    .orderBy(desc(modActions.createdAt))
    .limit(limit);

  const [counts] = await db
    .select({
      total: sql<number>`count(*)::int`,
      kick: sql<number>`count(*) filter (where ${modActions.action} = 'kick')::int`,
      mute: sql<number>`count(*) filter (where ${modActions.action} = 'mute')::int`,
      unmute: sql<number>`count(*) filter (where ${modActions.action} = 'unmute')::int`,
      warn: sql<number>`count(*) filter (where ${modActions.action} = 'warn')::int`,
      unwarn: sql<number>`count(*) filter (where ${modActions.action} = 'unwarn')::int`,
      ban: sql<number>`count(*) filter (where ${modActions.action} = 'ban')::int`,
      unban: sql<number>`count(*) filter (where ${modActions.action} = 'unban')::int`,
      automod: sql<number>`count(*) filter (where ${modActions.action} = 'automod')::int`,
      delete: sql<number>`count(*) filter (where ${modActions.action} = 'delete')::int`,
    })
    .from(modActions)
    .where(chatId && chatId > 0 ? eq(modActions.chatId, chatId) : undefined);

  const chatOptions = await db
    .select({ chatId: chats.chatId, title: chats.title })
    .from(chats)
    .orderBy(desc(chats.lastActivityAt));

  return Response.json({ ok: true, actions: rows, counts, chatOptions });
}
