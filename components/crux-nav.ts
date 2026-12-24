/** Where everything is: the rail's places, what sits under More, and the actions any page can ask the rail to run. */

export const NAV = [
	{ id: "home", label: "Home", href: "/" },
	{ id: "map", label: "Map", href: "/map" },
	{ id: "files", label: "Files", href: "/files" },
	{ id: "schemes", label: "Schemes", href: "/schemes" },
	{ id: "rooms", label: "Rooms", href: "/rooms" },
	{ id: "more", label: "More", href: "/more" },
	{ id: "settings", label: "Settings", href: "/settings" },
] as const;
export type NavId = (typeof NAV)[number]["id"];

export const MORE = [
	{ id: "search", label: "Search Crux", hint: "Find anything the app can do (Ctrl+P)" },
	{ id: "practise", label: "Practise", hint: "Problems on what you have learnt" },
	{ id: "surprise", label: "Surprise me", hint: "Crux picks something worth doing now" },
	{ id: "sessions", label: "Your sessions", hint: "Open the list of earlier sessions (Ctrl+B)" },
	{ id: "setup", label: "Set up my units", hint: "Your course, year and units" },
	{ id: "phone", label: "Study from your phone", hint: "Leave this laptop on and study anywhere" },
	{ id: "shortcuts", label: "Keyboard shortcuts", hint: "The full list (?)" },
	{ id: "desk", label: "Hub files desk", hint: "Staff: add and sort files for the Hub" },
] as const;
export type MoreId = (typeof MORE)[number]["id"];

/** The rail place a path belongs to. Sessions belong to Home. */
export function activeNav(path: string | null): NavId | null {
	if (path === null) return null;
	if (path === "/" || path.startsWith("/chat/")) return "home";
	return NAV.find((n) => n.href !== "/" && (path === n.href || path.startsWith(`${n.href}/`)))?.id ?? null;
}

const RUN = "crux:run";
/** Ask the rail (always mounted) to do something, e.g. open the search palette from the More page. */
export const runCrux = (id: MoreId) => { window.dispatchEvent(new CustomEvent(RUN, { detail: id })); };
export function onRunCrux(handler: (id: string) => void): () => void {
	const listener = (event: Event) => handler(String((event as CustomEvent).detail));
	window.addEventListener(RUN, listener);
	return () => window.removeEventListener(RUN, listener);
}
