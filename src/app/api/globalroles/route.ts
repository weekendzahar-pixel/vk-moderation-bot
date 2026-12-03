import { ensureGeneralDirector, GLOBAL_ROLES, listGlobalRoles } from "@/lib/globalRoles";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

/** Глобальные роли организации: структура + кто занимает. */
export async function GET() {
  await ensureGeneralDirector();
  const rows = await listGlobalRoles();

  return Response.json({
    ok: true,
    roles: GLOBAL_ROLES.map((meta) => {
      const holder = rows.find((row) => row.role === meta.key);
      return {
        key: meta.key,
        title: meta.title,
        short: meta.short,
        command: meta.command,
        level: meta.level,
        holderUserId: holder?.vkUserId ?? null,
        grantedByName: holder?.grantedByName ?? null,
        grantedAt: holder?.createdAt ?? null,
      };
    }),
    assignments: rows,
  });
}
