import { RichText, type FormattedText } from "@/lib/format";
import type { VkButton, VkKeyboard } from "@/lib/vk";

/**
 * Мини-игры и их меню с кнопками — по тому же принципу, что игровое меню /помощь:
 * сообщение с inline-клавиатурой, которое редактируется при нажатии.
 *
 * Пока игры не реализованы: любая кнопка показывает текст «ещё не доступны».
 */

export const GAMES_UNAVAILABLE_TEXT =
  "К сожалению, мини-игры ещё не доступны, они станут доступны в скором времени!";

export type GameKey = "casino" | "duels" | "farm" | "spy";

export type Game = { key: GameKey; emoji: string; title: string };

/** Кнопок в ряд — константа: сетка 2×2 (игры) + строка с закрытием. */
export const GAMES_GRID_COLUMNS = 2;

export const GAMES: Game[] = [
  { key: "casino", emoji: "🎰", title: "Казино" },
  { key: "duels", emoji: "⚔️", title: "Дуэли" },
  { key: "farm", emoji: "🧑‍🌾", title: "Ферма" },
  { key: "spy", emoji: "🕵️", title: "Шпион" },
];

export function gameByKey(key: string | undefined): Game | null {
  if (!key) return null;
  return GAMES.find((game) => game.key === key) ?? null;
}

/** c — всегда "g" (games); a — p (играть), b (назад), x (закрыть); g — ключ игры. */
export type GamePayload = { c: "g"; a: "p" | "b" | "x"; g?: GameKey };

export function encodeGamePayload(payload: GamePayload): string {
  return JSON.stringify(payload);
}

export function parseGamePayload(raw: unknown): GamePayload | null {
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
  if (data.c !== "g") return null;

  const action = data.a;
  if (action !== "p" && action !== "b" && action !== "x") return null;

  const game = data.g === undefined ? undefined : String(data.g);
  if (action === "p" && !gameByKey(game)) return null;
  if (action === "p") return { c: "g", a: "p", g: game as GameKey };
  return { c: "g", a: action };
}

/** Меню игр: 4 игры в 2 колонки + строка «Закрыть». */
export function buildGamesKeyboard(): VkKeyboard {
  const buttons: VkButton[] = GAMES.map((game) => ({
    action: {
      type: "callback",
      label: `${game.emoji} ${game.title}`,
      payload: encodeGamePayload({ c: "g", a: "p", g: game.key }),
    },
    color: "primary",
  }));

  buttons.push({
    action: { type: "callback", label: "✖ Закрыть", payload: encodeGamePayload({ c: "g", a: "x" }) },
    color: "negative",
  });

  const rows: VkButton[][] = [];
  for (let index = 0; index < buttons.length; index += GAMES_GRID_COLUMNS) {
    rows.push(buttons.slice(index, index + GAMES_GRID_COLUMNS));
  }
  return { inline: true, buttons: rows };
}

/** Кнопки под сообщением «игра ещё не доступна». */
export function buildGameNoticeKeyboard(): VkKeyboard {
  return {
    inline: true,
    buttons: [
      [
        {
          action: {
            type: "callback",
            label: "◀️ К играм",
            payload: encodeGamePayload({ c: "g", a: "b" }),
          },
          color: "positive",
        },
        {
          action: { type: "callback", label: "✖ Закрыть", payload: encodeGamePayload({ c: "g", a: "x" }) },
          color: "negative",
        },
      ],
    ],
  };
}

const LINE = "━━━━━━━━━━━━━━━━━━━━";

/** Главный экран меню игр. */
export function renderGamesMenu(): FormattedText {
  return new RichText()
    .bold("🎮 МИНИ-ИГРЫ")
    .add(`\n${LINE}\n`)
    .add("Выберите игру кнопкой ниже.\n")
    .add(`${LINE}\n`)
    .add(GAMES.map((game) => `${game.emoji} ${game.title}`).join(" · "))
    .add("\n\n")
    .add("⌛ Мини-игры появятся в скором времени.")
    .build();
}

/** Экран «игра ещё не доступна» — по нему можно вернуться в меню. */
export function renderGameNotice(game: Game | null): FormattedText {
  const title = game ? `${game.emoji} ${game.title}` : "Мини-игра";
  return new RichText()
    .bold(title)
    .add(`\n${LINE}\n`)
    .add(GAMES_UNAVAILABLE_TEXT)
    .add(`\n${LINE}\n`)
    .add("Вернуться к выбору игры можно кнопкой ниже.")
    .build();
}

/** Меню закрыто. */
export function renderGamesClosed(): FormattedText {
  return new RichText().add("🎮 Меню игр закрыто. Откройте снова: /игры").build();
}
