/** A session's name for display. A session started from files is titled with their quoted paths, which nobody can read
 *  in a list, so a path shows as the file's own name. Only for showing: renaming and saving use the real title. */
const isPath = (text: string) => /^(?:[a-z]:[\\/]|\\\\|~?\/)/i.test(text);
const fileName = (path: string) => (path.split(/[\\/]/).filter(Boolean).pop() ?? "").replace(/\.[a-z0-9]{1,5}$/i, "");

export function sessionLabel(title: string): string {
	const named = title
		.replace(/`([^`]+)`(\s+(?=`))?/g, (whole, inner: string, next: string | undefined) => (isPath(inner) ? fileName(inner) + (next ? ", " : "") : whole))
		// A path the title's length limit cut short: there is no whole file name to show.
		.replace(/`([^`]*)$/, (whole, inner: string) => (isPath(inner) ? "" : whole))
		.trim();
	if (named) return named;
	return title.trim() ? "Session from a file" : "Untitled session";
}
