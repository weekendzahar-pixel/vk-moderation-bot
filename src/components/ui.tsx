import type { ReactNode } from "react";

export type Tone = "neutral" | "info" | "warn" | "danger" | "ok" | "violet";

const TONE_CLASSES: Record<Tone, string> = {
  neutral: "bg-slate-800/70 text-slate-300 ring-slate-700",
  info: "bg-sky-500/15 text-sky-300 ring-sky-500/30",
  warn: "bg-amber-500/15 text-amber-300 ring-amber-500/30",
  danger: "bg-rose-500/15 text-rose-300 ring-rose-500/30",
  ok: "bg-emerald-500/15 text-emerald-300 ring-emerald-500/30",
  violet: "bg-violet-500/15 text-violet-300 ring-violet-500/30",
};

export function Pill({ children, tone = "neutral" }: { children: ReactNode; tone?: Tone }) {
  return (
    <span
      className={`inline-flex items-center gap-1 rounded-full px-2.5 py-0.5 text-xs font-medium ring-1 ring-inset ${TONE_CLASSES[tone]}`}
    >
      {children}
    </span>
  );
}

export function Card({
  title,
  subtitle,
  action,
  children,
  className = "",
}: {
  title?: ReactNode;
  subtitle?: ReactNode;
  action?: ReactNode;
  children: ReactNode;
  className?: string;
}) {
  return (
    <section
      className={`rounded-2xl border border-slate-800 bg-slate-900/60 p-5 shadow-[0_18px_40px_rgba(2,6,23,0.45)] backdrop-blur ${className}`}
    >
      {(title || action) && (
        <header className="mb-4 flex flex-wrap items-start justify-between gap-3">
          <div>
            {title && <h2 className="text-base font-semibold text-slate-100">{title}</h2>}
            {subtitle && <p className="mt-1 text-sm text-slate-400">{subtitle}</p>}
          </div>
          {action}
        </header>
      )}
      {children}
    </section>
  );
}

export function Stat({
  label,
  value,
  hint,
  tone = "violet",
}: {
  label: string;
  value: ReactNode;
  hint?: ReactNode;
  tone?: Tone;
}) {
  return (
    <div className="rounded-2xl border border-slate-800 bg-slate-900/60 p-4">
      <div className="flex items-center justify-between gap-2">
        <span className="text-xs font-medium uppercase tracking-wide text-slate-400">{label}</span>
        <Pill tone={tone}>{hint ?? ""}</Pill>
      </div>
      <div className="mt-2 text-3xl font-semibold text-slate-50">{value}</div>
    </div>
  );
}

export function Button({
  children,
  onClick,
  tone = "neutral",
  disabled,
  type = "button",
  className = "",
  title,
}: {
  children: ReactNode;
  onClick?: () => void;
  tone?: "primary" | "danger" | "warn" | "ok" | "ghost" | "neutral";
  disabled?: boolean;
  type?: "button" | "submit";
  className?: string;
  title?: string;
}) {
  const classes: Record<string, string> = {
    primary: "bg-violet-600 text-white hover:bg-violet-500",
    danger: "bg-rose-600/90 text-white hover:bg-rose-500",
    warn: "bg-amber-500/90 text-slate-950 hover:bg-amber-400",
    ok: "bg-emerald-600/90 text-white hover:bg-emerald-500",
    ghost: "bg-slate-800/60 text-slate-200 hover:bg-slate-700/70 ring-1 ring-slate-700",
    neutral: "bg-slate-800 text-slate-100 hover:bg-slate-700 ring-1 ring-slate-700",
  };
  return (
    <button
      type={type}
      title={title}
      onClick={onClick}
      disabled={disabled}
      className={`inline-flex items-center justify-center gap-1.5 rounded-xl px-3 py-1.5 text-sm font-medium transition disabled:cursor-not-allowed disabled:opacity-50 ${classes[tone]} ${className}`}
    >
      {children}
    </button>
  );
}

export const ACTION_META: Record<string, { label: string; emoji: string; tone: Tone }> = {
  kick: { label: "Исключение", emoji: "🚫", tone: "danger" },
  mute: { label: "Мьют", emoji: "🔇", tone: "warn" },
  unmute: { label: "Снятие мьюта", emoji: "🔊", tone: "ok" },
  warn: { label: "Варн", emoji: "⚠️", tone: "warn" },
  unwarn: { label: "Снятие варна", emoji: "🧹", tone: "ok" },
  ban: { label: "Бан", emoji: "⛔", tone: "danger" },
  unban: { label: "Разбан", emoji: "✅", tone: "ok" },
  automod: { label: "Автомодерация", emoji: "🤖", tone: "violet" },
  protect: { label: "Защита владельца", emoji: "👑", tone: "info" },
  banall: { label: "Глобальный бан", emoji: "🌐", tone: "danger" },
  unbanall: { label: "Снятие гбана", emoji: "🌐", tone: "ok" },
  gpurge: { label: "Глобальная чистка", emoji: "🧹", tone: "danger" },
  amnesty: { label: "Амнистия", emoji: "🕊", tone: "ok" },
  news: { label: "Новости во все беседы", emoji: "📣", tone: "violet" },
  clean: { label: "Чистка сообщения", emoji: "🧹", tone: "warn" },
  massclean: { label: "Массовая чистка", emoji: "🧹", tone: "danger" },
  newsclean: { label: "Чистка новости", emoji: "🗑", tone: "warn" },
  bug: { label: "Баг-репорт", emoji: "🐞", tone: "violet" },
  chat_removed: { label: "Беседа удалена из бота", emoji: "🧹", tone: "danger" },
  restore_request: { label: "Запрос на восстановление", emoji: "🔄", tone: "violet" },
  restore_decided: { label: "Решение по восстановлению", emoji: "🔄", tone: "ok" },
  rank_grant: { label: "Выдан ранг", emoji: "🎖", tone: "violet" },
  rank_revoke: { label: "Снят ранг", emoji: "🎖", tone: "neutral" },
  nick_set: { label: "Выдан ник", emoji: "✏️", tone: "ok" },
  nick_remove: { label: "Ник снят", emoji: "🧹", tone: "neutral" },
  global_role_grant: { label: "Глобальная роль выдана", emoji: "🌍", tone: "violet" },
  global_role_revoke: { label: "Глобальная роль снята", emoji: "🌍", tone: "neutral" },
  delete: { label: "Удаление сообщения", emoji: "🗑", tone: "neutral" },
  leave: { label: "Выход из беседы", emoji: "🚪", tone: "neutral" },
};

export function actionMeta(action: string) {
  return ACTION_META[action] ?? { label: action, emoji: "•", tone: "neutral" as Tone };
}

export function formatWhen(input: string | null | undefined): string {
  if (!input) return "—";
  const date = new Date(input);
  if (Number.isNaN(date.getTime())) return "—";
  const diff = Date.now() - date.getTime();
  const minutes = Math.round(diff / 60000);
  if (minutes < 1) return "только что";
  if (minutes < 60) return `${minutes} мин назад`;
  const hours = Math.round(minutes / 60);
  if (hours < 24) return `${hours} ч назад`;
  return date.toLocaleString("ru-RU");
}

export function formatSeconds(seconds: number | null | undefined): string {
  if (seconds === null || seconds === undefined) return "—";
  if (seconds === 0) return "навсегда";
  if (seconds < 60) return `${seconds} с`;
  if (seconds < 3600) return `${Math.round(seconds / 60)} мин`;
  if (seconds < 86400) return `${Math.round(seconds / 3600)} ч`;
  return `${Math.round(seconds / 86400)} д`;
}

export async function apiGet<T>(url: string): Promise<T> {
  const response = await fetch(url, { cache: "no-store" });
  return (await response.json()) as T;
}

export async function apiPost<T>(url: string, body?: unknown): Promise<T> {
  const response = await fetch(url, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body ?? {}),
  });
  return (await response.json()) as T;
}

export async function apiPut<T>(url: string, body?: unknown): Promise<T> {
  const response = await fetch(url, {
    method: "PUT",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body ?? {}),
  });
  return (await response.json()) as T;
}
