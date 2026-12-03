/**
 * Запускается при старте сервера Next.js. Здесь поднимаем постоянный
 * Long Poll: бот сам слушает сообщения сообщества, не дожидаясь
 * запросов из панели.
 */
export async function register() {
  if (process.env.NEXT_RUNTIME !== "nodejs") return;
  if (process.env.NEXT_PHASE === "phase-production-build") return;

  try {
    const { ensurePollLoop } = await import("./lib/poller");
    await ensurePollLoop();
  } catch (error) {
    console.error("failed to start long poll loop", error);
  }
}
