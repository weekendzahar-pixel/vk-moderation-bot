"use client";

import { useCallback, useEffect, useState } from "react";
import { apiGet, apiPut, Button, Card, formatSeconds, Pill } from "@/components/ui";

type ConfigForm = {
  communityTokenMask: string;
  tokenFromEnv: boolean;
  hasToken: boolean;
  confirmCode: string;
  apiSecret: string;
  apiVersion: string;
  commandPrefix: string;
  warnLimit: number;
  warnAction: string;
  warnMuteSeconds: number;
  defaultMuteSeconds: number;
  autoModEnabled: boolean;
  forbiddenWords: string;
  deleteMutedMessages: boolean;
  notifyOnAction: boolean;
  allowAllUsers: boolean;
  trustedUsers: string;
  pollEnabled: boolean;
  commandsEnabled: boolean;
  ownerId: number;
  ownerName: string;
  ownerScreenName: string;
};

type CommandSpec = {
  name: string;
  aliases: string[];
  title: string;
  usage: string;
  description: string;
  examples: string[];
  danger?: boolean;
  level: number;
  global?: boolean;
  gdOnly?: boolean;
  brief: string;
};

export default function SettingsPage() {
  const [form, setForm] = useState<ConfigForm | null>(null);
  const [commands, setCommands] = useState<CommandSpec[]>([]);
  const [token, setToken] = useState("");
  const [ownerRef, setOwnerRef] = useState("");
  const [saved, setSaved] = useState<string | null>(null);
  const [origin, setOrigin] = useState("");
  const [busy, setBusy] = useState(false);

  const load = useCallback(async () => {
    const result = await apiGet<{ config: ConfigForm; commands: CommandSpec[] }>("/api/config");
    setForm(result.config);
    setCommands(result.commands ?? []);
    setOwnerRef(result.config.ownerScreenName || (result.config.ownerId ? String(result.config.ownerId) : ""));
  }, []);

  useEffect(() => {
    void load();
    setOrigin(window.location.origin);
  }, [load]);

  function update<K extends keyof ConfigForm>(key: K, value: ConfigForm[K]) {
    setForm((prev) => (prev ? { ...prev, [key]: value } : prev));
  }

  async function save() {
    if (!form) return;
    setBusy(true);
    try {
      const payload: Record<string, unknown> = {
        confirmCode: form.confirmCode,
        apiSecret: form.apiSecret,
        apiVersion: form.apiVersion,
        commandPrefix: form.commandPrefix,
        warnLimit: form.warnLimit,
        warnAction: form.warnAction,
        warnMuteSeconds: form.warnMuteSeconds,
        defaultMuteSeconds: form.defaultMuteSeconds,
        autoModEnabled: form.autoModEnabled,
        forbiddenWords: form.forbiddenWords,
        deleteMutedMessages: form.deleteMutedMessages,
        notifyOnAction: form.notifyOnAction,
        allowAllUsers: form.allowAllUsers,
        trustedUsers: form.trustedUsers,
        pollEnabled: form.pollEnabled,
        commandsEnabled: form.commandsEnabled,
      };
      if (token.trim().length > 0) payload.communityToken = token.trim();
      if (ownerRef.trim().length > 0) payload.ownerRef = ownerRef.trim();

      const result = await apiPut<{ ok: boolean; error?: string | null; ownerId?: number }>(
        "/api/config",
        payload,
      );
      setToken("");
      setSaved(
        result.ok
          ? result.ownerId
            ? `Сохранено. Владелец бота: id${result.ownerId}`
            : "Настройки сохранены"
          : (result.error ?? "Настройки сохранены"),
      );
      await load();
    } catch {
      setSaved("Не удалось сохранить настройки");
    } finally {
      setBusy(false);
      setTimeout(() => setSaved(null), 4000);
    }
  }

  async function clearToken() {
    setBusy(true);
    await apiPut("/api/config", { clearToken: true });
    setBusy(false);
    setSaved("Токен удалён — бот вернулся в демо-режим");
    await load();
  }

  const webhookUrl = `${origin}/api/vk/webhook`;

  return (
    <div className="space-y-6">
      <Card
        title="Подключение сообщества ВКонтакте"
        subtitle="Токен нужен, чтобы бот реально исключал участников и писал в беседу"
        action={<Pill tone={form?.hasToken ? "ok" : "warn"}>{form?.hasToken ? "боевой режим" : "демо-режим"}</Pill>}
      >
        <div className="grid gap-4 lg:grid-cols-[1fr_1fr]">
          <div className="space-y-3">
            <label className="block text-sm">
              <span className="mb-1 block text-slate-300">Токен сообщества (messages + manage)</span>
              <input
                value={token}
                onChange={(event) => setToken(event.target.value)}
                placeholder={form?.communityTokenMask || "вставьте токен из настроек сообщества"}
                className="w-full rounded-xl border border-slate-700 bg-slate-900 px-3 py-2 text-sm text-slate-200 placeholder:text-slate-500"
              />
              <span className="mt-1 block text-xs text-slate-500">
                Управление → Работа с API → Ключи доступа → Создать ключ. Отметьте «Сообщения сообщества» и
                «Управление сообществом».
              </span>
            </label>

            <div className="flex flex-wrap gap-2">
              <Button tone="primary" onClick={save} disabled={busy}>
                💾 Сохранить настройки
              </Button>
              {form?.hasToken && (
                <Button tone="danger" onClick={clearToken} disabled={busy}>
                  🗑 Удалить токен
                </Button>
              )}
            </div>
            {saved && <p className="text-sm text-emerald-300">{saved}</p>}
            {form?.tokenFromEnv && (
              <p className="text-xs text-slate-400">
                Найден переменная окружения VK_COMMUNITY_TOKEN — она используется как резервный вариант.
              </p>
            )}
          </div>

          <div className="space-y-3 rounded-2xl border border-slate-800 bg-slate-950/60 p-4">
            <p className="text-sm font-semibold text-slate-200">Callback API (для публичного адреса)</p>
            <ol className="list-decimal space-y-1 pl-5 text-xs text-slate-400">
              <li>Управление → Работа с API → Callback API.</li>
              <li>Укажите адрес: <code className="text-violet-300">{webhookUrl}</code></li>
              <li>Строка подтверждения: <code className="text-violet-300">{form?.confirmCode || "modbot"}</code></li>
              <li>Типы событий: <b>message_new</b>.</li>
              <li>Секретную строку вставьте в поле ниже (если задали).</li>
            </ol>
            <div className="grid gap-2 sm:grid-cols-2">
              <Field label="Строка подтверждения" value={form?.confirmCode ?? ""} onChange={(v) => update("confirmCode", v)} />
              <Field label="Секретная строка" value={form?.apiSecret ?? ""} onChange={(v) => update("apiSecret", v)} />
            </div>
            <p className="text-xs text-slate-500">
              Если адрес недоступен из интернета — используйте кнопку «Запустить Long Poll» на панели: бот сам
              заберёт сообщения через Bots Long Poll API.
            </p>
          </div>
        </div>
      </Card>

      <Card
        title="👑 Владелец бота"
        subtitle="Адрес профиля или id. Владелец защищён от любых наказаний и исключений, а сам может наказывать кого угодно в любой беседе"
        action={
          <Pill tone={form?.ownerId ? "ok" : "warn"}>
            {form?.ownerId ? `${form.ownerName || "задан"} · id${form.ownerId}` : "не задан"}
          </Pill>
        }
      >
        <div className="grid gap-4 md:grid-cols-[1fr_1.4fr]">
          <label className="block text-sm">
            <span className="mb-1 block text-slate-300">Профиль владельца</span>
            <input
              value={ownerRef}
              onChange={(event) => setOwnerRef(event.target.value)}
              placeholder="vk.ru/aldanovodintsovchernookiy"
              className="w-full rounded-xl border border-slate-700 bg-slate-900 px-3 py-2 text-sm text-slate-200 placeholder:text-slate-500"
            />
            <span className="mt-1 block text-xs text-slate-500">
              Принимает вид vk.ru/screen_name, @screen_name или числовой id.
            </span>
          </label>

          <ul className="space-y-1.5 rounded-2xl border border-slate-800 bg-slate-950/60 p-4 text-xs text-slate-400">
            <li>👑 Ему нельзя выдать ни варн, ни мьют, ни бан, ни исключение — ни из чата, ни из панели.</li>
            <li>🛡 Если его попытаются исключить из беседы, бот вернёт его обратно.</li>
            <li>⚡ Он может наказывать любых участников в любых беседах, даже при выключенных правах для остальных.</li>
            <li>🚫 Исключить из беседы он может кого угодно, <b>кроме владельцев самих бесед</b>.</li>
          </ul>
        </div>
      </Card>

      <div className="grid gap-6 lg:grid-cols-2">
        <Card title="Правила модерации" subtitle="Лимиты и автоматические наказания">
          <div className="grid gap-3 sm:grid-cols-2">
            <Field label="Префикс команд" value={form?.commandPrefix ?? "/"} onChange={(v) => update("commandPrefix", v)} />
            <NumberField
              label="Лимит варнов"
              value={form?.warnLimit ?? 3}
              onChange={(v) => update("warnLimit", v)}
            />
            <label className="block text-sm">
              <span className="mb-1 block text-slate-300">Наказание за варны</span>
              <select
                value={form?.warnAction ?? "mute"}
                onChange={(event) => update("warnAction", event.target.value)}
                className="w-full rounded-xl border border-slate-700 bg-slate-900 px-3 py-2 text-sm text-slate-200"
              >
                <option value="mute">мьют</option>
                <option value="kick">исключение</option>
                <option value="ban">бан</option>
              </select>
            </label>
            <NumberField
              label="Мьют при варнах (сек)"
              value={form?.warnMuteSeconds ?? 600}
              onChange={(v) => update("warnMuteSeconds", v)}
            />
            <NumberField
              label="Мьют по умолчанию (сек)"
              value={form?.defaultMuteSeconds ?? 600}
              onChange={(v) => update("defaultMuteSeconds", v)}
            />
            <Field label="Версия API" value={form?.apiVersion ?? "5.199"} onChange={(v) => update("apiVersion", v)} />
          </div>
          <p className="mt-3 text-xs text-slate-500">
            Текущий мьют по умолчанию: {formatSeconds(form?.defaultMuteSeconds ?? null)} · наказание за{" "}
            {form?.warnLimit ?? 0} варна: {form?.warnAction === "kick" ? "исключение" : form?.warnAction === "ban" ? "бан" : "мьют"}
          </p>
        </Card>

        <Card title="Автомодерация и права" subtitle="Стоп-слова, удаление сообщений, кто может командовать">
          <label className="block text-sm">
            <span className="mb-1 block text-slate-300">Запрещённые слова (через запятую)</span>
            <textarea
              value={form?.forbiddenWords ?? ""}
              onChange={(event) => update("forbiddenWords", event.target.value)}
              rows={3}
              className="w-full rounded-xl border border-slate-700 bg-slate-900 px-3 py-2 text-sm text-slate-200"
            />
          </label>
          <div className="mt-3 space-y-2 text-sm">
            <Toggle
              label="Автомодерация стоп-слов"
              checked={form?.autoModEnabled ?? true}
              onChange={(v) => update("autoModEnabled", v)}
            />
            <Toggle
              label="Удалять сообщения замьюченных"
              checked={form?.deleteMutedMessages ?? true}
              onChange={(v) => update("deleteMutedMessages", v)}
            />
            <Toggle
              label="Писать отчёты в беседу"
              checked={form?.notifyOnAction ?? true}
              onChange={(v) => update("notifyOnAction", v)}
            />
            <Toggle
              label="Команды доступны всем участникам"
              checked={form?.allowAllUsers ?? true}
              onChange={(v) => update("allowAllUsers", v)}
            />
          </div>
          <label className="mt-3 block text-sm">
            <span className="mb-1 block text-slate-300">
              Доверенные id (всегда могут командовать, через запятую)
            </span>
            <input
              value={form?.trustedUsers ?? ""}
              onChange={(event) => update("trustedUsers", event.target.value)}
              placeholder="123456, 654321"
              className="w-full rounded-xl border border-slate-700 bg-slate-900 px-3 py-2 text-sm text-slate-200 placeholder:text-slate-500"
            />
          </label>
        </Card>
      </div>

      <Card
        title="Работа бота"
        subtitle="Постоянный Long Poll и разрешение реагировать на команды"
        action={
          <Pill tone={form?.commandsEnabled ? "ok" : "warn"}>
            {form?.commandsEnabled ? "🟢 бот отвечает" : "⏸ бот молчит"}
          </Pill>
        }
      >
        <div className="grid gap-3 md:grid-cols-2">
          <div className="rounded-2xl border border-slate-800 bg-slate-900/50 p-4">
            <div className="flex items-center justify-between gap-3">
              <div>
                <p className="text-sm font-medium text-slate-200">Постоянный Long Poll</p>
                <p className="mt-1 text-xs text-slate-400">
                  Фоновый опрос VK при старте сервера: сообщения принимаются без кнопок и публичного
                  адреса.
                </p>
              </div>
            </div>
            <div className="mt-3">
              <Toggle
                label={form?.pollEnabled ? "Long Poll включён" : "Long Poll выключен"}
                checked={form?.pollEnabled ?? false}
                onChange={(value) => update("pollEnabled", value)}
              />
            </div>
          </div>

          <div className="rounded-2xl border border-slate-800 bg-slate-900/50 p-4">
            <p className="text-sm font-medium text-slate-200">Реакция на команды</p>
            <p className="mt-1 text-xs text-slate-400">
              Пока выключено, бот игнорирует команды и стоп-слова в беседах. Санкции из панели действуют
              всегда.
            </p>
            <div className="mt-3">
              <Toggle
                label={form?.commandsEnabled ? "Реакция включена" : "Реакция выключена"}
                checked={form?.commandsEnabled ?? false}
                onChange={(value) => update("commandsEnabled", value)}
              />
            </div>
          </div>
        </div>
      </Card>

      <Card title="Команды бота" subtitle="Работают в беседе с префиксом из настроек">
        <div className="grid gap-3 md:grid-cols-2">
          {commands.map((command) => (
            <div
              key={command.name}
              className={`rounded-2xl border p-4 ${
                command.danger ? "border-rose-500/30 bg-rose-500/5" : "border-slate-800 bg-slate-900/50"
              }`}
            >
              <div className="flex items-center justify-between gap-2">
                <h3 className="text-sm font-semibold text-slate-100">{command.title}</h3>
                <div className="flex shrink-0 flex-wrap justify-end gap-1">
                  {command.global ? (
                    <Pill tone="violet">🌍 {command.gdOnly ? "только ГД" : "глобальная"}</Pill>
                  ) : (
                    <Pill tone="neutral">уровень {command.level}+</Pill>
                  )}
                  {command.danger && <Pill tone="danger">жёсткое</Pill>}
                </div>
              </div>
              <p className="mt-1 font-mono text-xs text-violet-300">
                {form?.commandPrefix ?? "/"}
                {command.usage}
              </p>
              <p className="mt-2 text-sm text-slate-400">{command.description}</p>
              <ul className="mt-2 space-y-1 text-xs text-slate-500">
                {command.examples.map((example) => (
                  <li key={example} className="font-mono">
                    {example}
                  </li>
                ))}
              </ul>
              <p className="mt-2 text-xs text-slate-600">алиасы: {command.aliases.join(", ")}</p>
            </div>
          ))}
        </div>
      </Card>
    </div>
  );
}

function Field({ label, value, onChange }: { label: string; value: string; onChange: (value: string) => void }) {
  return (
    <label className="block text-sm">
      <span className="mb-1 block text-slate-300">{label}</span>
      <input
        value={value}
        onChange={(event) => onChange(event.target.value)}
        className="w-full rounded-xl border border-slate-700 bg-slate-900 px-3 py-2 text-sm text-slate-200"
      />
    </label>
  );
}

function NumberField({ label, value, onChange }: { label: string; value: number; onChange: (value: number) => void }) {
  return (
    <label className="block text-sm">
      <span className="mb-1 block text-slate-300">{label}</span>
      <input
        type="number"
        min={0}
        value={value}
        onChange={(event) => onChange(Number(event.target.value))}
        className="w-full rounded-xl border border-slate-700 bg-slate-900 px-3 py-2 text-sm text-slate-200"
      />
    </label>
  );
}

function Toggle({
  label,
  checked,
  onChange,
}: {
  label: string;
  checked: boolean;
  onChange: (value: boolean) => void;
}) {
  return (
    <label className="flex items-center justify-between gap-3 rounded-xl border border-slate-800 bg-slate-900/50 px-3 py-2">
      <span className="text-slate-300">{label}</span>
      <input
        type="checkbox"
        checked={checked}
        onChange={(event) => onChange(event.target.checked)}
        className="h-4 w-4 accent-violet-500"
      />
    </label>
  );
}
