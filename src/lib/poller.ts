import { eq, sql } from "drizzle-orm";
import { db } from "@/db";
import { pollState, vkEvents } from "@/db/schema";
import { getConfig } from "@/lib/config";
import { processMessage } from "@/lib/moderation";
import { processMenuEvent } from "@/lib/menu";
import {
  createVkClient,
  ensureMessageEvents,
  extractReplyTargetId,
  extractReplyMessage,
  extractReplyText,
  fetchGroupInfo,
  getLongPollServer,
  pollLongPoll,
  type VkClient,
} from "@/lib/vk";

/**
 * Постоянный Long Poll.
 *
 * Один цикл: ждём события от VK до 25 секунд, обрабатываем их, сохраняем ts
 * и повторяем. Цикл стартует один раз на процесс сервера (см. instrumentation.ts
 * и /api/dashboard), состояние живёт в globalThis, поэтому переживает HMR.
 */

export type PollerMode = "live" | "paused" | "no-token" | "idle";

export type PollerStatus = {
  running: boolean;
  enabled: boolean;
  mode: PollerMode;
  lastCycleAt: string | null;
  cycles: number;
  messages: number;
  lastError: string | null;
};

type PollerState = { started: boolean; eventsEnsured: boolean; status: PollerStatus };

type PollerGlobal = typeof globalThis & { __vkLongPollPoller?: PollerState };

function state(): PollerState {
  const holder = globalThis as PollerGlobal;
  if (!holder.__vkLongPollPoller) {
    holder.__vkLongPollPoller = {
      started: false,
      eventsEnsured: false,
      status: {
        running: false,
        enabled: false,
        mode: "idle",
        lastCycleAt: null,
        cycles: 0,
        messages: 0,
        lastError: null,
      },
    };
  }
  return holder.__vkLongPollPoller;
}

export function getPollerStatus(): PollerStatus {
  return { ...state().status };
}

function setStatus(patch: Partial<PollerStatus>): PollerStatus {
  const current = state();
  current.status = { ...current.status, ...patch };
  return { ...current.status };
}

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/** Запускает фоновый цикл, если он ещё не запущен. Безопасно вызывать много раз. */
export async function ensurePollLoop(): Promise<void> {
  const current = state();
  if (current.started) return;
  // Во время сборки страниц фоновый опрос не нужен.
  if (process.env.NEXT_PHASE === "phase-production-build") return;

  current.started = true;
  void runLoop();
  await sleep(0);
}

async function runLoop(): Promise<void> {
  setStatus({ running: true });

  while (true) {
    try {
      await runPollCycle({ wait: 25 });
    } catch (error) {
      setStatus({
        running: true,
        mode: "idle",
        lastCycleAt: new Date().toISOString(),
        lastError: error instanceof Error ? error.message : String(error),
      });
      await sleep(5000);
      continue;
    }
    await sleep(1200);
  }
}

async function loadState() {
  const rows = await db.select().from(pollState).where(eq(pollState.id, 1)).limit(1);
  if (rows[0]) return rows[0];
  const inserted = await db.insert(pollState).values({ id: 1 }).onConflictDoNothing().returning();
  return inserted[0] ?? (await db.select().from(pollState).where(eq(pollState.id, 1)).limit(1))[0];
}

async function resolveGroupId(client: VkClient, groupId: number | null | undefined): Promise<number | null> {
  if (groupId) return groupId;
  const info = await fetchGroupInfo(client);
  if (!info) return null;
  await db
    .insert(pollState)
    .values({ id: 1, groupId: info.id })
    .onConflictDoUpdate({ target: pollState.id, set: { groupId: info.id } });
  return info.id;
}

function num(value: unknown): number | null {
  if (typeof value === "number" && Number.isFinite(value)) return value;
  if (typeof value === "string" && value.trim() !== "" && Number.isFinite(Number(value))) {
    return Number(value);
  }
  return null;
}

export type CycleResult = {
  processed: number;
  updates: number;
  status: PollerStatus;
  skipped?: string;
};

/** Один цикл Long Poll. Используется и фоновым циклом, и кнопкой в панели. */
export async function runPollCycle(options: { wait?: number } = {}): Promise<CycleResult> {
  const cfg = await getConfig();
  const client = createVkClient({ token: cfg.resolvedToken, apiVersion: cfg.apiVersion });
  const now = new Date().toISOString();

  if (client.dryRun) {
    const status = setStatus({
      running: true,
      enabled: false,
      mode: "no-token",
      lastCycleAt: now,
      lastError: null,
    });
    return { processed: 0, updates: 0, status, skipped: "токен сообщества не задан" };
  }

  if (!cfg.pollEnabled) {
    const status = setStatus({
      running: true,
      enabled: false,
      mode: "paused",
      lastCycleAt: now,
      lastError: null,
    });
    return { processed: 0, updates: 0, status, skipped: "Long Poll выключен в настройках" };
  }

  const wait = Math.min(Math.max(options.wait ?? 25, 1), 25);
  const saved = await loadState();
  const groupId = await resolveGroupId(client, saved?.groupId);
  if (!groupId) {
    const status = setStatus({
      running: true,
      enabled: true,
      mode: "no-token",
      lastCycleAt: now,
      lastError: "не удалось определить id сообщества по токену",
    });
    return { processed: 0, updates: 0, status, skipped: "нет id сообщества" };
  }

  // Кнопки меню /помощь работают через событие message_event — включаем его в Long Poll.
  const holder = state();
  if (!holder.eventsEnsured) {
    const ensured = await ensureMessageEvents(client, groupId);
    if (ensured.ok) holder.eventsEnsured = true;
    else console.error("ensureMessageEvents failed", ensured.error);
  }

  let server = saved?.server ?? "";
  let key = saved?.key ?? "";
  let ts = saved?.ts ?? "";

  if (!server || !key || !ts) {
    const longPollServer = await getLongPollServer(client, groupId);
    if (!longPollServer) {
      const status = setStatus({
        running: true,
        enabled: true,
        mode: "idle",
        lastCycleAt: now,
        lastError: "не удалось получить Long Poll сервер",
      });
      return { processed: 0, updates: 0, status, skipped: "нет Long Poll сервера" };
    }
    server = longPollServer.server;
    key = longPollServer.key;
    ts = longPollServer.ts;
  }

  const result = await pollLongPoll(client, server, key, ts, wait);
  let processed = 0;

  for (const update of result.updates) {
    // Нажатие callback-кнопки меню /помощь.
    if (update.type === "message_event") {
      const event = update.object as Record<string, unknown>;
      try {
        await processMenuEvent({
          peerId: num(event.peer_id) ?? 0,
          userId: num(event.user_id) ?? 0,
          eventId: typeof event.event_id === "string" ? event.event_id : null,
          conversationMessageId: num(event.conversation_message_id),
          payload: event.payload,
        });
        processed += 1;
      } catch (error) {
        console.error("menu event error", error);
      }
      continue;
    }

    if (update.type !== "message_new") continue;
    const message = (update.object as { message?: Record<string, unknown> }).message ?? {};
    const action = (message.action ?? null) as { type?: string; member_id?: number } | null;
    const peer = num(message.peer_id);

    try {
      await db.insert(vkEvents).values({
        type: update.type,
        chatId: peer && peer > 2000000000 ? peer - 2000000000 : null,
        fromUserId: num(message.from_id),
        payload: update.object as Record<string, unknown>,
      });
    } catch {
      // логирование не должно ломать цикл
    }

    try {
      await processMessage({
        peerId: peer ?? 0,
        fromId: num(message.from_id) ?? 0,
        text: typeof message.text === "string" ? message.text : "",
        conversationMessageId: num(message.conversation_message_id),
        actionType: action?.type ?? null,
        actionMemberId: num(action?.member_id),
        replyToUserId: extractReplyTargetId(message),
        replyToText: extractReplyText(message),
        replyMessage: extractReplyMessage(message),
        source: "longpoll",
      });
      processed += 1;
    } catch (error) {
      console.error("longpoll moderation error", error);
    }
  }

  let nextTs = result.ts ?? ts;
  if (result.failed === 2 || result.failed === 3) {
    const fresh = await getLongPollServer(client, groupId);
    if (fresh) {
      server = fresh.server;
      key = fresh.key;
      nextTs = fresh.ts;
    }
  }

  await db
    .insert(pollState)
    .values({ id: 1, server, key, ts: nextTs, groupId, lastRunAt: new Date(), processedCount: processed })
    .onConflictDoUpdate({
      target: pollState.id,
      set: {
        server,
        key,
        ts: nextTs,
        groupId,
        lastRunAt: new Date(),
        processedCount: sql`${pollState.processedCount} + ${processed}`,
      },
    });

  const previous = state().status;
  const status = setStatus({
    running: true,
    enabled: true,
    mode: "live",
    lastCycleAt: now,
    cycles: previous.cycles + 1,
    messages: previous.messages + processed,
    lastError: result.failed ? `long poll failed=${result.failed}` : null,
  });

  return { processed, updates: result.updates.length, status };
}
