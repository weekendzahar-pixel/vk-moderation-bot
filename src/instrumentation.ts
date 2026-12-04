/**
 * Запускается при старте сервера Next.js. Здесь поднимаем постоянный
 * Long Poll: бот сам слушает сообщения сообщества, не дожидаясь
 * запросов из панели.
 */
export async function register() {
  // 1. Проверяем, что мы вообще на Node.js (а не на Edge runtime)
  if (process.env.NEXT_RUNTIME !== "nodejs") return;

  // 2. Проверяем, что сервер реально стартовал (в Railway всегда есть PORT)
  // Это защитит от запуска во время этапа сборки
  if (!process.env.PORT) return;

  console.log("INSTRUMENTATION REGISTER STARTED");

  try {
    const { ensurePollLoop } = await import("./lib/poller");
    console.log("STARTING POLL LOOP...");
    await ensurePollLoop();
    console.log("POLL LOOP STARTED SUCCESSFULLY");
  } catch (error) {
    console.error("FAILED TO START LONG POLL LOOP", error);
  }
}
