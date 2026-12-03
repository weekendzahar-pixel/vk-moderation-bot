"use client";

import { useCallback, useEffect, useState } from "react";
import { apiGet, Card, formatSeconds, formatWhen, Pill, actionMeta } from "@/components/ui";

type ActionRow = {
  id: number;
  chatId: number;
  chatTitle: string | null;
  action: string;
  targetUserId: number | null;
  targetName: string;
  actorUserId: number | null;
  actorName: string;
  reason: string;
  durationSeconds: number | null;
  expiresAt: string | null;
  source: string;
  result: string;
  errorText: string;
  createdAt: string;
};

type Counts = Record<string, number>;

const FILTERS = [
  { value: "all", label: "Все" },
  { value: "kick", label: "🚫 Исключения" },
  { value: "mute", label: "🔇 Мьюты" },
  { value: "warn", label: "⚠️ Варны" },
  { value: "ban", label: "⛔ Баны" },
  { value: "unmute", label: "🔊 Анмуты" },
  { value: "unban", label: "✅ Разбаны" },
  { value: "automod", label: "🤖 Автомодерация" },
  { value: "delete", label: "🗑 Удаления" },
];

export default function ActionsPage() {
  const [rows, setRows] = useState<ActionRow[]>([]);
  const [counts, setCounts] = useState<Counts>({});
  const [chats, setChats] = useState<{ chatId: number; title: string }[]>([]);
  const [chatId, setChatId] = useState(0);
  const [action, setAction] = useState("all");
  const [loading, setLoading] = useState(true);

  const load = useCallback(async () => {
    setLoading(true);
    const params = new URLSearchParams({ limit: "120" });
    if (chatId > 0) params.set("chatId", String(chatId));
    if (action !== "all") params.set("action", action);
    const result = await apiGet<{ actions: ActionRow[]; counts: Counts; chatOptions: { chatId: number; title: string }[] }>(
      `/api/actions?${params.toString()}`,
    );
    setRows(result.actions ?? []);
    setCounts(result.counts ?? {});
    setChats(result.chatOptions ?? []);
    setLoading(false);
  }, [chatId, action]);

  useEffect(() => {
    void load();
  }, [load]);

  return (
    <div className="space-y-6">
      <Card
        title="Журнал модерации"
        subtitle="Все исключения, мьюты, варны и баны с результатом выполнения в VK API"
        action={
          <div className="flex flex-wrap gap-2">
            <select
              value={chatId}
              onChange={(event) => setChatId(Number(event.target.value))}
              className="rounded-xl border border-slate-700 bg-slate-900 px-3 py-1.5 text-sm text-slate-200"
            >
              <option value={0}>все беседы</option>
              {chats.map((chat) => (
                <option key={chat.chatId} value={chat.chatId}>
                  {chat.title}
                </option>
              ))}
            </select>
            <Button2 onClick={() => void load()} />
          </div>
        }
      >
        <div className="flex flex-wrap gap-2">
          {FILTERS.map((filter) => {
            const count = counts[filter.value];
            const active = action === filter.value;
            return (
              <button
                key={filter.value}
                type="button"
                onClick={() => setAction(filter.value)}
                className={`rounded-xl px-3 py-1.5 text-sm font-medium transition ${
                  active
                    ? "bg-violet-600/25 text-violet-200 ring-1 ring-violet-500/40"
                    : "bg-slate-800/60 text-slate-300 hover:bg-slate-700/60"
                }`}
              >
                {filter.label}
                {filter.value !== "all" && count ? <span className="ml-1.5 text-xs text-slate-400">{count}</span> : null}
                {filter.value === "all" && counts.total ? (
                  <span className="ml-1.5 text-xs text-slate-400">{counts.total}</span>
                ) : null}
              </button>
            );
          })}
        </div>

        <div className="mt-5 overflow-x-auto">
          <table className="w-full text-left text-sm">
            <thead className="text-xs uppercase tracking-wide text-slate-500">
              <tr>
                <th className="pb-2 pr-3">Действие</th>
                <th className="pb-2 pr-3">Участник</th>
                <th className="pb-2 pr-3">Модератор</th>
                <th className="pb-2 pr-3">Беседа</th>
                <th className="pb-2 pr-3">Причина</th>
                <th className="pb-2">Когда</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-800">
              {rows.map((row) => {
                const meta = actionMeta(row.action);
                return (
                  <tr key={row.id} className="align-top">
                    <td className="py-2 pr-3">
                      <Pill tone={meta.tone}>
                        {meta.emoji} {meta.label}
                      </Pill>
                      {row.durationSeconds !== null && row.durationSeconds !== undefined && (
                        <div className="mt-1 text-xs text-slate-500">{formatSeconds(row.durationSeconds)}</div>
                      )}
                      {row.expiresAt && (
                        <div className="text-xs text-slate-500">до {new Date(row.expiresAt).toLocaleString("ru-RU")}</div>
                      )}
                    </td>
                    <td className="py-2 pr-3">
                      <div className="text-slate-200">{row.targetName || "—"}</div>
                      {row.targetUserId ? <div className="text-xs text-slate-500">id{row.targetUserId}</div> : null}
                    </td>
                    <td className="py-2 pr-3 text-slate-300">
                      {row.actorName || "—"}
                      <div className="text-xs text-slate-500">
                        {row.source === "simulator"
                          ? "симулятор"
                          : row.source === "dashboard"
                            ? "панель"
                            : row.source === "longpoll"
                              ? "long poll"
                              : row.source === "cron"
                                ? "планировщик"
                                : row.source === "callback"
                                  ? "callback api"
                                  : row.source}
                      </div>
                    </td>
                    <td className="py-2 pr-3 text-slate-400">{row.chatTitle ?? row.chatId}</td>
                    <td className="max-w-[260px] py-2 pr-3 text-slate-400">
                      {row.reason || "—"}
                      {row.result === "error" && (
                        <div className="mt-1 text-xs text-rose-300">ошибка: {row.errorText || "VK API"}</div>
                      )}
                    </td>
                    <td className="py-2 text-xs text-slate-500">
                      {formatWhen(row.createdAt)}
                      <div className="mt-1">
                        {row.result === "applied" ? (
                          <Pill tone="ok">выполнено</Pill>
                        ) : row.result === "local" ? (
                          <Pill tone="warn">демо</Pill>
                        ) : (
                          <Pill tone="danger">ошибка</Pill>
                        )}
                      </div>
                    </td>
                  </tr>
                );
              })}
              {rows.length === 0 && !loading && (
                <tr>
                  <td colSpan={6} className="py-6 text-center text-slate-500">
                    Ничего не найдено по фильтру.
                  </td>
                </tr>
              )}
            </tbody>
          </table>
        </div>
      </Card>
    </div>
  );
}

function Button2({ onClick }: { onClick: () => void }) {
  return (
    <button
      type="button"
      onClick={onClick}
      className="rounded-xl bg-slate-800 px-3 py-1.5 text-sm font-medium text-slate-100 ring-1 ring-slate-700 transition hover:bg-slate-700"
    >
      ⟳ Обновить
    </button>
  );
}
