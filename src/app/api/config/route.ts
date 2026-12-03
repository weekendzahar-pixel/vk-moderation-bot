import { getConfig, updateConfig, type ConfigPatch } from "@/lib/config";
import { COMMANDS } from "@/lib/commands";
import { createVkClient, fetchUser, vkUserName, type VkUser } from "@/lib/vk";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

function mask(token: string): string {
  if (!token) return "";
  if (token.length <= 8) return "*".repeat(token.length);
  return `${token.slice(0, 4)}…${token.slice(-4)}`;
}

async function resolveOwner(cfg: {
  ownerId: number;
  resolvedToken: string;
  apiVersion: string;
}): Promise<{ name: string; screenName: string }> {
  if (!cfg.ownerId) return { name: "", screenName: "" };
  const client = createVkClient({ token: cfg.resolvedToken, apiVersion: cfg.apiVersion });
  const user = await fetchUser(client, String(cfg.ownerId));
  if (!user) return { name: `id${cfg.ownerId}`, screenName: "" };
  return { name: vkUserName(user), screenName: user.screen_name ?? "" };
}

/** Превращает vk.ru/aldanovodintsovchernookiy / @id844764586 в строку для users.get. */
function normalizeOwnerRef(raw: string): string {
  return raw
    .trim()
    .replace(/^https?:\/\//i, "")
    .replace(/^(www\.)?vk\.(ru|com)\//i, "")
    .replace(/^@/, "")
    .replace(/\/+$/, "");
}

export async function GET() {
  const cfg = await getConfig();
  const owner = await resolveOwner(cfg);

  return Response.json({
    ok: true,
    config: {
      communityTokenMask: mask(cfg.communityToken),
      tokenFromEnv: (process.env.VK_COMMUNITY_TOKEN ?? process.env.VK_TOKEN ?? "").length > 0 && !cfg.communityToken,
      hasToken: cfg.hasToken,
      confirmCode: cfg.confirmCode,
      apiSecret: cfg.apiSecret,
      apiVersion: cfg.apiVersion,
      commandPrefix: cfg.commandPrefix,
      warnLimit: cfg.warnLimit,
      warnAction: cfg.warnAction,
      warnMuteSeconds: cfg.warnMuteSeconds,
      defaultMuteSeconds: cfg.defaultMuteSeconds,
      autoModEnabled: cfg.autoModEnabled,
      forbiddenWords: cfg.forbiddenWords,
      deleteMutedMessages: cfg.deleteMutedMessages,
      notifyOnAction: cfg.notifyOnAction,
      allowAllUsers: cfg.allowAllUsers,
      trustedUsers: cfg.trustedUsers,
      pollEnabled: cfg.pollEnabled,
      commandsEnabled: cfg.commandsEnabled,
      ownerId: cfg.ownerId,
      ownerName: owner.name || cfg.ownerName,
      ownerScreenName: owner.screenName,
      updatedAt: cfg.updatedAt,
    },
    commands: COMMANDS,
  });
}

export async function PUT(request: Request) {
  let body: Record<string, unknown> = {};
  try {
    body = (await request.json()) as Record<string, unknown>;
  } catch {
    body = {};
  }

  const patch: ConfigPatch = {};

  const stringKeys = ["confirmCode", "apiSecret", "apiVersion", "commandPrefix", "warnAction", "forbiddenWords", "trustedUsers"] as const;
  for (const key of stringKeys) {
    const value = body[key];
    if (typeof value === "string") patch[key] = value;
  }

  const boolKeys = [
    "autoModEnabled",
    "deleteMutedMessages",
    "notifyOnAction",
    "allowAllUsers",
    "pollEnabled",
    "commandsEnabled",
  ] as const;
  for (const key of boolKeys) {
    const value = body[key];
    if (typeof value === "boolean") patch[key] = value;
  }

  const numberKeys = ["warnLimit", "warnMuteSeconds", "defaultMuteSeconds"] as const;
  for (const key of numberKeys) {
    const value = body[key];
    const parsed = Number(value);
    if (Number.isFinite(parsed) && parsed >= 0) patch[key] = Math.floor(parsed);
  }

  if (typeof body.communityToken === "string") {
    const token = body.communityToken.trim();
    // Пустая строка → не трогаем сохранённый токен, чтобы не потерять его случайно.
    if (token.length > 0) patch.communityToken = token;
  }
  if (body.clearToken === true) patch.communityToken = "";

  // Владелец бота: можно задать id или адрес профиля (vk.ru/aldanovodintsovchernookiy).
  const current = await getConfig();
  let ownerError: string | null = null;

  if (typeof body.ownerId === "number" && Number.isFinite(body.ownerId) && body.ownerId > 0) {
    patch.ownerId = Math.floor(body.ownerId);
  } else if (typeof body.ownerRef === "string" && body.ownerRef.trim().length > 0) {
    const ref = normalizeOwnerRef(body.ownerRef);
    const client = createVkClient({ token: current.resolvedToken, apiVersion: current.apiVersion });
    const user: VkUser | null = await fetchUser(client, ref);
    if (user) {
      patch.ownerId = user.id;
      patch.ownerName = vkUserName(user);
    } else {
      ownerError = `Не удалось найти пользователя «${ref}» (нужен токен сообщества)`;
    }
  } else if (body.clearOwner === true) {
    patch.ownerId = 0;
    patch.ownerName = "";
  }

  const cfg = await updateConfig(patch);
  const owner = await resolveOwner(cfg);

  return Response.json({
    ok: !ownerError,
    hasToken: cfg.hasToken,
    ownerId: cfg.ownerId,
    ownerName: owner.name,
    ownerScreenName: owner.screenName,
    error: ownerError,
  });
}
