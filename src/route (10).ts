import { and, desc, eq } from "drizzle-orm";
import { db } from "@/db";
import { chatMessages, chats, members } from "@/db/schema";
import { ensureDemoData, resetDemoChat } from "@/lib/demo";
import { processMenuEvent } from "@/lib/menu";
import { processMessage } from "@/lib/moderation";
import { peerFromChatId } from "@/lib/vk";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

type Body = {
  chatId?: number;
  fromId?: number;
  senderName?: string;
  text?: string;
  kind?: "message" | "invite" | "menu";
  invitedId?: number;
  /** Автор сообщения, на которое «ответили» командой (цель команды без @упоминания). */
  replyToId?: number;
  /** payload нажатой кнопки меню (kind: "menu"). */
  payload?: unknown;
  /** Текст сообщения, на которое «ответили» (replyToId) — для /баг и /редактирование. */
  replyText?: string;
  reset?: boolean;
};

export async function POST(request: Request) {
  let body: Body = {};
  try {
    body = (await request.json()) as Body;
  } catch {
    body = {};
  }

  const chatId = Number(body.chatId) || 42;
  await ensureDemoData();

  if (body.reset) {
    await resetDemoChat();
    return Response.json({
      ok: true,
      replies: ["♻️ Демо-беседа сброшена: варны, мьюты, баны и журнал очищены."],
      actions: [],
      members: await listMembers(chatId),
    });
  }

  const fromId = Number(body.fromId) || 1001;

  // Нажатие кнопки меню: та же логика, что и для настоящего message_event, но без вызовов VK.
  if (body.kind === "menu") {
    const menu = await processMenuEvent({
      peerId: peerFromChatId(chatId),
      userId: fromId,
      payload: body.payload,
      dryRun: true,
    });
    return Response.json({ ok: true, menu, members: await listMembers(chatId) });
  }
  const chatRow = await db.select().from(chats).where(eq(chats.chatId, chatId)).limit(1);
  const chatTitle = chatRow[0]?.title ?? `Беседа #${chatId}`;

  // «Ответ на сообщение»: берём последнее записанное сообщение выбранного участника,
  // чтобы /чистка в симуляторе действовала на настоящую запись из журнала.
  let replyMessage: { conversationMessageId: number | null; fromId: number | null; text: string | null } | null = null;
  const replyToId = Number(body.replyToId);
  if (replyToId > 0) {
    const last = await db
      .select({ cmid: chatMessages.conversationMessageId })
      .from(chatMessages)
      .where(and(eq(chatMessages.chatId, chatId), eq(chatMessages.fromUserId, replyToId)))
      .orderBy(desc(chatMessages.id))
      .limit(1);
    replyMessage = {
      conversationMessageId: last[0]?.cmid ?? Math.floor(Math.random() * 100000) + 1,
      fromId: replyToId,
      text: typeof body.replyText === "string" ? body.replyText : null,
    };
  }

  const result = await processMessage({
    peerId: peerFromChatId(chatId),
    fromId,
    text: body.text ?? "",
    senderName: body.senderName,
    conversationMessageId: Math.floor(Math.random() * 100000) + 1,
    actionType: body.kind === "invite" ? "chat_invite_user" : null,
    actionMemberId: body.kind === "invite" ? Number(body.invitedId) || fromId : null,
    replyToUserId: Number(body.replyToId) > 0 ? Number(body.replyToId) : null,
    replyMessage,
    replyToText: typeof body.replyText === "string" ? body.replyText : null,
    source: "simulator",
    dryRun: true,
  });

  return Response.json({
    ok: true,
    chatTitle,
    replies: result.replies,
    actions: result.actions,
    menus: result.menus,
    formats: result.formats,
    members: await listMembers(chatId),
  });
}

async function listMembers(chatId: number) {
  return db.select().from(members).where(eq(members.chatId, chatId));
}
