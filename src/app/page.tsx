
"use client";

import Link from "next/link";
import { useCallback, useEffect, useState } from "react";
import {
  apiGet,
  apiPost,
  apiPut,
  Button,
  Card,
  formatSeconds,
  formatWhen,
  Pill,
  Stat,
  actionMeta,
} from "@/components/ui";

type DashboardData = {
  group: { id: number; name: string; screenName?: string; photo?: string } | null;
  config: {
    hasToken: boolean;
    prefix: string;
    warnLimit: number;
    warnAction: string;
    autoModEnabled: boolean;
    autoModWords: string;
    allowAllUsers: boolean;
    defaultMuteSeconds: number;
    pollEnabled: boolean;
    commandsEnabled: boolean;
    ownerId: number;
    ownerName: string;
  };
  poller: {
    running: boolean;
    enabled: boolean;
    mode: string;
    lastCycleAt: string | null;
    cycles: number;
    messages: number;
    lastError: string | null;
  };
  stats: {
    chats: number;
    members: number;
    activeMembers: number;
    muted: number;
    banned: number;
    warns: number;
    actions: number;
    actionsToday: number;
    kicks: number;
    mutes: number;
    warnActions: number;
    bans: number;
    automod: number;
  };
  recent: {
    id: number;
    chatId: number;
    chatTitle: string | null;
    action: string;
    targetUserId: number | null;
    targetName: string;
    actorName: string;
    reason: string;
    durationSeconds: number | null;
    result: string;
    source: string;
    createdAt: string;
  }[];
  chats: {
    chatId: number;
    title: string;
    isDemo: boolean;
    total: number;
    muted: number;
    banned: number;
    warns: number;
  }[];
  longPoll: { lastRunAt: string | null; processedCount: number };
};

export default function DashboardPage() {
  const [data, setData] = useState<DashboardData | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [log, setLog] = useState<string[]>([]);

  const load = useCallback(async () => {
    try {
      const result = await apiGet<DashboardData>("/api/dashboard");
      setData(result);
    } catch {
      setLog((prev) => ["не удалось загрузить данные панели", ...prev].slice(0, 5));
    }
  }, []);

  useEffect(() => {
    void load();
    const timer = setInterval(() => void load(), 6000);
    return () => clearInterval(timer);
  }, [load]);

  const pushLog = (text: string) => setLog((prev) => [text, ...prev].slice(0, 6));

  async function runLongPoll() {
    setBusy("poll");
    try {
      const result = await apiPost<{ ok: boolean; processed?: number; message?: string; error?: string }>("/api/vk/poll", {
        wait: 12,
      });
      pushLog(
        result.ok
          ? `Long Poll: обработано сообщений — ${result.processed ?? 0}`
          : `Long Poll: ${result.message ?? result.error ?? "ошибка"}`,
      );
    } catch {
      pushLog("Long Poll: запрос не удался");
    } finally {
      setBusy(null);
      void load();
    }
  }

  async function discover() {
    setBusy("discover");
    try {
      const result = await apiPost<{ ok: boolean; chats: { chatId: number; title: string }[]; error?: string }>(
        "/api/chats",
        { discover: true },
      );
      pushLog(
        result.ok
          ? `Найдены беседы: ${result.chats.map((item) => `${item.title} (${item.chatId})`).join(", ")}`
          : `Поиск бесед: ${result.error ?? "ничего не найдено"}`,
      );
      await load();
    } catch {
      pushLog("Поиск бесед: запрос не удался");
    } finally {
      setBusy(null);
    }
  }

  async function setFlag(key: "pollEnabled" | "commandsEnabled", value: boolean) {
    setBusy(key);
    try {
      await apiPut("/api/config", { [key]: value });
      pushLog(
        key === "commandsEnabled"
          ? value
            ? "Реакция на команды ВКЛЮЧЕНА — бот отвечает в беседах"
            : "Реакция на команды ВЫКЛЮЧЕНА — бот молчит"
          : value
            ? "Long Poll включён — бот постоянно слушает сообщества"
            : "Long Poll выключен — фоновый опрос остановлен",
      );
      await load();
    } catch {
      pushLog("Не удалось изменить настройку");
    } finally {
      setBusy(null);
    }
  }

  async function expire() {
    setBusy("expire");
    try {
      const result = await apiPost<{ mutes: number; bans: number }>("/api/cron/expire");
      pushLog(`Снято истёкших санкций: мьютов ${result.mutes}, банов ${result.bans}`);
    } catch {
      pushLog("Не удалось снять истёкшие санкции");
    } finally {
      setBusy(null);
      void load();
    }
  }

  const stats = data?.stats;
  const poller = data?.poller;
  const online = data?.config.hasToken ?? false;

  return (
    <div className="space-y-6">
      <section className="rounded-2xl border border-slate-800 bg-gradient-to-br from-slate-900 via-slate-900/80 to-slate-950 p-6">
        <div className="flex flex-wrap items-start justify-between gap-4">
          <div>
            {data?.group && (
              <a
                href={`https://vk.com/${data.group.screenName ?? `club${data.group.id}`}`}
                target="_blank"
                rel="noreferrer"
                className="mb-2 inline-flex items-center gap-2 text-xs text-violet-300 hover:text-violet-200"
              >
                {data.group.photo ? (
                  // eslint-disable-next-line @next/next/no-img-element
                  <img
                    src={data.group.photo}
                    alt=""
                    className="h-5 w-5 rounded-full ring-1 ring-slate-700"
                    referrerPolicy="no-referrer"
                  />
                ) : (
                  <span className="grid h-5 w-5 place-items-center rounded-full bg-violet-500/30">🛡</span>
                )}
                сообщество «{data.group.name}» · id{data.group.id}
              </a>
            )}
            <h1 className="text-2xl font-semibold text-slate-50">Панель модерации</h1>
            <p className="mt-2 max-w-2xl text-sm text-slate-400">
              Бот исключает участников из бесед, выдаёт мьюты (удаляет сообщения на срок), предупреждения и
              баны с автоматическим выкидыванием при повторном приглашении.
            </p>
          </div>
          <div className="flex flex-col items-end gap-2">
            <Pill tone={online ? "ok" : "warn"}>{online ? "🟢 токен задан — боевой режим" : "🟡 демо-режим без токена"}</Pill>
            <Pill tone="info">
              {data ? `${data.config.prefix}команды · варнов до наказания: ${data.config.warnLimit}` : "…"}
            </Pill>
          </div>
        </div>

        <div className="mt-5 flex flex-wrap gap-2">
          <Button tone="primary" onClick={runLongPoll} disabled={busy !== null}>
            {busy === "poll" ? "Опрашиваю VK…" : "▶️ Запустить Long Poll"}
          </Button>
          <Button tone="ghost" onClick={expire} disabled={busy !== null}>
            {busy === "expire" ? "Снимаю…" : "⏳ Снять истёкшие мьюты и баны"}
          </Button>
          <Button tone="ok" onClick={discover} disabled={busy !== null}>
            🔎 Найти беседы ВК
          </Button>
          <Link href="/simulator">
            <Button tone="ghost">💬 Открыть симулятор беседы</Button>
          </Link>
          <Link href="/settings">
            <Button tone="ghost">⚙️ Подключить сообщество</Button>
          </Link>
        </div>

        {log.length > 0 && (
          <ul className="mt-4 space-y-1 text-xs text-slate-400">
            {log.map((line, index) => (
              <li key={index}>• {line}</li>
            ))}
          </ul>
        )}
      </section>

      <section className="rounded-2xl border border-slate-800 bg-slate-900/60 p-5">
        <div className="grid gap-5 lg:grid-cols-2">
          <div className="rounded-2xl border border-slate-800 bg-slate-950/50 p-4">
            <div className="flex items-start justify-between gap-3">
              <div className="min-w-0">
                <div className="flex flex-wrap items-center gap-2">
                  <h2 className="text-base font-semibold text-slate-100">Приём сообщений · Long Poll</h2>
                  <Pill
                    tone={
                      data?.config.pollEnabled
                        ? poller?.mode === "live"
                          ? "ok"
                          : "warn"
                        : "neutral"
                    }
                  >
                    {data?.config.pollEnabled
                      ? poller?.mode === "live"
                        ? "🟢 в фоне"
                        : poller?.mode === "no-token"
                          ? "🟡 нет токена"
                          : "🟡 ожидание"
                      : "⏸ выключен"}
                  </Pill>
                </div>
                <p className="mt-1 text-sm text-slate-400">
                  Бот постоянно опрашивает VK в фоне и получает новые сообщения сразу — без кнопок и
                  публичного адреса.
                </p>
              </div>
              <Toggle
                checked={data?.config.pollEnabled ?? false}
                busy={busy === "pollEnabled"}
                onChange={(value) => void setFlag("pollEnabled", value)}
                labels={["вкл", "выкл"]}
              />
            </div>

            <dl className="mt-4 space-y-1.5 text-xs">
              <Row label="Циклов опроса" value={String(poller?.cycles ?? 0)} />
              <Row label="Сообщений получено" value={String(poller?.messages ?? 0)} />
              <Row label="Последний цикл" value={poller?.lastCycleAt ? formatWhen(poller.lastCycleAt) : "ещё не было"} />
              <Row label="Ошибки" value={poller?.lastError ?? "нет"} />
            </dl>
          </div>

          <div
            className={`rounded-2xl border p-4 ${
              data?.config.commandsEnabled
                ? "border-emerald-500/40 bg-emerald-500/5"
                : "border-amber-500/40 bg-amber-500/5"
            }`}
          >
            <div className="flex flex-wrap items-start justify-between gap-3">
              <div className="min-w-0">
                <div className="flex flex-wrap items-center gap-2">
                  <h2 className="text-base font-semibold text-slate-100">Реакция бота на команды</h2>
                  <Pill tone={data?.config.commandsEnabled ? "ok" : "warn"}>
                    {data?.config.commandsEnabled ? "🟢 бот отвечает" : "⏸ бот молчит"}
                  </Pill>
                </div>
                <p className="mt-1 text-sm text-slate-400">
                  Пока выключено, бот не обрабатывает <code className="text-violet-300">/команды</code>,
                  не наказывает по стоп-словам и не отвечает на приветствие. Санкции, выданные из панели,
                  при этом продолжают действовать.
                </p>
              </div>
            </div>

            <div className="mt-4 flex flex-wrap items-center gap-2">
              <Button
                tone={data?.config.commandsEnabled ? "danger" : "primary"}
                disabled={busy === "commandsEnabled"}
                onClick={() => void setFlag("commandsEnabled", !data?.config.commandsEnabled)}
                className="px-5 py-2.5 text-base"
              >
                {busy === "commandsEnabled"
                  ? "Сохраняю…"
                  : data?.config.commandsEnabled
                    ? "⏹ Выключить реакцию"
                    : "▶️ Включить реакцию бота"}
              </Button>
              <Link href="/settings">
                <Button tone="ghost">⚙️ Настройки</Button>
              </Link>
            </div>
          </div>
        </div>
      </section>

      <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
        <Stat label="Бесед" value={stats?.chats ?? "—"} hint="подключено" />
        <Stat label="Участников в базе" value={stats?.members ?? "—"} hint={`${stats?.activeMembers ?? 0} активных`} tone="info" />
        <Stat label="Активных мьютов" value={stats?.muted ?? "—"} hint="🔇" tone="warn" />
        <Stat label="В чёрном списке" value={stats?.banned ?? "—"} hint="⛔" tone="danger" />
        <Stat label="Предупреждений" value={stats?.warns ?? "—"} hint="⚠️ всего" tone="warn" />
        <Stat label="Действий модерации" value={stats?.actions ?? "—"} hint={`${stats?.actionsToday ?? 0} за сутки`} tone="violet" />
        <Stat label="Исключений" value={stats?.kicks ?? "—"} hint="🚫" tone="danger" />
        <Stat label="Срабатываний автомода" value={stats?.automod ?? "—"} hint="🤖" tone="ok" />
      </div>

      <div className="grid gap-6 lg:grid-cols-[1.4fr_1fr]">
        <Card
          title="Последние действия"
          subtitle="Журнал исключений, мьютов, варнов и банов"
          action={
            <Link href="/actions" className="text-sm text-violet-300 hover:text-violet-200">
              весь журнал →
            </Link>
          }
        >
          <div className="overflow-x-auto">
            <table className="w-full text-left text-sm">
              <thead className="text-xs uppercase tracking-wide text-slate-500">
                <tr>
                  <th className="pb-2 pr-3">Действие</th>
                  <th className="pb-2 pr-3">Кто</th>
                  <th className="pb-2 pr-3">Причина</th>
                  <th className="pb-2">Когда</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-800">
                {(data?.recent ?? []).map((row) => {
                  const meta = actionMeta(row.action);
                  return (
                    <tr key={row.id} className="align-top">
                      <td className="py-2 pr-3">
                        <div className="flex flex-col gap-1">
                          <Pill tone={meta.tone}>
                            {meta.emoji} {meta.label}
                          </Pill>
                          {row.durationSeconds !== null && row.durationSeconds !== undefined && (
                            <span className="text-xs text-slate-500">{formatSeconds(row.durationSeconds)}</span>
                          )}
                        </div>
                      </td>
                      <td className="py-2 pr-3">
                        <div className="font-medium text-slate-200">
                          {row.targetName || "—"}
                          {row.targetUserId ? (
                            <span className="ml-1 text-xs text-slate-500">id{row.targetUserId}</span>
                          ) : null}
                        </div>
                        <div className="text-xs text-slate-500">
                          выдал: {row.actorName || "—"} · {row.chatTitle ?? `беседа ${row.chatId}`}
                        </div>
                      </td>
                      <td className="max-w-[240px] py-2 pr-3 text-slate-400">{row.reason || "—"}</td>
                      <td className="py-2 text-xs text-slate-500">
                        {formatWhen(row.createdAt)}
                        <div className="mt-1">
                          {row.result === "applied" ? (
                            <Pill tone="ok">в VK</Pill>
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
                {(!data || data.recent.length === 0) && (
                  <tr>
                    <td colSpan={4} className="py-6 text-center text-slate-500">
                      Пока ничего не происходило. Откройте симулятор и попробуйте команду «/варн».
                    </td>
                  </tr>
                )}
              </tbody>
            </table>
          </div>
        </Card>

        <div className="space-y-6">
          <Card title="Беседы" subtitle="Кликните, чтобы модерировать участников">
            <ul className="space-y-2">
              {(data?.chats ?? []).map((chat) => (
                <li key={chat.chatId}>
                  <Link
                    href={`/members?chatId=${chat.chatId}`}
                    className="flex items-center justify-between gap-3 rounded-xl border border-slate-800 bg-slate-900/50 px-3 py-2 transition hover:border-violet-500/40 hover:bg-slate-900"
                  >
                    <span className="min-w-0">
                      <span className="block truncate text-sm font-medium text-slate-200">{chat.title}</span>
                      <span className="block text-xs text-slate-500">
                        беседа {chat.chatId}
                        {chat.isDemo ? " · демо" : ""}
                      </span>
                    </span>
                    <span className="flex shrink-0 gap-1">
                      <Pill tone="info">{chat.total} чел.</Pill>
                      {chat.muted > 0 && <Pill tone="warn">🔇 {chat.muted}</Pill>}
                      {chat.banned > 0 && <Pill tone="danger">⛔ {chat.banned}</Pill>}
                    </span>
                  </Link>
                </li>
              ))}
              {(!data || data.chats.length === 0) && (
                <li className="text-sm text-slate-500">Беседы появятся, как только бот получит первое сообщение.</li>
              )}
            </ul>
          </Card>

          <Card title="Правила модерации" subtitle="Текущие глобальные настройки">
            <dl className="space-y-2 text-sm">
              <Row
                label="Владелец бота"
                value={
                  data?.config.ownerId
                    ? `👑 ${data.config.ownerName || ""} id${data.config.ownerId}`.replace(/\s+/g, " ").trim()
                    : "не задан"
                }
              />
              <Row label="Лимит варнов" value={`${data?.config.warnLimit ?? "—"} → ${data?.config.warnAction ?? "—"}`} />
              <Row
                label="Мьют по умолчанию"
                value={formatSeconds(data?.config.defaultMuteSeconds ?? null)}
              />
              <Row label="Автомодерация" value={data?.config.autoModEnabled ? "включена" : "выключена"} />
              <Row label="Стоп-слова" value={data?.config.autoModWords || "нет"} />
              <Row label="Команды доступны" value={data?.config.allowAllUsers ? "всем участникам" : "только модераторам"} />
              <Row label="Long Poll" value={`${data?.longPoll.processedCount ?? 0} событий обработано`} />
            </dl>
          </Card>
        </div>
      </div>
    </div>
  );
}

function Row({ label, value }: { label: string; value: string }) {
  return (
    <div className="flex items-start justify-between gap-3 border-b border-slate-800/70 pb-2 last:border-0">
      <dt className="text-slate-400">{label}</dt>
      <dd className="text-right text-slate-200">{value}</dd>
    </div>
  );
}

function Toggle({
  checked,
  busy,
  onChange,
  labels,
}: {
  checked: boolean;
  busy?: boolean;
  onChange: (value: boolean) => void;
  labels: [string, string];
}) {
  return (
    <button
      type="button"
      onClick={() => onChange(!checked)}
      disabled={busy}
      className="flex shrink-0 items-center gap-2 text-sm"
      title="Включить / выключить"
    >
      <span className={`text-slate-500 ${checked ? "" : "font-medium text-slate-300"}`}>{labels[1]}</span>
      <span
        className={`relative inline-flex h-6 w-12 items-center rounded-full transition ${
          checked ? "bg-emerald-500" : "bg-slate-700"
        } ${busy ? "opacity-60" : ""}`}
      >
        <span
          className={`inline-block h-5 w-5 transform rounded-full bg-white transition ${
            checked ? "translate-x-6" : "translate-x-0.5"
          }`}
        />
      </span>
      <span className={`text-slate-500 ${checked ? "font-medium text-emerald-300" : ""}`}>{labels[0]}</span>
    </button>
  );
}