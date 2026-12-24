/** Which settings page a section name opens. Older names (keys, agent, keyboard) come from deep links and the app menu. */
import { SEARCH_ENGINES } from "@/src/core";

export type SettingsView = "main" | "accounts" | "advanced" | "instructions" | "shortcuts";

const VIEWS: Readonly<Record<string, SettingsView>> = {
	accounts: "accounts", advanced: "advanced", instructions: "instructions", shortcuts: "shortcuts",
	keys: "accounts", agent: "advanced", keyboard: "shortcuts",
};
/** Keys that belong to a tool, not to an AI account: they sit beside that tool in Advanced. */
const TOOL_KEYS: ReadonlySet<string> = new Set(["DEEPGRAM_API_KEY", ...SEARCH_ENGINES.map(({ envVar }) => envVar)]);

export function settingsView(section?: string | null, row?: string | null): SettingsView {
	if (section === "keys" && row && TOOL_KEYS.has(row)) return "advanced";
	return (section && Object.hasOwn(VIEWS, section) && VIEWS[section]) || "main";
}

export function settingsHref(section?: string, row?: string): string {
	const query = new URLSearchParams();
	if (section) query.set("section", section);
	if (row) query.set("row", row);
	return query.size ? `/settings?${query}` : "/settings";
}
