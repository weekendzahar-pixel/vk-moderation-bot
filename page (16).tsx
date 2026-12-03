"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { apiGet, apiPost, apiPut, Button, Card, Pill } from "@/components/ui";
import type { ReactNode } from "react";

type Member = {
  id: number;
  vkUserId: number;
  displayName: string;
  role: string;
  warns: number;
  muteUntil: string | null;
  isBanned: boolean;
  banUntil: string | null;
  isMember: boolean;
};

type KbButton = { action: { type: string; label: string; payload: string }; color?: string };
type Kb = { inline: boolean; buttons: KbButton[][] };
/** Жирный/курсивный фрагмент текста: смещения в кодовых единицах UTF-16, как в ВК. */
type RichItem = { type: string; offset: number; length: number };

type Bubble = {
  id: number;
  role: "user" | "bot";
  author: string;
  text: string;
  /** Inline-клавиатура под сообщением бота (меню /помощь). */
  keyboard?: Kb | null;
  /** Жирный шрифт, как в настоящем сообщении бота. */
  items?: RichItem[];
};

/** Стиль кнопки меню: тёмная «игровая» сетка с закруглениями. */
function menuButtonClass(color?: string): string {
  const base =
    "rounded-2xl px-3 py-3 text-sm font-semibold transition active:scale-[0.97] disabled:opacity-60";
  if (color === "primary") {
    return `${base} bg-gradient-to-b from-violet-500 to-indigo-700 text-white ring-1 ring-violet-300/60 shadow-[0_0_16px_rgba(139,92,246,0.55)]`;
  }
  if (color === "negative") {
    return `${base} bg-rose-950/70 text-rose-200 ring-1 ring-rose-700/60 hover:bg-rose-900/70`;
  }
  return `${base} bg-slate-800/90 text-slate-100 ring-1 ring-slate-600 hover:bg-slate-700 hover:ring-violet-400/60`;
}

// Команды хранятся без префикса — подставляем текущий («/» или «!»).
const QUICK: { label: string; cmd: string }[] = [
  { label: "помощь", cmd: "помощь" },
  { label: "игры", cmd: "игры" },
  { label: "стат", cmd: "стат" },
  { label: "пинг", cmd: "пинг" },
  { label: "банлист", cmd: "банлист" },
  { label: "ники", cmd: "ники" },
  { label: "стафф", cmd: "стафф" },
  { label: "глоброль", cmd: "глоброль" },
  { label: "гхелп", cmd: "гхелп" },
  { label: "гстафф", cmd: "гстафф" },
  { label: "новости", cmd: "новости Всем привет! Это тестовая рассылка." },
  { label: "аноним", cmd: "аноним ИТОГИ НЕДЕЛИ: 42 новости опубликовано." },
  { label: "списокновостей", cmd: "списокновостей" },
  { label: "чисткановости", cmd: "чисткановости 1" },
  { label: "хелп", cmd: "хелп" },
  { label: "чатид", cmd: "чатид" },
  { label: "чистка", cmd: "чистка" },
  { label: "массчистка", cmd: "массчистка 5" },
  { label: "настройки", cmd: "настройки" },
];

const QUICK_TARGET: { label: string; cmd: (id: number) => string }[] = [
  { label: "варн", cmd: (id) => `варн @id${id} спам` },
  { label: "мут 30м", cmd: (id) => `мут @id${id} 30м флуд` },
  { label: "мут навсегда", cmd: (id) => `мут @id${id} навсегда оскорбления` },
  { label: "анмут", cmd: (id) => `анмут @id${id}` },
  { label: "анварн", cmd: (id) => `анварн @id${id} все` },
  { label: "кик", cmd: (id) => `кик @id${id} нарушение правил` },
  { label: "бан", cmd: (id) => `бан @id${id} мультиаккаунт` },
  { label: "гбан", cmd: (id) => `гбан @id${id} спам` },
  { label: "гбанпл", cmd: (id) => `гбанпл @id${id} рассылка спама` },
  { label: "амнистия", cmd: (id) => `амнистия @id${id}` },
  { label: "разбан", cmd: (id) => `разбан @id${id}` },
  { label: "варны", cmd: (id) => `варны @id${id}` },
  { label: "ник", cmd: (id) => `ник ${id} Прозвище` },
  { label: "админ", cmd: (id) => `админ @id${id}` },
];

function renderMentions(text: string): string {
  return text.replace(/\[id(-?\d+)\|([^\]]+)\]/g, (_match, id, name) => `${name} (id${id})`);
}

/** Текст с выделениями: жирный и курсив — как их показывает ВК. */
function renderRich(text: string, items?: RichItem[]): ReactNode {
  if (!items || items.length === 0) return text;
  const sorted = [...items].sort((a, b) => a.offset - b.offset);
  const nodes: ReactNode[] = [];
  let position = 0;
  sorted.forEach((item, index) => {
    if (item.offset > position) nodes.push(text.slice(position, item.offset));
    const piece = text.slice(item.offset, item.offset + item.length);
    nodes.push(
      item.type === "italic" ? (
        <em key={index}>{piece}</em>
      ) : (
        <strong key={index} className="font-bold text-white">
          {piece}
        </strong>
      ),
    );
    position = item.offset + item.length;
  });
  if (position < text.length) nodes.push(text.slice(position));
  return nodes;
}

export default function SimulatorPage() {
  const [chatId, setChatId] = useState(42);
  const [chats, setChats] = useState<{ chatId: number; title: string }[]>([]);
  const [members, setMembers] = useState<Member[]>([]);
  const [fromId, setFromId] = useState(1001);
  const [targetId, setTargetId] = useState(1002);
  // Команда «ответом на сообщение»: 0 — обычное сообщение, иначе id автора исходного сообщения.
  const [replyTo, setReplyTo] = useState(0);
  const [text, setText] = useState("");
  const [bubbles, setBubbles] = useState<Bubble[]>([]);
  const [busy, setBusy] = useState(false);
  const [toast, setToast] = useState<string | null>(null);
  const [commandsEnabled, setCommandsEnabled] = useState<boolean | null>(null);
  const [prefix, setPrefix] = useState("/");
  const counter = useRef(1);

  const loadConfig = useCallback(async () => {
    const result = await apiGet<{ config: { commandsEnabled: boolean; commandPrefix: string } }>(
      "/api/config",
    );
    setCommandsEnabled(result.config.commandsEnabled);
    setPrefix(result.config.commandPrefix || "/");
  }, []);

  useEffect(() => {
    void loadConfig();
  }, [loadConfig]);

  async function enableCommands() {
    setBusy(true);
    await apiPut("/api/config", { commandsEnabled: true });
    setCommandsEnabled(true);
    setBubbles((prev) => [
      ...prev,
      {
        id: counter.current++,
        role: "bot",
        author: "ModBot",
        text: "✅ Реакция на команды включена из панели. Теперь бот отвечает в беседах.",
      },
    ]);
    setBusy(false);
  }

  const loadChats = useCallback(async () => {
    const result = await apiGet<{ chats: { chatId: number; title: string }[] }>("/api/chats");
    setChats(result.chats ?? []);
  }, []);

  const loadMembers = useCallback(async (id: number) => {
    const result = await apiGet<{ members: Member[] }>(`/api/members?chatId=${id}`);
    setMembers(result.members ?? []);
    if ((result.members ?? []).length > 0) {
      const actor = result.members.find((member) => member.role === "admin") ?? result.members[0];
      const target = result.members.find((member) => member.vkUserId !== actor.vkUserId) ?? result.members[0];
      setFromId(actor.vkUserId);
      setTargetId(target.vkUserId);
    }
  }, []);

  useEffect(() => {
    void loadChats();
  }, [loadChats]);

  useEffect(() => {
    void loadMembers(chatId);
  }, [chatId, loadMembers]);

  const senderName = members.find((member) => member.vkUserId === fromId)?.displayName ?? `id${fromId}`;

  async function push(kind: "message" | "invite", payload: string, invitedId?: number) {
    if (busy) return;
    setBusy(true);
    const userBubble: Bubble = {
      id: counter.current++,
      role: "user",
      author: senderName,
      text:
        kind === "invite"
          ? `пригласил(а) id${invitedId ?? fromId}`
          : replyTo
            ? `↩ в ответ на ${members.find((member) => member.vkUserId === replyTo)?.displayName ?? `id${replyTo}`}:\n${payload}`
            : payload,
    };
    setBubbles((prev) => [...prev, userBubble]);

    try {
      const result = await apiPost<{
        replies: string[];
        menus?: { index: number; keyboard: Kb }[];
        formats?: { index: number; items: RichItem[] }[];
        members: Member[];
      }>("/api/simulate", {
        chatId,
        fromId,
        senderName,
        kind,
        invitedId,
        replyToId: kind === "message" && replyTo ? replyTo : undefined,
        text: payload,
      });
      const replies = result.replies ?? [];
      const menus = result.menus ?? [];
      const formats = result.formats ?? [];
      setBubbles((prev) => [
        ...prev,
        ...replies.map((reply, index) => ({
          id: counter.current++,
          role: "bot" as const,
          author: "ModBot",
          // У ответов с жирным шрифтом смещения привязаны к исходному тексту — упоминания не трогаем.
          text: formats.some((format) => format.index === index) ? reply : renderMentions(reply),
          items: formats.find((format) => format.index === index)?.items,
          keyboard: menus.find((menu) => menu.index === index)?.keyboard ?? null,
        })),
      ]);
      setMembers(result.members ?? []);
    } catch {
      setBubbles((prev) => [
        ...prev,
        { id: counter.current++, role: "bot", author: "ModBot", text: "Ошибка запроса к серверу." },
      ]);
    } finally {
      setBusy(false);
    }
  }

  /** Нажатие кнопки меню: как в ВК, сообщение бота редактируется на месте. */
  async function pressMenu(bubbleId: number, payload: string) {
    if (busy) return;
    setBusy(true);
    try {
      const result = await apiPost<{
        menu: {
          handled: boolean;
          text: string | null;
          items: RichItem[];
          keyboard: Kb | null;
          snackbar: string | null;
        };
      }>("/api/simulate", { chatId, fromId, kind: "menu", payload });

      const menu = result.menu;
      // Подсказка и обновление сообщения независимы: кнопки /чатид делают и то и другое.
      if (menu?.snackbar) {
        setToast(menu.snackbar);
        setTimeout(() => setToast(null), 3500);
      }
      if (menu?.text !== null && menu?.text !== undefined) {
        const nextText = menu.text;
        setBubbles((prev) =>
          prev.map((bubble) =>
            bubble.id === bubbleId
              ? { ...bubble, text: nextText, items: menu.items, keyboard: menu.keyboard }
              : bubble,
          ),
        );
      }
    } finally {
      setBusy(false);
    }
  }

  async function reset() {
    setBusy(true);
    const result = await apiPost<{ replies: string[]; members: Member[] }>("/api/simulate", { chatId, reset: true });
    setBubbles((prev) => [
      ...prev,
      { id: counter.current++, role: "bot", author: "ModBot", text: renderMentions(result.replies?.[0] ?? "сброшено") },
    ]);
    setMembers(result.members ?? []);
    setBusy(false);
  }

  return (
    <div className="space-y-6">
      <Card
        title="Симулятор беседы"
        subtitle="Проверьте команды модерации без реального токена — вся логика та же, только вызовы в VK не отправляются"
        action={
          <div className="flex flex-wrap gap-2">
            <select
              value={chatId}
              onChange={(event) => setChatId(Number(event.target.value))}
              className="rounded-xl border border-slate-700 bg-slate-900 px-3 py-1.5 text-sm text-slate-200"
            >
              {chats.map((chat) => (
                <option key={chat.chatId} value={chat.chatId}>
                  {chat.title}
                </option>
              ))}
            </select>
            <Button tone="ghost" onClick={reset} disabled={busy}>
              ♻️ Сбросить беседу
            </Button>
          </div>
        }
      >
        {commandsEnabled === false && (
          <div className="mb-4 flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-amber-500/40 bg-amber-500/10 px-4 py-3">
            <p className="text-sm text-amber-200">
              ⏸ <b>Реакция на команды выключена</b> — бот молчит в беседах. Включите её, чтобы команды и
              стоп-слова срабатывали.
            </p>
            <Button tone="primary" onClick={enableCommands} disabled={busy}>
              ▶️ Включить реакцию
            </Button>
          </div>
        )}

        <div className="grid gap-4 lg:grid-cols-[1.5fr_1fr]">
          <div className="space-y-3">
            <div className="flex flex-wrap items-center gap-2 text-sm">
              <span className="text-slate-400">Отправитель:</span>
              <select
                value={fromId}
                onChange={(event) => setFromId(Number(event.target.value))}
                className="rounded-xl border border-slate-700 bg-slate-900 px-3 py-1.5 text-slate-200"
              >
                {members.map((member) => (
                  <option key={member.vkUserId} value={member.vkUserId}>
                    {member.displayName}
                    {member.role !== "member" ? ` (${member.role === "admin" ? "админ" : "модератор"})` : ""}
                  </option>
                ))}
              </select>
              <span className="text-slate-400">↩ Ответ на сообщение:</span>
              <select
                value={replyTo}
                onChange={(event) => setReplyTo(Number(event.target.value))}
                title="Команда уйдёт ответом на сообщение выбранного участника — цель берётся из него, @упоминание не нужно"
                className="rounded-xl border border-slate-700 bg-slate-900 px-3 py-1.5 text-slate-200"
              >
                <option value={0}>— не ответ —</option>
                {members
                  .filter((member) => member.vkUserId !== fromId)
                  .map((member) => (
                    <option key={member.vkUserId} value={member.vkUserId}>
                      {member.displayName}
                    </option>
                  ))}
              </select>
              <span className="text-slate-400">Цель команд:</span>
              <select
                value={targetId}
                onChange={(event) => setTargetId(Number(event.target.value))}
                className="rounded-xl border border-slate-700 bg-slate-900 px-3 py-1.5 text-slate-200"
              >
                {members
                  .filter((member) => member.vkUserId !== fromId)
                  .map((member) => (
                    <option key={member.vkUserId} value={member.vkUserId}>
                      {member.displayName}
                    </option>
                  ))}
              </select>
            </div>

            <div className="h-96 overflow-y-auto rounded-2xl border border-slate-800 bg-slate-950/70 p-4">
              <div className="space-y-3">
                {bubbles.map((bubble) => (
                  <div
                    key={bubble.id}
                    className={`flex ${bubble.role === "user" ? "justify-end" : "justify-start"}`}
                  >
                    <div
                      className={`whitespace-pre-line rounded-2xl px-3 py-2 text-sm ${
                        bubble.keyboard ? "w-full max-w-sm" : "max-w-[80%]"
                      } ${
                        bubble.role === "user"
                          ? "bg-violet-600/80 text-white"
                          : bubble.keyboard
                            ? "bg-slate-900 text-slate-200 ring-1 ring-violet-500/30"
                            : "bg-slate-800/80 text-slate-200 ring-1 ring-slate-700"
                      }`}
                    >
                      <div className="mb-1 text-xs opacity-70">
                        {bubble.role === "user" ? bubble.author : "🛡 ModBot"}
                      </div>
                      {renderRich(bubble.text, bubble.items)}
                      {bubble.keyboard && bubble.keyboard.buttons.length > 0 && (
                        <div
                          className="mt-3 grid gap-2"
                          style={{
                            gridTemplateColumns: `repeat(${bubble.keyboard.buttons[0]?.length ?? 2}, minmax(0, 1fr))`,
                          }}
                        >
                          {bubble.keyboard.buttons.flat().map((button) => (
                            <button
                              key={button.action.payload}
                              type="button"
                              disabled={busy}
                              onClick={() => void pressMenu(bubble.id, button.action.payload)}
                              className={menuButtonClass(button.color)}
                            >
                              {button.action.label}
                            </button>
                          ))}
                        </div>
                      )}
                    </div>
                  </div>
                ))}
                {bubbles.length === 0 && (
                  <p className="py-10 text-center text-sm text-slate-500">
                    Напишите сообщение или нажмите одну из быстрых команд ниже.
                  </p>
                )}
              </div>
              {toast && (
                <div className="mt-2 rounded-xl border border-amber-500/40 bg-amber-500/10 px-3 py-2 text-sm text-amber-200">
                  💬 {toast}
                </div>
              )}
            </div>

            <form
              onSubmit={(event) => {
                event.preventDefault();
                if (text.trim().length === 0) return;
                void push("message", text);
                setText("");
              }}
              className="flex gap-2"
            >
              <input
                value={text}
                onChange={(event) => setText(event.target.value)}
                placeholder={`например: ${prefix}мут @id1002 30м флуд`}
                className="flex-1 rounded-xl border border-slate-700 bg-slate-900 px-3 py-2 text-sm text-slate-200 placeholder:text-slate-500"
              />
              <Button type="submit" tone="primary" disabled={busy}>
                ➤ Отправить
              </Button>
            </form>

            <div className="flex flex-wrap gap-2">
              {QUICK.map((item) => (
                <Button
                  key={item.label}
                  tone="ghost"
                  onClick={() => void push("message", `${prefix}${item.cmd}`)}
                  disabled={busy}
                >
                  {prefix}
                  {item.cmd}
                </Button>
              ))}
              {QUICK_TARGET.map((item) => (
                <Button
                  key={item.label}
                  tone={item.label === "кик" || item.label === "бан" ? "danger" : "neutral"}
                  onClick={() => {
                    // В режиме «ответом» упоминание не нужно — цель берётся из исходного сообщения.
                    const raw = item.cmd(targetId);
                    const body = replyTo ? raw.replace(`@id${targetId} `, "").replace(`@id${targetId}`, "").trim() : raw;
                    void push("message", `${prefix}${body}`);
                  }}
                  disabled={busy}
                >
                  {item.label} → {members.find((member) => member.vkUserId === targetId)?.displayName ?? ""}
                </Button>
              ))}
              <Button
                tone="warn"
                onClick={() => void push("message", "спам реклама в личку, пишите мне")}
                disabled={busy}
              >
                🤖 сообщение со стоп-словом
              </Button>
              <Button tone="ok" onClick={() => void push("invite", "invite", targetId)} disabled={busy}>
                ➕ Пригласить цель (проверка бана)
              </Button>
            </div>
          </div>

          <div className="space-y-3">
            <h3 className="text-sm font-semibold text-slate-200">Состояние участников</h3>
            <ul className="space-y-2">
              {members.map((member) => {
                const muted = member.muteUntil && new Date(member.muteUntil).getTime() > Date.now();
                return (
                  <li
                    key={member.id}
                    className={`rounded-xl border px-3 py-2 text-sm ${
                      member.isBanned
                        ? "border-rose-500/40 bg-rose-500/10"
                        : muted
                          ? "border-amber-500/40 bg-amber-500/10"
                          : "border-slate-800 bg-slate-900/50"
                    }`}
                  >
                    <div className="flex items-center justify-between gap-2">
                      <span className="font-medium text-slate-200">{member.displayName}</span>
                      <span className="text-xs text-slate-500">id{member.vkUserId}</span>
                    </div>
                    <div className="mt-1 flex flex-wrap gap-1">
                      <Pill tone="warn">⚠️ {member.warns}</Pill>
                      {muted && <Pill tone="warn">🔇 до {new Date(member.muteUntil as string).toLocaleTimeString("ru-RU")}</Pill>}
                      {member.isBanned && (
                        <Pill tone="danger">
                          ⛔{member.banUntil ? ` до ${new Date(member.banUntil).toLocaleTimeString("ru-RU")}` : " навсегда"}
                        </Pill>
                      )}
                      {!member.isMember && <Pill tone="neutral">🚪 исключён</Pill>}
                      {member.role !== "member" && <Pill tone="info">{member.role === "admin" ? "админ" : "модератор"}</Pill>}
                    </div>
                  </li>
                );
              })}
            </ul>
          </div>
        </div>
      </Card>
    </div>
  );
}
