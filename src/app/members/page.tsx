import { MembersPanel } from "./MembersPanel";

export const dynamic = "force-dynamic";

export default async function MembersPage({
  searchParams,
}: {
  searchParams: Promise<{ chatId?: string }>;
}) {
  const params = await searchParams;
  const initialChatId = Number(params.chatId) || 42;

  return <MembersPanel initialChatId={initialChatId} />;
}
