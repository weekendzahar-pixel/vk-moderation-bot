import { and, desc, eq, sql } from "drizzle-orm";
import { db } from "@/db";
import { chatXp, chats, members, modActions } from "@/db/schema";
import { levelForXp } from "@/lib/levels";
import { ensureDemoData } from "@/lib/demo";
import { ensureChat } from "@/lib/moderation";
import { syncChatFromVk } from "@/lib/sync";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

export async function GET(request: Request) {
  await ensureDemoData();
  const url = new URL(request.url);
  const chatId = Number(url.searchParams.get("chatId"));
  if (!Number.isFinite(chatId) || chatId <= 0) {
    return Response.json({ ok: false, error: "chatId обязателен" }, { status: 400 });
  }

  const [chat] = await db.select().from(chats).where(eq(chats.chatId, chatId)).limit(1);
  const rows = await db
    .select()
    .from(members)
    .where(eq(members.chatId, chatId))
    .orderBy(desc(members.isMember), desc(members.warns), desc(members.lastMessageAt), desc(members.vkUserId));

  const history = await db
    .select({
      id: modActions.id,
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
    .where(eq(modActions.chatId, chatId))
    .orderBy(desc(modActions.createdAt))
    .limit(20);

  // Уровни и опыт из системы XP.
  const xpRows = await db.select().from(chatXp).where(eq(chatXp.chatId, chatId));
  const xpByUser = new Map(xpRows.map((row) => [row.vkUserId, row]));
  const withXp = rows.map((row) => {
    const entry = xpByUser.get(row.vkUserId);
    const xp = entry?.xp ?? 0;
    return { ...row, xp, level: levelForXp(xp), xpMessages: entry?.messages ?? 0 };
  });

  return Response.json({ ok: true, chat: chat ?? null, members: withXp, history });
}

export async function POST(request: Request) {
  let body: { chatId?: number; title?: string; sync?: boolean; create?: boolean } = {};
  try {
    body = (await request.json()) as typeof body;
  } catch {
    body = {};
  }

  const chatId = Number(body.chatId);
  if (!Number.isFinite(chatId) || chatId <= 0) {
    return Response.json({ ok: false, error: "chatId обязателен" }, { status: 400 });
  }

  if (body.sync) {
    const result = await syncChatFromVk(chatId);
    return Response.json({ ...result, ok: result.ok });
  }

  const chat = await ensureChat(chatId, body.title, { activate: true });
  const [count] = await db
    .select({ total: sql<number>`count(*)::int` })
    .from(members)
    .where(and(eq(members.chatId, chatId), eq(members.isMember, true)));

  return Response.json({ ok: true, chat, members: count?.total ?? 0 });
}
