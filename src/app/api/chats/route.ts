import { and, desc, eq, sql } from "drizzle-orm";
import { db } from "@/db";
import { chats, members } from "@/db/schema";
import { ensureDemoData } from "@/lib/demo";
import { discoverChats } from "@/lib/sync";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

export async function GET() {
  await ensureDemoData();
  const rows = await db
    .select({
      chatId: chats.chatId,
      title: chats.title,
      isDemo: chats.isDemo,
      lastActivityAt: chats.lastActivityAt,
      total: sql<number>`count(${members.id})::int`,
      active: sql<number>`count(*) filter (where ${members.isMember} = true)::int`,
      muted: sql<number>`count(*) filter (where ${members.muteUntil} is not null and ${members.muteUntil} > now())::int`,
      banned: sql<number>`count(*) filter (where ${members.isBanned} = true)::int`,
      warns: sql<number>`coalesce(sum(${members.warns}), 0)::int`,
    })
    .from(chats)
    .leftJoin(members, eq(members.chatId, chats.chatId))
    .groupBy(chats.chatId, chats.title, chats.isDemo, chats.lastActivityAt)
    .orderBy(desc(chats.lastActivityAt));

  return Response.json({ ok: true, chats: rows });
}

export async function POST(request: Request) {
  let body: { chatId?: number; title?: string; discover?: boolean; category?: string } = {};
  try {
    body = (await request.json()) as typeof body;
  } catch {
    body = {};
  }

  if (body.discover) {
    const result = await discoverChats();
    return Response.json(result);
  }

  const chatId = Number(body.chatId);

  // Категория беседы (например, «игроки») — участвует в отчёте !чекбан.
  if (typeof body.category === "string") {
    if (!Number.isFinite(chatId) || chatId <= 0) {
      return Response.json({ ok: false, error: "chatId обязателен" }, { status: 400 });
    }
    const category = body.category.trim().slice(0, 40);
    const existing = await db.select().from(chats).where(eq(chats.chatId, chatId)).limit(1);
    if (existing[0]) {
      const updated = await db
        .update(chats)
        .set({ category })
        .where(eq(chats.chatId, chatId))
        .returning();
      return Response.json({ ok: true, chat: updated[0] ?? existing[0] });
    }
    const inserted = await db
      .insert(chats)
      .values({ chatId, title: body.title?.trim() || `Беседа ${chatId}`, category })
      .onConflictDoNothing()
      .returning();
    return Response.json({ ok: true, chat: inserted[0] ?? null });
  }
  if (!Number.isFinite(chatId) || chatId <= 0) {
    return Response.json({ ok: false, error: "укажите числовой идентификатор беседы" }, { status: 400 });
  }

  const existing = await db.select().from(chats).where(eq(chats.chatId, chatId)).limit(1);
  if (existing[0]) {
    return Response.json({ ok: true, chat: existing[0], created: false });
  }

  const inserted = await db
    .insert(chats)
    .values({ chatId, title: body.title?.trim() || `Беседа ${chatId}` })
    .onConflictDoNothing()
    .returning();

  return Response.json({ ok: true, chat: inserted[0] ?? null, created: true });
}

export async function DELETE(request: Request) {
  const url = new URL(request.url);
  const chatId = Number(url.searchParams.get("chatId"));
  if (!Number.isFinite(chatId) || chatId <= 0) {
    return Response.json({ ok: false, error: "chatId обязателен" }, { status: 400 });
  }
  await db.delete(members).where(eq(members.chatId, chatId));
  const deleted = await db.delete(chats).where(and(eq(chats.chatId, chatId))).returning();
  return Response.json({ ok: true, deleted: deleted.length });
}
