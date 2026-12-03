import { getConfig } from "@/lib/config";
import { ensureChat, runDashboardAction } from "@/lib/moderation";
import { syncChatFromVk } from "@/lib/sync";
import type { CommandName } from "@/lib/commands";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

type Body = {
  chatId?: number;
  action?: CommandName | "unmute";
  targetUserId?: number;
  reason?: string;
  durationSeconds?: number | null;
  sync?: boolean;
};

export async function POST(request: Request) {
  let body: Body = {};
  try {
    body = (await request.json()) as Body;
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

  if (!body.action) {
    return Response.json({ ok: false, error: "action обязателен" }, { status: 400 });
  }

  if (!body.targetUserId || !Number.isFinite(Number(body.targetUserId))) {
    return Response.json({ ok: false, error: "targetUserId обязателен" }, { status: 400 });
  }

  await ensureChat(chatId, undefined, { activate: true });
  const cfg = await getConfig();

  const result = await runDashboardAction({
    chatId,
    action: body.action,
    targetRef: String(body.targetUserId),
    reason: body.reason ?? "",
    durationSeconds: body.durationSeconds ?? null,
    dryRun: !cfg.hasToken,
  });

  return Response.json({
    ok: true,
    replies: result.replies,
    actions: result.actions,
    simulated: result.simulated,
  });
}
