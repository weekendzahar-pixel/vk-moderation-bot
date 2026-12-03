import { COMMANDS, globalCommands, publicCommands, type CommandName, type CommandSpec } from "@/lib/commands";
import { RichText, type FormattedText } from "@/lib/format";
import { rankOfLevel } from "@/lib/ranksMeta";
import type { VkButton, VkKeyboard } from "@/lib/vk";

/**
 * Игровое меню /помощь (/хелп): сетка кнопок «Уровень 0–6» + «Закрыть».
 * Нажатие показывает команды выбранного уровня допуска. Глобальные команды
 * здесь не показываются никогда — они есть только в /гхелп.
 *
 * Колонок в сетке — константа: 2 колонки × 4 ряда = 8 кнопок (7 уровней + «Закрыть»).
 * Команды в тексте выделяются: маркер ▶️ и жирное название команды.
 */

export const HELP_GRID_COLUMNS = 2;
export const MENU_LEVELS = [0, 1, 2, 3, 4, 5, 6];

const LINE = "━━━━━━━━━━━━━━━━━━";

/** c — всегда "h" (help); a — действие: l (уровень), m (меню), x (закрыть); u — кто открыл меню. */
export type MenuPayload = { c: "h"; a: "l" | "m" | "x"; l?: number; u: number };

export function encodePayload(payload: MenuPayload): string {
  return JSON.stringify(payload);
}

export function parseMenuPayload(raw: unknown): MenuPayload | null {
  let value: unknown = raw;
  if (typeof raw === "string") {
    try {
      value = JSON.parse(raw);
    } catch {
      return null;
    }
  }
  if (!value || typeof value !== "object") return null;
  const data = value as Record<string, unknown>;
  if (data.c !== "h") return null;

  const action = data.a;
  if (action !== "l" && action !== "m" && action !== "x") return null;

  const owner = Number(data.u);
  const level = data.l === undefined ? undefined : Number(data.l);
  if (action === "l" && !(level !== undefined && Number.isInteger(level) && level >= 0 && level <= 6)) {
    return null;
  }

  return { c: "h", a: action, l: level, u: Number.isFinite(owner) ? owner : 0 };
}

/** Сетка кнопок: 7 уровней + «Закрыть», по HELP_GRID_COLUMNS в ряд. */
export function buildMenuKeyboard(params: {
  selected: number | null;
  owner: number;
  columns?: number;
}): VkKeyboard {
  const columns = params.columns ?? HELP_GRID_COLUMNS;

  const buttons: VkButton[] = MENU_LEVELS.map((level) => {
    const active = params.selected === level;
    return {
      action: {
        type: "callback",
        label: `${active ? "▸ " : ""}Уровень ${level}`,
        payload: encodePayload({ c: "h", a: "l", l: level, u: params.owner }),
      },
      color: active ? "primary" : "secondary",
    };
  });

  buttons.push({
    action: {
      type: "callback",
      label: "✖ Закрыть",
      payload: encodePayload({ c: "h", a: "x", u: params.owner }),
    },
    color: "negative",
  });

  const rows: VkButton[][] = [];
  for (let index = 0; index < buttons.length; index += columns) {
    rows.push(buttons.slice(index, index + columns));
  }
  return { inline: true, buttons: rows };
}

/**
 * Одна команда в списке: маркер, жирное название команды, аргументы, описание под ней.
 *
 *   ▶️ /варн <id> [причина]
 *       💬 Выдать предупреждение
 */
function addCommand(rt: RichText, prefix: string, spec: CommandSpec): void {
  const [word, ...args] = spec.usage.split(" ");
  rt.add("▶️ ").bold(`${prefix}${word}`);
  for (const extra of spec.shown ?? []) rt.add(" · ").bold(`${prefix}${extra}`);
  if (args.length > 0) rt.add(` ${args.join(" ")}`);
  rt.add("\n").add(`    💬 ${spec.brief}${spec.gdOnly ? " (только ГД)" : ""}\n\n`);
}

/** Главный экран меню. */
export function renderMenu(viewerLevel: number, prefix: string): FormattedText {
  const rank = rankOfLevel(viewerLevel);
  return new RichText()
    .bold("🎮 ЦЕНТР ДОПУСКА")
    .add(`\n${LINE}\n`)
    .add("Выберите уровень административного допуска — покажу, какие команды на нём доступны.\n")
    .add(`${LINE}\n`)
    .add(`🛡 Ваш допуск: Уровень ${viewerLevel} — ${rank.title}\n`)
    .add(`💡 Вызвать меню: ${prefix}помощь или ${prefix}хелп`)
    .build();
}

/** Экран выбранного уровня: только обычные команды, глобальные скрыты. */
export function renderLevel(level: number, prefix: string, viewerLevel: number): FormattedText {
  const rank = rankOfLevel(level);
  const commands = publicCommands().filter((command) => command.level === level);

  const rt = new RichText();
  rt.bold(`🎮 Уровень ${level} — ${rank.title}`).add(`\n${LINE}\n`);

  if (commands.length > 0) {
    rt.add(level === 0 ? "Доступно всем участникам беседы:\n\n" : "Новые команды на этом уровне:\n\n");
    for (const command of commands) addCommand(rt, prefix, command);
  } else {
    rt.add("Новых команд на этом уровне нет — растут полномочия по иерархии.\n\n");
  }

  rt.add(`${LINE}\n`);

  if (level > 0) {
    const range = level === 1 ? "уровне 0" : `уровнях 0–${level - 1}`;
    const below = level === 1 ? "уровня 0" : `уровней 0–${level - 1}`;
    rt.add(`➕ Плюс всё, что доступно на ${range}\n`);
    rt.add(`⚔️ Может наказывать участников ${below}\n`);
  }

  if (level >= 1 && level <= 5 && rank.grantCommand) {
    rt.add(`🎖 Получить: ${prefix}${rank.grantCommand.replace(/^\//, "")} — выдаёт ${rank.grantBy}\n`);
  }
  if (level === 6) rt.add("👑 Получить: только настоящий владелец сообщества ВКонтакте\n");
  if (viewerLevel === level) rt.add("📍 Это ваш текущий уровень\n");

  return rt.build();
}

export function renderClosed(prefix: string): FormattedText {
  return new RichText().add(`🎮 Меню закрыто. Откройте снова: ${prefix}помощь или ${prefix}хелп`).build();
}

/** /гхелп: все глобальные команды. Показывается только людям с глобальной ролью. */
export function renderGlobalHelp(prefix: string): FormattedText {
  const byName = new Map(COMMANDS.map((command) => [command.name, command]));
  const groups: { title: string; names: CommandName[] }[] = [
    { title: "🚫 Блокировки пользователей", names: ["banall", "unbanall", "gpurge", "amnesty"] },
    { title: "🔒 Блокировки бесед", names: ["blocklist", "unblockgroup"] },
    { title: "📢 Рассылка и новости", names: ["news", "anon", "newslist", "newsclean"] },
    { title: "ℹ️ Официальные ресурсы", names: ["info", "editinfo"] },
    { title: "👥 Состав и справка", names: ["gstaff", "globalrole", "ghelp"] },
    { title: "🌍 Глобальные роли", names: ["maindeputy", "deputy", "tester", "removeglobalrole"] },
  ];

  const rt = new RichText();
  rt.bold("🌍 ГЛОБАЛЬНЫЕ КОМАНДЫ").add(`\n${LINE}\nДоступны только людям с глобальной ролью.\n`);

  for (const group of groups) {
    rt.add(`${LINE}\n`).bold(group.title).add("\n\n");
    for (const name of group.names) {
      const spec = byName.get(name);
      if (spec?.global) addCommand(rt, prefix, spec);
    }
  }

  // На случай новых глобальных команд, не попавших в группы выше.
  const listed = new Set(groups.flatMap((group) => group.names));
  const rest = globalCommands().filter((spec) => !listed.has(spec.name));
  if (rest.length > 0) {
    rt.add(`${LINE}\n`).bold("➕ Прочее").add("\n\n");
    for (const spec of rest) addCommand(rt, prefix, spec);
  }

  rt.add(`${LINE}\n`);
  rt.add("👑 Только Генеральный Директор: выдача и снятие глобальных ролей, наказания людям с глобальной ролью.\n");
  rt.add("💡 Цель можно указать ответом на сообщение — тогда @упоминание не нужно.");
  return rt.build();
}
