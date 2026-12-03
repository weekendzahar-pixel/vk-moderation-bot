import { and, eq } from "drizzle-orm";
import { db } from "@/db";
import { chats, members, modActions } from "@/db/schema";

export const DEMO_CHAT_ID = 42;

export const DEMO_MEMBERS: { id: number; name: string; role: "admin" | "moderator" | "member" }[] = [
  { id: 1001, name: "Аня Смирнова", role: "admin" },
  { id: 1002, name: "Борис Кузнецов", role: "member" },
  { id: 1003, name: "Вика Орлова", role: "member" },
  { id: 1004, name: "Глеб Титов", role: "member" },
];

/** Создаёт демо-беседу с участниками, чтобы панель не была пустой. */
export async function ensureDemoData(): Promise<void> {
  const existing = await db.select().from(chats).where(eq(chats.chatId, DEMO_CHAT_ID)).limit(1);
  if (existing[0]) {
    await seedMembers();
    return;
  }

  await db
    .insert(chats)
    .values({ chatId: DEMO_CHAT_ID, title: "Демо-беседа «Модерация»", isDemo: true })
    .onConflictDoNothing();

  await seedMembers();

  const already = await db
    .select({ id: modActions.id })
    .from(modActions)
    .where(eq(modActions.chatId, DEMO_CHAT_ID))
    .limit(1);
  if (already.length > 0) return;

  await db.insert(modActions).values([
    {
      chatId: DEMO_CHAT_ID,
      action: "warn",
      targetUserId: 1002,
      targetName: "Борис Кузнецов",
      actorUserId: 1001,
      actorName: "Аня Смирнова",
      reason: "флуд стикерами",
      source: "simulator",
      result: "local",
    },
    {
      chatId: DEMO_CHAT_ID,
      action: "mute",
      targetUserId: 1003,
      targetName: "Вика Орлова",
      actorUserId: 1001,
      actorName: "Аня Смирнова",
      reason: "спам ссылками",
      durationSeconds: 1800,
      expiresAt: new Date(Date.now() + 1800 * 1000),
      source: "simulator",
      result: "local",
    },
  ]);

  await db
    .update(members)
    .set({ warns: 1 })
    .where(and(eq(members.chatId, DEMO_CHAT_ID), eq(members.vkUserId, 1002)));
  await db
    .update(members)
    .set({
      muteUntil: new Date(Date.now() + 1800 * 1000),
      muteReason: "спам ссылками",
    })
    .where(and(eq(members.chatId, DEMO_CHAT_ID), eq(members.vkUserId, 1003)));
}

async function seedMembers(): Promise<void> {
  for (const person of DEMO_MEMBERS) {
    await db
      .insert(members)
      .values({
        chatId: DEMO_CHAT_ID,
        vkUserId: person.id,
        displayName: person.name,
        role: person.role,
        isMember: true,
      })
      .onConflictDoNothing();
  }
}

/** Полный сброс демо-беседы: варны, мьюты, баны и журнал. */
export async function resetDemoChat(): Promise<void> {
  await db.delete(modActions).where(eq(modActions.chatId, DEMO_CHAT_ID));
  await db.delete(members).where(eq(members.chatId, DEMO_CHAT_ID));
  await db.delete(chats).where(eq(chats.chatId, DEMO_CHAT_ID));
  await ensureDemoData();
}
