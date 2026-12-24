import { Home } from "@/components/home";
import { readSettingsRecord } from "@/src/server";
import { slotsConfigured } from "@/src/core";

export const dynamic = "force-dynamic";

/** "New session" is Home: the same box, so there is one place to start. No session exists until the first message is sent.
 *  A static route beats /chat/[id], so "new" is never a session id. */
export default async function NewSessionPage({ searchParams }: { searchParams: Promise<{ mode?: string }> }) {
	const { mode } = await searchParams;
	return <Home initialConfigured={slotsConfigured(readSettingsRecord()?.models)} startMode={mode === "practice" || mode === "teach" ? mode : undefined} />;
}
