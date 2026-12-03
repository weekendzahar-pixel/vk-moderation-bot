"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import type { ReactNode } from "react";

const LINKS = [
  { href: "/", label: "Панель", emoji: "📊" },
  { href: "/members", label: "Участники", emoji: "👥" },
  { href: "/actions", label: "Журнал", emoji: "🧾" },
  { href: "/simulator", label: "Симулятор", emoji: "💬" },
  { href: "/settings", label: "Настройки", emoji: "⚙️" },
];

export function AppShell({ children }: { children: ReactNode }) {
  const pathname = usePathname();

  return (
    <div className="min-h-screen bg-[radial-gradient(circle_at_top_left,rgba(124,58,237,0.18),transparent_55%),radial-gradient(circle_at_bottom_right,rgba(14,165,233,0.14),transparent_50%)] text-slate-200">
      <header className="sticky top-0 z-20 border-b border-slate-800/80 bg-slate-950/80 backdrop-blur">
        <div className="mx-auto flex max-w-6xl flex-wrap items-center gap-x-6 gap-y-3 px-4 py-3">
          <Link href="/" className="flex items-center gap-2">
            <span className="grid h-9 w-9 place-items-center rounded-xl bg-gradient-to-br from-violet-500 to-sky-500 text-lg">
              🛡
            </span>
            <span className="leading-tight">
              <span className="block text-sm font-semibold text-slate-50">Рынок MANAGER</span>
              <span className="block text-xs text-slate-400">бот-модератор бесед ВКонтакте</span>
            </span>
          </Link>

          <nav className="flex flex-wrap items-center gap-1">
            {LINKS.map((link) => {
              const active = pathname === link.href;
              return (
                <Link
                  key={link.href}
                  href={link.href}
                  className={`rounded-xl px-3 py-1.5 text-sm font-medium transition ${
                    active
                      ? "bg-violet-600/20 text-violet-200 ring-1 ring-violet-500/40"
                      : "text-slate-300 hover:bg-slate-800/70"
                  }`}
                >
                  <span className="mr-1.5">{link.emoji}</span>
                  {link.label}
                </Link>
              );
            })}
          </nav>
        </div>
      </header>

      <main className="mx-auto max-w-6xl px-4 py-8">{children}</main>

      <footer className="mx-auto max-w-6xl px-4 pb-10 text-xs text-slate-500">
        Бот работает в двух режимах: демо (без токена — все действия пишутся в базу) и онлайн
        (с токеном сообщества — команды исполняются через VK API).
      </footer>
    </div>
  );
}
