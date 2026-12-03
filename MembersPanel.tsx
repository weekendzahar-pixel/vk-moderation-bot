"use client";

import { useCallback, useEffect, useState } from "react";
import {
  apiGet,
  apiPost,
  Button,
  Card,
  formatSeconds,
  formatWhen,
  Pill,
  actionMeta,
} from "@/components/ui";
import { RANKS, rankLevel, rankOfLevel, rankTone, rankTitle } from "@/lib/ranksMeta";

type Member = {
  id: number;
  chatId: number;
  vkUserId: number;
  displayName: string;
  role: string;
  nick: string;
  xp?: number;
  level?: number;
  xpMessages?: number;
  warns: number;
  muteUntil: string | null;
  muteReason: string;
  isBanned: boolean;
  banUntil: string | null;
  banReason: string;
  isMember: boolean;
  messageCount: number;
  lastMessageAt: string | null;
};

type ActionRow = {
  id: number;
  action: string;
  targetName: string;
  actorName: string;
  reason: string;
  durationSeconds: number | null;
  result: string;
  source: string;
  createdAt: string;
};

type ChatSummary = {
  chatId: number;
  title: string;
  isDemo: boolean;
  total: number;
  active: number;
  muted: number;
  banned: number;
  warns: number;
};

const DURATIONS = [
  { label: "5 минут", value: 300 },
  { label: "15 минут", value: 900 },
  { label: "1 час", value: 3600 },
  { label: "6 часов", value: 21600 },
  { label: "1 день", value: 86400 },
  { label: "7 дней", value: 604800 },
  { label: "навсегда", value: 0 },
];

export function MembersPanel({ initialChatId }: { initialChatId: number }) {
  const [chatId, setChatId] = useState(initialChatId);
  const [chatList, setChatList] = useState<ChatSummary[]>([]);
  const [members, setMembers] = useState<Member[]>([]);
  const [history, setHistory] = useState<ActionRow[]>([]);
  const [selected, setSelected] = useState<number | null>(null);
  const [reason, setReason] = useState("");
  const [duration, setDuration] = useState(900);
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState<string[]>([]);
  const [newChat, setNewChat] = useState("");
  const [ownerId, setOwnerId] = useState(0);
  const [globalBanIds, setGlobalBanIds] = useState<number[]>([]);
  const [purgeIds, setPurgeIds] = useState<number[]>([]);
  const [category, setCategory] = useState("");
  const [checkInput, setCheckInput] = useState("");
  const [checkText, setCheckText] = useState("");
  const [checkBusy, setCheckBusy] = useState(false);
  const [checkError, setCheckError] = useState("");
  const [rankTarget, setRankTarget] = useState<number | null>(null);
  const [rankChoice, setRankChoice] = useState(1);
  const [rankNotice, setRankNotice] = useState("");
  const [globalRoleList, setGlobalRoleList] = useState<
    { key: string; title: string; command: string | null; holderUserId: number | null }[]
  >([]);
  const [globalNotice, setGlobalNotice] = useState("");

  const loadGlobalRoles = useCallback(async () => {
    try {
      const result = await apiGet<{
        roles: { key: string; title: string; command: string | null; holderUserId: number | null }[];
      }>("/api/globalroles");
      setGlobalRoleList(result.roles ?? []);
    } catch {
      setGlobalRoleList([]);
    }
  }, []);

  async function grantGlobalRole(roleKey: string) {
    const id = rankTarget ?? selected;
    if (!id) {
      setGlobalNotice("Сначала выберите участника (клик по строке)");
      return;
    }
    setBusy(true);
    try {
      const action = roleKey === "main_deputy" ? "maindeputy" : roleKey === "deputy" ? "deputy" : "removeglobalrole";
      const result = await apiPost<{ replies?: string[] }>("/api/moderate", {
        chatId,
        action,
        targetUserId: id,
      });
      setGlobalNotice((result.replies ?? ["Готово"]).join("\n"));
      await loadGlobalRoles();
      await loadMembers(chatId);
    } catch {
      setGlobalNotice("Не удалось изменить глобальную роль");
    } finally {
      setBusy(false);
    }
  }

  const RANK_ACTION: Record<number, string> = {
    0: "unmoderator",
    1: "grantmod",
    2: "grantsmod",
    3: "moderator",
    4: "grantsadmin",
    5: "granthead",
  };

  async function grantRankChoice() {
    const id = rankTarget ?? selected;
    if (!id) {
      setRankNotice("Сначала выберите участника (клик по строке)");
      return;
    }
    setBusy(true);
    try {
      const result = await apiPost<{ replies?: string[] }>("/api/moderate", {
        chatId,
        action: RANK_ACTION[rankChoice],
        targetUserId: id,
      });
      setRankNotice((result.replies ?? ["Готово"]).join("\n"));
      await loadMembers(chatId);
      await loadGlobalBans();
    } catch {
      setRankNotice("Не удалось изменить ранг");
    } finally {
      setBusy(false);
    }
  }

  const loadGlobalBans = useCallback(async () => {
    try {
      const result = await apiPost<{ bans: { vkUserId: number }[]; purges?: { vkUserId: number }[] }>(
        "/api/checkban",
      );
      setGlobalBanIds((result.bans ?? []).map((ban) => ban.vkUserId));
      setPurgeIds((result.purges ?? []).map((purge) => purge.vkUserId));
    } catch {
      setGlobalBanIds([]);
      setPurgeIds([]);
    }
  }, []);

  const loadChats = useCallback(async () => {
    const result = await apiGet<{ chats: ChatSummary[] }>("/api/chats");
    setChatList(result.chats ?? []);
    const cfg = await apiGet<{ config: { ownerId: number; ownerName: string } }>("/api/config");
    setOwnerId(cfg.config.ownerId ?? 0);
    await loadGlobalBans();
  }, [loadGlobalBans]);

  const loadMembers = useCallback(async (id: number) => {
    const result = await apiGet<{
      chat: { category?: string } | null;
      members: Member[];
      history: ActionRow[];
    }>(`/api/members?chatId=${id}`);
    setMembers(result.members ?? []);
    setHistory(result.history ?? []);
    setCategory(result.chat?.category ?? "");
    setSelected((prev) => (prev && (result.members ?? []).some((m) => m.vkUserId === prev) ? prev : null));
  }, []);

  async function saveCategory(value: string) {
    setCategory(value);
    await apiPost("/api/chats", { chatId, category: value });
    setNotice([value ? `Категория беседы: «${value}»` : "Категория беседы сброшена"]);
    await loadChats();
  }

  async function runCheck(targetId?: number) {
    const id = targetId ?? Number(String(checkInput).replace(/\D/g, ""));
    if (!id) {
      setCheckError("Введите числовой id пользователя");
      return;
    }
    setCheckBusy(true);
    setCheckError("");
    try {
      const result = await apiGet<{ ok: boolean; report: { name: string; userId: number }; text: string; error?: string }>(
        `/api/checkban?userId=${id}`,
      );
      if (result.ok) {
        setCheckText(result.text);
        setCheckInput(String(id));
      } else {
        setCheckError(result.error ?? "Не удалось получить отчёт");
      }
    } catch {
      setCheckError("Запрос не удался");
    } finally {
      setCheckBusy(false);
    }
  }

  useEffect(() => {
    void loadChats();
    void loadGlobalRoles();
  }, [loadChats, loadGlobalRoles]);

  useEffect(() => {
    void loadMembers(chatId);
  }, [chatId, loadMembers]);

  async function addChat() {
    const value = Number(newChat.replace(/\D/g, ""));
    if (!value) {
      setNotice(["Введите числовой id беседы (например, 42)"]);
      return;
    }
    await apiPost("/api/chats", { chatId: value, title: `Беседа ${value}` });
    setNewChat("");
    await loadChats();
    setChatId(value);
    setNotice([`Беседа ${value} добавлена. Модерируйте вручную или добавьте туда бота.`]);
  }

  async function act(action: string, targetUserId: number) {
    setBusy(true);
    try {
      const result = await apiPost<{
        ok: boolean;
        replies?: string[];
        simulated?: boolean;
        error?: string;
      }>("/api/moderate", {
        chatId,
        action,
        targetUserId,
        reason,
        durationSeconds: action === "mute" || action === "ban" ? duration : null,
      });

      const text = (result.replies ?? []).join("\n") || result.error || "готово";
      setNotice([text, ...notice].slice(0, 4));
      await loadMembers(chatId);
      await loadChats();
    } catch {
      setNotice(["Не удалось выполнить действие", ...notice].slice(0, 4));
    } finally {
      setBusy(false);
    }
  }

  async function discover() {
    setBusy(true);
    try {
      const result = await apiPost<{ ok: boolean; chats: { chatId: number; title: string }[]; error?: string }>(
        "/api/chats",
        { discover: true },
      );
      await loadChats();
      if (result.ok && result.chats.length > 0) {
        setChatId(result.chats[0].chatId);
        setNotice([`Найдены беседы: ${result.chats.map((item) => `${item.title} (${item.chatId})`).join(", ")}`]);
      } else {
        setNotice([result.error ?? "беседы не найдены"]);
      }
    } catch {
      setNotice(["Не удалось получить список бесед (нужен токен сообщества)"]);
    } finally {
      setBusy(false);
    }
  }

  async function sync() {
    setBusy(true);
    try {
      const result = await apiPost<{ ok: boolean; total?: number; error?: string; simulated?: boolean }>(
        "/api/moderate",
        { chatId, sync: true },
      );
      setNotice([
        result.ok
          ? `Синхронизировано участников: ${result.total}`
          : result.error ?? "не удалось синхронизировать (нужен токен)",
        ...notice,
      ].slice(0, 4));
      await loadMembers(chatId);
    } finally {
      setBusy(false);
    }
  }

  const current = members.find((member) => member.vkUserId === selected) ?? null;

  return (
    <div className="space-y-6">
      <Card
        title="Участники беседы"
        subtitle="Модерация вручную из панели: те же действия, что и командами в чате"
        action={
          <div className="flex flex-wrap items-center gap-2">
            <select
              value={chatId}
              onChange={(event) => setChatId(Number(event.target.value))}
              className="rounded-xl border border-slate-700 bg-slate-900 px-3 py-1.5 text-sm text-slate-200"
            >
              {chatList.map((chat) => (
                <option key={chat.chatId} value={chat.chatId}>
                  {chat.title} ({chat.chatId})
                </option>
              ))}
            </select>
            <select
              value={category}
              onChange={(event) => void saveCategory(event.target.value)}
              title="Категория беседы для отчёта /чекбан"
              className="rounded-xl border border-slate-700 bg-slate-900 px-3 py-1.5 text-sm text-slate-200"
            >
              <option value="">без категории</option>
              <option value="игроки">беседа игроков</option>
              <option value="партнёры">партнёры</option>
            </select>
            <Button tone="ghost" onClick={sync} disabled={busy}>
              🔄 Синхронизировать
            </Button>
            <Button tone="ok" onClick={discover} disabled={busy}>
              🔎 Найти беседы ВК
            </Button>
          </div>
        }
      >
        <div className="flex flex-wrap items-center gap-2">
          <input
            value={newChat}
            onChange={(event) => setNewChat(event.target.value)}
            placeholder="добавить беседу по id"
            className="w-56 rounded-xl border border-slate-700 bg-slate-900 px-3 py-1.5 text-sm text-slate-200 placeholder:text-slate-500"
          />
          <Button tone="neutral" onClick={addChat} disabled={busy}>
            + Добавить
          </Button>
        </div>

        {notice.length > 0 && (
          <ul className="mt-4 space-y-2 text-xs">
            {notice.map((line, index) => (
              <li
                key={index}
                className="whitespace-pre-line rounded-xl border border-slate-800 bg-slate-900/70 px-3 py-2 text-slate-300"
              >
                {line}
              </li>
            ))}
          </ul>
        )}

        <div className="mt-5 overflow-x-auto">
          <table className="w-full text-left text-sm">
            <thead className="text-xs uppercase tracking-wide text-slate-500">
              <tr>
                <th className="pb-2 pr-3">Участник</th>
                <th className="pb-2 pr-3">Статус</th>
                <th className="pb-2 pr-3">Варны</th>
                <th className="pb-2 pr-3">Сообщений</th>
                <th className="pb-2">Действия</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-800">
              {members.map((member) => {
                const muted = member.muteUntil && new Date(member.muteUntil).getTime() > Date.now();
                const isOwner = ownerId > 0 && member.vkUserId === ownerId;
                return (
                  <tr
                    key={member.id}
                    className={selected === member.vkUserId ? "bg-violet-500/10" : undefined}
                    onClick={() => setSelected(member.vkUserId)}
                  >
                    <td className="cursor-pointer py-2 pr-3">
                      <div className="font-medium text-slate-200">{member.displayName}</div>
                      <div className="text-xs text-slate-500">
                        id{member.vkUserId}
                        {member.nick ? <span className="text-emerald-300"> · «{member.nick}»</span> : null}
                      </div>
                      <div className="mt-1 flex flex-wrap gap-1">
                        <Pill tone={rankTone(rankLevel(member.role))}>
                          {rankLevel(member.role) > 0 ? `${rankLevel(member.role)}. ` : ""}
                          {rankTitle(member.role)}
                        </Pill>
                        <Pill tone="info">
                          🏆 ур. {member.level ?? 0} · {member.xp ?? 0} XP
                        </Pill>
                      </div>
                    </td>
                    <td className="py-2 pr-3">
                      <div className="flex flex-wrap gap-1">
                        {ownerId > 0 && member.vkUserId === ownerId && (
                          <Pill tone="info">👑 владелец бота</Pill>
                        )}
                        {globalRoleList
                          .filter((role) => role.holderUserId === member.vkUserId)
                          .map((role) => (
                            <Pill key={role.key} tone="violet">
                              🌍 {role.title}
                            </Pill>
                          ))}
                        {globalBanIds.includes(member.vkUserId) && (
                          <Pill tone="danger">🌐 гбан</Pill>
                        )}
                        {purgeIds.includes(member.vkUserId) && <Pill tone="danger">🧹 гбанпл</Pill>}
                        {member.isBanned && <Pill tone="danger">⛔ бан{member.banUntil ? ` до ${formatWhen(member.banUntil)}` : " навсегда"}</Pill>}
                        {muted && <Pill tone="warn">🔇 мьют до {formatWhen(member.muteUntil)}</Pill>}
                        {!member.isMember && <Pill tone="neutral">🚪 не в беседе</Pill>}
                        {!member.isBanned && !muted && member.isMember && <Pill tone="ok">ок</Pill>}
                      </div>
                    </td>
                    <td className="py-2 pr-3 text-slate-300">{member.warns}</td>
                    <td className="py-2 pr-3 text-slate-400">{member.messageCount}</td>
                    <td className="py-2">
                      <div className="flex flex-wrap gap-1">
                        {isOwner ? (
                          <span className="text-xs text-slate-500">
                            👑 наказать нельзя — владелец бота
                          </span>
                        ) : (
                          <>
                            <Button tone="warn" onClick={() => act("warn", member.vkUserId)} disabled={busy}>
                              ⚠️ Варн
                            </Button>
                            <Button tone="primary" onClick={() => act("mute", member.vkUserId)} disabled={busy}>
                              🔇 Мьют
                            </Button>
                            <Button tone="danger" onClick={() => act("kick", member.vkUserId)} disabled={busy}>
                              🚫 Кик
                            </Button>
                            <Button tone="danger" onClick={() => act("ban", member.vkUserId)} disabled={busy}>
                              ⛔ Бан
                            </Button>
                            {muted && (
                              <Button tone="ok" onClick={() => act("unmute", member.vkUserId)} disabled={busy}>
                                🔊 Анмут
                              </Button>
                            )}
                            {member.isBanned && (
                              <Button tone="ok" onClick={() => act("unban", member.vkUserId)} disabled={busy}>
                                ✅ Разбан
                              </Button>
                            )}
                            {member.warns > 0 && (
                              <Button tone="ghost" onClick={() => act("unwarn", member.vkUserId)} disabled={busy}>
                                🧹 Снять варны
                              </Button>
                            )}
                            {globalBanIds.includes(member.vkUserId) ? (
                              <Button
                                tone="ok"
                                disabled={busy}
                                onClick={() => {
                                  void act("unbanall", member.vkUserId).then(() => loadGlobalBans());
                                }}
                              >
                                🌐 Снять везде
                              </Button>
                            ) : (
                              <Button
                                tone="danger"
                                disabled={busy}
                                onClick={() => {
                                  void act("banall", member.vkUserId).then(() => loadGlobalBans());
                                }}
                              >
                                🌐 Бан везде
                              </Button>
                            )}
                            <Button
                              tone="danger"
                              disabled={busy}
                              title="Исключить из всех бесед с ботом; где прав нет — бот игнорирует человека"
                              onClick={() => {
                                void act("gpurge", member.vkUserId).then(() => loadGlobalBans());
                              }}
                            >
                              🧹 Гбанпл
                            </Button>
                            {(globalBanIds.includes(member.vkUserId) || purgeIds.includes(member.vkUserId)) && (
                              <Button
                                tone="ok"
                                disabled={busy}
                                title="Снять гбан, гбанпл и блокировки в беседах"
                                onClick={() => {
                                  void act("amnesty", member.vkUserId).then(() => loadGlobalBans());
                                }}
                              >
                                🕊 Амнистия
                              </Button>
                            )}
                            <Button
                              tone="ghost"
                              disabled={busy}
                              onClick={() => {
                                setCheckInput(String(member.vkUserId));
                                void runCheck(member.vkUserId);
                              }}
                            >
                              🔒 Чекбан
                            </Button>
                          </>
                        )}
                      </div>
                    </td>
                  </tr>
                );
              })}
              {members.length === 0 && (
                <tr>
                  <td colSpan={5} className="py-6 text-center text-slate-500">
                    Нет данных. Отправьте сообщение в беседу или добавьте её вручную по id.
                  </td>
                </tr>
              )}
            </tbody>
          </table>
        </div>
      </Card>

      <Card
        title="🌍 Глобальные роли организации"
        subtitle="Выдать или снять может только Генеральный Директор (владелец бота)"
        action={
          <div className="flex flex-wrap items-center gap-2">
            <select
              value={rankTarget ?? selected ?? ""}
              onChange={(event) => setRankTarget(Number(event.target.value))}
              className="rounded-xl border border-slate-700 bg-slate-900 px-3 py-1.5 text-sm text-slate-200"
            >
              <option value="">— участник —</option>
              {members.map((member) => (
                <option key={member.vkUserId} value={member.vkUserId}>
                  {member.displayName}
                </option>
              ))}
            </select>
            <Button tone="primary" onClick={() => void grantGlobalRole("main_deputy")} disabled={busy}>
              🌍 Осн. заместитель
            </Button>
            <Button tone="primary" onClick={() => void grantGlobalRole("deputy")} disabled={busy}>
              🌍 Заместитель
            </Button>
            <Button tone="ghost" onClick={() => void grantGlobalRole("remove")} disabled={busy}>
              Снять
            </Button>
          </div>
        }
      >
        <ul className="space-y-2">
          {globalRoleList.map((role) => {
            const holder = members.find((member) => member.vkUserId === role.holderUserId);
            return (
              <li
                key={role.key}
                className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-slate-800 bg-slate-900/50 px-3 py-2"
              >
                <div>
                  <div className="flex items-center gap-2">
                    <Pill tone={role.holderUserId ? "violet" : "neutral"}>
                      {role.holderUserId ? "назначена" : "свободна"}
                    </Pill>
                    <span className="text-sm font-medium text-slate-200">{role.title}</span>
                  </div>
                  {role.command && (
                    <p className="mt-1 text-xs text-slate-500">Команда выдачи: {role.command}</p>
                  )}
                </div>
                <span className="text-sm text-slate-300">
                  {holder ? holder.displayName : role.holderUserId ? `id${role.holderUserId}` : "—"}
                </span>
              </li>
            );
          })}
        </ul>
        {globalNotice && (
          <p className="mt-3 whitespace-pre-line rounded-xl border border-slate-800 bg-slate-950/70 px-3 py-2 text-sm text-slate-300">
            {globalNotice}
          </p>
        )}
      </Card>

      <Card
        title="🎖 Уровни прав в беседе"
        subtitle="6 уровней: выдача и снятие. Владелец беседы (6) получается только по роли creator в ВКонтакте"
        action={
          <div className="flex flex-wrap items-center gap-2">
            <select
              value={rankTarget ?? selected ?? ""}
              onChange={(event) => setRankTarget(Number(event.target.value))}
              className="rounded-xl border border-slate-700 bg-slate-900 px-3 py-1.5 text-sm text-slate-200"
            >
              <option value="">— участник —</option>
              {members.map((member) => (
                <option key={member.vkUserId} value={member.vkUserId}>
                  {member.displayName} ({rankTitle(member.role)})
                </option>
              ))}
            </select>
            <select
              value={rankChoice}
              onChange={(event) => setRankChoice(Number(event.target.value))}
              className="rounded-xl border border-slate-700 bg-slate-900 px-3 py-1.5 text-sm text-slate-200"
            >
              {RANKS.filter((rank) => rank.level <= 5).map((rank) => (
                <option key={rank.level} value={rank.level}>
                  {rank.level}. {rank.title} {rank.grantCommand ? `(${rank.grantCommand})` : ""}
                </option>
              ))}
              <option value={0}>0. Снять ранг (снятьранг)</option>
            </select>
            <Button tone="primary" onClick={() => void grantRankChoice()} disabled={busy}>
              🎖 Выдать
            </Button>
          </div>
        }
      >
        <div className="grid gap-2 md:grid-cols-2">
          {RANKS.map((rank) => (
            <div
              key={rank.key}
              className="flex items-start justify-between gap-3 rounded-xl border border-slate-800 bg-slate-900/50 px-3 py-2"
            >
              <div>
                <div className="flex items-center gap-2">
                  <Pill tone={rankTone(rank.level)}>{rank.level}</Pill>
                  <span className="text-sm font-medium text-slate-200">{rank.title}</span>
                </div>
                <p className="mt-1 text-xs text-slate-500">
                  {rank.grantCommand ? `Выдаётся: ${rank.grantCommand}` : rank.grantBy}
                </p>
              </div>
              <span className="shrink-0 text-xs text-slate-500">{rank.grantBy}</span>
            </div>
          ))}
        </div>
        {rankNotice && (
          <p className="mt-3 whitespace-pre-line rounded-xl border border-slate-800 bg-slate-950/70 px-3 py-2 text-sm text-slate-300">
            {rankNotice}
          </p>
        )}
      </Card>

      <Card
        title="🔒 Проверка блокировок"
        subtitle="Тот же отчёт, что даёт команда /чекбан в беседе"
        action={
          <div className="flex flex-wrap items-center gap-2">
            <input
              value={checkInput}
              onChange={(event) => setCheckInput(event.target.value)}
              placeholder="id пользователя"
              className="w-40 rounded-xl border border-slate-700 bg-slate-900 px-3 py-1.5 text-sm text-slate-200 placeholder:text-slate-500"
            />
            <Button tone="primary" onClick={() => void runCheck()} disabled={checkBusy}>
              {checkBusy ? "Ищу…" : "Проверить"}
            </Button>
          </div>
        }
      >
        {checkError && <p className="mb-3 text-sm text-rose-300">{checkError}</p>}

        {checkText ? (
          <pre className="overflow-x-auto whitespace-pre-line rounded-2xl border border-slate-800 bg-slate-950/70 p-4 text-sm leading-relaxed text-slate-200">
            {checkText}
          </pre>
        ) : (
          <p className="text-sm text-slate-500">
            Введите id или нажмите «🔒 Чекбан» в строке участника. В беседе команда выглядит так:{" "}
            <code className="text-violet-300">/чекбан @id123</code>
          </p>
        )}

        <div className="mt-3 flex flex-wrap gap-2 text-xs text-slate-500">
          <Pill tone="neutral">🌐 блокировка во всех беседах</Pill>
          <Pill tone="neutral">🎮 блокировки в беседах игроков</Pill>
          <Pill tone="neutral">📋 блокировки в отдельных беседах</Pill>
        </div>
      </Card>

      <div className="grid gap-6 lg:grid-cols-[1fr_1fr]">
        <Card title="Параметры наказания" subtitle="Причина и срок применяются к выбранному участнику">
          <div className="flex flex-wrap items-center gap-2">
            <input
              value={current ? current.displayName : ""}
              readOnly
              placeholder="участник не выбран"
              className="w-52 rounded-xl border border-slate-700 bg-slate-900 px-3 py-1.5 text-sm text-slate-300"
            />
            <select
              value={duration}
              onChange={(event) => setDuration(Number(event.target.value))}
              className="rounded-xl border border-slate-700 bg-slate-900 px-3 py-1.5 text-sm text-slate-200"
            >
              {DURATIONS.map((item) => (
                <option key={item.value} value={item.value}>
                  {item.label}
                </option>
              ))}
            </select>
          </div>
          <textarea
            value={reason}
            onChange={(event) => setReason(event.target.value)}
            rows={3}
            placeholder="причина: спам, оскорбления, мультиаккаунт…"
            className="mt-3 w-full rounded-xl border border-slate-700 bg-slate-900 px-3 py-2 text-sm text-slate-200 placeholder:text-slate-500"
          />
          <p className="mt-2 text-xs text-slate-500">
            Срок «навсегда» для мьюта означает бессрочное удаление сообщений, для бана — бессрочный чёрный список.
          </p>
        </Card>

        <Card title="История беседы" subtitle="Последние 20 событий">
          <ul className="space-y-2 text-sm">
            {history.map((row) => {
              const meta = actionMeta(row.action);
              return (
                <li key={row.id} className="rounded-xl border border-slate-800 bg-slate-900/50 px-3 py-2">
                  <div className="flex items-center justify-between gap-2">
                    <Pill tone={meta.tone}>
                      {meta.emoji} {meta.label}
                    </Pill>
                    <span className="text-xs text-slate-500">{formatWhen(row.createdAt)}</span>
                  </div>
                  <div className="mt-1 text-slate-300">
                    {row.targetName} ← {row.actorName}
                    {row.durationSeconds !== null && row.durationSeconds !== undefined && (
                      <span className="text-slate-500"> · {formatSeconds(row.durationSeconds)}</span>
                    )}
                  </div>
                  <div className="text-xs text-slate-500">{row.reason || "без причины"}</div>
                </li>
              );
            })}
            {history.length === 0 && <li className="text-slate-500">История пуста.</li>}
          </ul>
        </Card>
      </div>
    </div>
  );
}
