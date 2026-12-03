import { getConfig } from "@/lib/config";
import { ensurePollLoop, getPollerStatus, runPollCycle } from "@/lib/poller";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";
export const maxDuration = 60;

/**
 * Один ручной цикл Long Poll. Фоновый цикл и так крутится постоянно
 * (см. instrumentation.ts) — этот endpoint нужен для проверки и отладки.
 */
export async function POST(request: Request) {
  // На случай, если фоновый цикл ещё не поднялся (например, после рестарта).
  await ensurePollLoop();

  let body: { wait?: number } = {};
  try {
    body = (await request.json()) as { wait?: number };
  } catch {
    body = {};
  }

  const result = await runPollCycle({ wait: body.wait ?? 15 });

  return Response.json({
    ok: result.status.mode === "live",
    processed: result.processed,
    updates: result.updates,
    skipped: result.skipped ?? null,
    status: result.status,
  });
}

export async function GET() {
  await ensurePollLoop();
  const cfg = await getConfig();

  return Response.json({
    ok: true,
    hasToken: cfg.hasToken,
    pollEnabled: cfg.pollEnabled,
    commandsEnabled: cfg.commandsEnabled,
    status: getPollerStatus(),
  });
}
