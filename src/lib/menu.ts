import { addChatToBundle, getBundle, parseBundleButton, removeChatFromBundle, renderChatInfo } from "@/lib/bundles";
import { getConfig } from "@/lib/config";
import type { FormatItem } from "@/lib/format";
import { buildMenuKeyboard, parseMenuPayload, renderClosed, renderLevel, renderMenu } from "@/lib/helpMenu";
import {
  buildGameNoticeKeyboard,
  buildGamesKeyboard,
  gameByKey,
  parseGamePayload,
  renderGameNotice,
  renderGamesClosed,
  renderGamesMenu,
} from "@/lib/games";
import { getMember, isBotOwner } from "@/lib/moderation";
import {
  decideRestoreRequest,
  getRestoreRequest,
  parseRestorePayload,
  renderRestoreDecision,
  requestChatIds,
  unblockChats,
} from "@/lib/restore";
import { getPurge } from "@/lib/purge";
import { levelOf } from "@/lib/ranks";
import {
  answerMenuEvent,
  chatIdFromPeer,
  createVkClient,
  editMessage,
  type VkKeyboard,
} from "@/lib/vk";

/**
 * Нажатие inline-кнопки (событие message_event): меню /помощь и кнопки /чатид.
 *
 * Бот отвечает на нажатие (чтобы у человека не «крутилась» загрузка) и
 * редактирует то же сообщение: так меню «листается» без спама в беседе.
 */

export type MenuEventInput = {
  peerId: number;
  userId: number;
  eventId?: string | null;
  conversationMessageId?: number | null;
  payload: unknown;
  dryRun?: boolean;
};

export type MenuEventResult = {
  /** Это наша кнопка (payload распознан). */
  handled: boolean;
  /** Новый текст сообщения; null — оставить как есть. */
  text: string | null;
  /** Жирный шрифт нового текста. */
  items: FormatItem[];
  /** Новая клавиатура; null — убрать. */
  keyboard: VkKeyboard | null;
  /** Всплывающая подсказка только для нажавшего. */
  snackbar: string | null;
  closed: boolean;
  /** Игровое меню личное — нет (игры общие, доступны всем в беседе). */
  personal?: boolean;
};

/** Минимальный уровень для кнопок /чатид — как у самой команды. */
const BUNDLE_BUTTON_LEVEL = 2;

export async function processMenuEvent(input: MenuEventInput): Promise<MenuEventResult> {
  const result: MenuEventResult = {
    handled: false,
    text: null,
    items: [],
    keyboard: null,
    snackbar: null,
    closed: false,
  };

  const bundleButton = parseBundleButton(input.payload);
  const gamePayload = bundleButton ? null : parseGamePayload(input.payload);
  const restorePayload = bundleButton || gamePayload ? null : parseRestorePayload(input.payload);
  const helpPayload =
    bundleButton || gamePayload || restorePayload ? null : parseMenuPayload(input.payload);
  if (!bundleButton && !gamePayload && !restorePayload && !helpPayload) return result;
  result.handled = true;

  const cfg = await getConfig();
  const client = createVkClient({
    token: cfg.resolvedToken,
    apiVersion: cfg.apiVersion,
    dryRun: input.dryRun ?? !cfg.hasToken,
  });

  const acknowledge = async (snackbar?: string) => {
    if (client.dryRun || !input.eventId) return;
    await answerMenuEvent(client, {
      eventId: input.eventId,
      userId: input.userId,
      peerId: input.peerId,
      snackbar,
    });
  };

  const owner = isBotOwner(cfg, input.userId);

  // Пока реакция бота выключена или человек под /гбанпл — бот с ним не взаимодействует.
  if (!cfg.commandsEnabled || (!owner && (await getPurge(input.userId)))) {
    await acknowledge();
    return result;
  }

  const chatId = chatIdFromPeer(input.peerId);
  const member = chatId > 0 ? await getMember(chatId, input.userId) : null;
  const viewerLevel = member ? await levelOf(member, cfg) : owner ? 6 : 0;

  if (bundleButton) {
    // Кнопки /чатид: добавить беседу в связку или убрать из неё.
    if (!owner && viewerLevel < BUNDLE_BUTTON_LEVEL) {
      result.snackbar = "Нужен Старший Модератор (2 уровень) или выше";
      await acknowledge(result.snackbar);
      return result;
    }

    const bundle = await getBundle();
    if (!bundle) {
      result.snackbar = `Связки нет — создайте её: ${cfg.commandPrefix}связка`;
      await acknowledge(result.snackbar);
      return result;
    }

    if (bundleButton.action === "add") {
      const added = await addChatToBundle(bundle.id, bundleButton.chatId);
      result.snackbar = added ? "Беседа добавлена в связку" : "Беседа уже в связке";
    } else {
      const removed = await removeChatFromBundle(bundle.id, bundleButton.chatId);
      result.snackbar = removed ? "Беседа убрана из связки" : "Беседы не было в связке";
    }

    const info = await renderChatInfo(bundleButton.chatId, cfg.commandPrefix);
    if (!info) {
      result.snackbar = "Беседа не найдена в базе бота";
      await acknowledge(result.snackbar);
      return result;
    }
    result.text = info.rich.text;
    result.items = info.rich.items;
    result.keyboard = info.keyboard;
  } else if (restorePayload) {
    // Кнопки «Да» / «Нет» в личных сообщениях: решение принимает только владелец бота.
    const request = await getRestoreRequest(restorePayload.r);
    let decision = null;

    if (!isBotOwner(cfg, input.userId)) {
      result.snackbar = "Решение принимает только Генеральный Директор";
    } else if (!request || request.status !== "pending") {
      result.snackbar = "Этот запрос уже обработан";
    } else {
      const ids = requestChatIds(request);
      const approved = restorePayload.a === "y";
      if (approved) await unblockChats(ids);
      await decideRestoreRequest(request.id, approved ? "approved" : "rejected", input.userId);
      decision = renderRestoreDecision(approved, ids.length);
      result.keyboard = null;

      // Уведомляем чат, из которого пришёл запрос
      const notifyText = approved
        ? `✅ Генеральный Директор одобрил восстановление. Разблокировано бесед: ${ids.length}. Бот снова работает в ваших беседах!`
        : "❌ Генеральный Директор отклонил запрос. Беседы остаются заблокированными.";
      if (!client.dryRun && request.sourceChatId) {
        const { sendText: sendVkText, peerFromChatId } = await import("@/lib/vk");
        await sendVkText(client, peerFromChatId(request.sourceChatId), notifyText).catch(console.error);
      }
    }

    if (decision) {
      result.text = decision.text;
      result.items = decision.items;
    }
  } else if (gamePayload) {
    // Меню мини-игр общее: нажать может любой участник беседы.
    let rich;
    if (gamePayload.a === "p") {
      rich = renderGameNotice(gameByKey(gamePayload.g));
      result.keyboard = buildGameNoticeKeyboard();
    } else if (gamePayload.a === "b") {
      rich = renderGamesMenu();
      result.keyboard = buildGamesKeyboard();
    } else {
      rich = renderGamesClosed();
      result.keyboard = null;
      result.closed = true;
    }
    result.text = rich.text;
    result.items = rich.items;
  } else if (helpPayload) {
    // Меню /помощь личное: листать его может тот, кто открыл (и владелец бота).
    if (helpPayload.u > 0 && helpPayload.u !== input.userId && !owner) {
      result.snackbar = `Это меню открыл другой участник. Откройте своё: ${cfg.commandPrefix}помощь`;
      await acknowledge(result.snackbar);
      return result;
    }

    const menuOwner = helpPayload.u > 0 ? helpPayload.u : input.userId;
    let rich;
    if (helpPayload.a === "x") {
      rich = renderClosed(cfg.commandPrefix);
      result.keyboard = null;
      result.closed = true;
    } else if (helpPayload.a === "l" && helpPayload.l !== undefined) {
      rich = renderLevel(helpPayload.l, cfg.commandPrefix, viewerLevel);
      result.keyboard = buildMenuKeyboard({ selected: helpPayload.l, owner: menuOwner });
    } else {
      rich = renderMenu(viewerLevel, cfg.commandPrefix);
      result.keyboard = buildMenuKeyboard({ selected: null, owner: menuOwner });
    }
    result.text = rich.text;
    result.items = rich.items;
  }

  await acknowledge(result.snackbar ?? undefined);

  if (!client.dryRun && input.conversationMessageId && result.text) {
    const edited = await editMessage(
      client,
      input.peerId,
      input.conversationMessageId,
      result.text,
      result.keyboard ?? undefined,
      result.items,
    );
    if (!edited.ok) console.error("menu edit failed", edited.error);
  }

  return result;
}
