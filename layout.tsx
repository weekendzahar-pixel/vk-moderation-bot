import type { Metadata } from "next";
import type { ReactNode } from "react";
import { AppShell } from "@/components/AppShell";
import "./globals.css";

export const metadata: Metadata = {
  title: "Рынок MANAGER — бот-модератор ВКонтакте",
  description:
    "Бот-модератор сообщества «Рынок MANAGER» для бесед ВКонтакте: исключение участников, мьюты, предупреждения и баны + веб-панель.",
};

export default function RootLayout({ children }: { children: ReactNode }) {
  return (
    <html lang="ru">
      <body className="bg-slate-950 text-slate-200 antialiased">
        <AppShell>{children}</AppShell>
      </body>
    </html>
  );
}
