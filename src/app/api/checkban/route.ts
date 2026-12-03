import { getBanReport, listGlobalBans, renderBanReport, PLAYERS_CATEGORY } from "@/lib/bans";
import { ensureDemoData } from "@/lib/demo";
import { listPurges } from "@/lib/purge";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

/** Отчёт о блокировках пользователя: !чекбан в чате и та же форма в панели. */
export async function GET(request: Request) {
  await ensureDemoData();
  const url = new URL(request.url);
  const userId = Number(url.searchParams.get("userId"));

  if (!Number.isFinite(userId) || userId <= 0) {
    return Response.json({ ok: false, error: "userId обязателен" }, { status: 400 });
  }

  const report = await getBanReport(userId, url.searchParams.get("name") ?? undefined);

  return Response.json({
    ok: true,
    report,
    text: renderBanReport(report),
    playersCategory: PLAYERS_CATEGORY,
  });
}

/** Список глобальных блокировок. */
export async function POST() {
  await ensureDemoData();
  const rows = await listGlobalBans();
  const purges = await listPurges();
  return Response.json({ ok: true, bans: rows, purges });
}
