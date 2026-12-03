import { NextRequest } from "next/server";
import { db } from "@/db";
import { vkEvents } from "@/db/schema";
import { getConfig } from "@/lib/config";
import { processMenuEvent } from "@/lib/menu";
import { processMessage } from "@/lib/moderation";
import { extractReplyMessage, extractReplyTargetId, extractReplyText } from "@/lib/vk";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

type VkCallbackBody = {
  type?: string;
  group_id?: number;
  secret?: string;
  object?: { message?: Record<string, unknown> } & Record<string, unknown>;
};

async function readBody(request: NextRequest): Promise<VkCallbackBody> {
  const contentType = request.headers.get("content-type") ?? "";
  try {
    const raw = await request.text();
    if (raw.trim().length === 0) return {};
    if (contentType.includes("application/json")) {
      return JSON.parse(raw) as VkCallbackBody;
    }
    const params = new URLSearchParams(raw);
    const nested = params.get("object[message]");
    if (nested) {
      return {
        type: params.get("type") ?? undefined,
        group_id: params.get("group_id") ? Number(params.get("group_id")) : undefined,
        secret: params.get("secret") ?? undefined,
        object: { message: (JSON.parse(nested) as Record<string, unknown>) },
      };
    }
    return JSON.parse(raw) as VkCallbackBody;
  } catch {
    return {};
  }
}

function num(value: unknown): number | null {
  if (typeof value === "number" && Number.isFinite(value)) return value;
  if (typeof value === "string" && value.trim() !== "" && Number.isFinite(Number(value))) {
    return Number(value);
  }
  return null;
}

export async function POST(request: NextRequest) {
  const body = await readBody(request);
  const cfg = await getConfig();

  // Подтверждение адреса сервера при добавлении Callback API.
  if (body.type === "confirmation") {
    return new Response(cfg.confirmCode, { status: 200, headers: { "Content-Type": "text/plain" } });
  }

  if (cfg.apiSecret.trim().length > 0 && body.secret !== cfg.apiSecret) {
    return new Response("forbidden", { status: 403 });
  }

  const type = body.type ?? "unknown";

  // Логируем сырое событие (для отладки в панели).
  try {
    const message = body.object?.message ?? {};
    const peerId = num(message.peer_id);
    await db.insert(vkEvents).values({
      type,
      chatId: peerId && peerId > 2000000000 ? peerId - 2000000000 : null,
      fromUserId: num(message.from_id),
      payload: { group_id: body.group_id ?? null, object: body.object ?? null },
    });
  } catch {
    // логирование не должно ломать обработку
  }

  // Нажатие callback-кнопки меню /помощь.
  if (type === "message_event") {
    const event = (body.object ?? {}) as Record<string, unknown>;
    try {
      await processMenuEvent({
        peerId: num(event.peer_id) ?? 0,
        userId: num(event.user_id) ?? 0,
        eventId: typeof event.event_id === "string" ? event.event_id : null,
        conversationMessageId: num(event.conversation_message_id),
        payload: event.payload,
      });
    } catch (error) {
      console.error("menu event error", error);
    }
  }

  if (type === "message_new") {
    const message = body.object?.message ?? {};
    const action = (message.action ?? null) as { type?: string; member_id?: number } | null;

    try {
      await processMessage({
        peerId: num(message.peer_id) ?? 0,
        fromId: num(message.from_id) ?? 0,
        text: typeof message.text === "string" ? message.text : "",
        conversationMessageId: num(message.conversation_message_id),
        actionType: action?.type ?? null,
        actionMemberId: num(action?.member_id),
        replyToUserId: extractReplyTargetId(message),
        replyToText: extractReplyText(message),
        replyMessage: extractReplyMessage(message),
        source: "callback",
      });
    } catch (error) {
      console.error("moderation error", error);
    }
  }

  return new Response("ok", { status: 200, headers: { "Content-Type": "text/plain" } });
}

export async function GET() {
  const cfg = await getConfig();
  return Response.json({
    ok: true,
    hint: "Это endpoint для Callback API ВКонтакте. Укажите его в настройках сообщества.",
    confirmCode: cfg.confirmCode,
    hasToken: cfg.hasToken,
  });
}
