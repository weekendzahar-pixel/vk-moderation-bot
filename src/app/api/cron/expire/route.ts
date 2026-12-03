import { expireSanctions } from "@/lib/moderation";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

/** Снимает истёкшие мьюты и баны. Дергается планировщиком или кнопкой в панели. */
export async function GET() {
  const result = await expireSanctions();
  return Response.json({ ok: true, ...result });
}

export async function POST() {
  const result = await expireSanctions();
  return Response.json({ ok: true, ...result });
}
