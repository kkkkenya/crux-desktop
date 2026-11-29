import { Type } from "typebox";
import type { AgentTool } from "@earendil-works/pi-agent-core";
import { serverExecute } from "../tool-execute.ts";
import { cruxRequest, type CruxBridgeReply } from "../crux-bridge.ts";

/**
 * Hub tools (Crux desktop, 2026-11-12): the Study Hub's notes and past papers,
 * the files the Hub bot posts for each unit, found and opened by the tutor
 * itself. hub_files lists; hub_download saves one file to Documents/Crux/Hub
 * (once: a saved file is reused and costs no daily download) and returns its
 * local path, which the tutor then reads with pdf (PDFs) or read (other files).
 */

type Unit = { code: string; title: string };
type HubFile = { id: string; name: string; paper: boolean; pages: number | null; path: string | null };
type Request = <T>(op: "units" | "files" | "download", fields?: Record<string, unknown>) => Promise<CruxBridgeReply<T>>;

const UNIT_CODE = /^[A-Za-z]{2,5}\s?\d{3}[A-Za-z]?$/;
/** "emm312", "EMM 312" → "EMM 312" (the Hub's spelling). */
export function unitCode(input: string): string | null {
	const m = /^\s*([A-Za-z]{2,5})\s*(\d{3}[A-Za-z]?)\s*$/.exec(input);
	return m ? `${m[1]!.toUpperCase()} ${m[2]!.toUpperCase()}` : null;
}

/** The units whose code or title holds every word of the query, best eight. */
export function findUnits(units: readonly Unit[], query: string): Unit[] {
	const words = query.toLowerCase().split(/\s+/).filter(Boolean);
	if (!words.length) return [];
	return units.filter((u) => { const hay = `${u.code} ${u.title}`.toLowerCase(); return words.every((w) => hay.includes(w)); }).slice(0, 8);
}

export function formatFiles(unit: string, files: readonly HubFile[], note: string | null): string {
	if (!files.length) return `${unit} has no hub files yet.${note ? ` ${note}` : ""}`;
	const line = (f: HubFile) => `- [${f.id}] ${f.name}${f.pages ? ` (${f.pages} pages)` : ""}${f.path ? ` — saved: ${f.path}` : ""}`;
	const papers = files.filter((f) => f.paper), notes = files.filter((f) => !f.paper);
	return [
		`Hub files for ${unit} (id in brackets; files marked "saved" can be read at that path now):`,
		...(notes.length ? ["Notes and books:", ...notes.map(line)] : []),
		...(papers.length ? ["Past papers:", ...papers.map(line)] : []),
		"To open one, call hub_download with the unit and the id (the name is optional), then read the path it returns: PDFs with the pdf tool, other files with read.",
	].join("\n");
}

const squash = (s: string) => s.toLowerCase().normalize("NFKD").replace(/\.[a-z0-9]{2,4}$/, "").replace(/[^a-z0-9]+/g, "");

function distance(a: string, b: string): number {
	let prev = Array.from({ length: b.length + 1 }, (_, j) => j);
	for (let i = 1; i <= a.length; i++) {
		const cur = [i];
		for (let j = 1; j <= b.length; j++) cur[j] = Math.min(prev[j]! + 1, cur[j - 1]! + 1, prev[j - 1]! + (a[i - 1] === b[j - 1] ? 0 : 1));
		prev = cur;
	}
	return prev[b.length]!;
}

/** Whether any character that differs between the two names (by alignment) is a digit. */
function differsByDigit(a: string, b: string): boolean {
	let i = 0, j = 0;
	while (i < a.length && a[i] === b[j] && j < b.length) { i++; j++; }
	let ea = a.length, eb = b.length;
	while (ea > i && eb > j && a[ea - 1] === b[eb - 1]) { ea--; eb--; }
	return /\d/.test(a.slice(i, ea) + b.slice(j, eb));
}

/**
 * Which hub file the model means. The id is the identity: when it is in the unit's list, that file wins and its real
 * name is used (a typo in a name must never save a second copy). Only without a usable id is the name used: an exact
 * match once case, punctuation and the extension are ignored, else the one clearly nearest name (a few letters off).
 */
export function resolveHubFile(files: readonly HubFile[], id: string | undefined, name: string | undefined): { file: HubFile } | { error: string } {
	const wanted = id?.trim() ?? "";
	if (/^\d+$/.test(wanted)) {
		const byId = files.find((f) => f.id === wanted);
		if (byId) return { file: byId };
	}
	const typed = squash(name ?? "");
	if (!typed) return { error: wanted ? `"${wanted}" is not a hub file id. Use the id in brackets from hub_files.` : "Give the file's id from hub_files." };
	const scored = files.map((f) => ({ f, d: distance(typed, squash(f.name)) })).sort((a, b) => a.d - b.d);
	const best = scored[0];
	if (best && best.d === 0 && scored[1]?.d !== 0) return { file: best.f };
	// A near match whose differing characters include a digit is a different file (cat 1 vs cat 2), not a typo.
	const near = best && best.d <= Math.max(2, Math.floor(typed.length * 0.1)) && (scored[1] === undefined || scored[1].d > best.d) && !differsByDigit(typed, squash(best.f.name));
	if (near) return { file: best!.f };
	const hint = scored.slice(0, 3).map((x) => `[${x.f.id}] ${x.f.name}`).join("; ");
	return { error: `No hub file matches ${wanted ? `id "${wanted}" or ` : ""}the name "${name ?? ""}".${hint ? ` Closest: ${hint}.` : ""} Use the id in brackets from hub_files.` };
}

const filesInput = Type.Object({
	unit: Type.Optional(Type.String({ description: "A unit code such as \"EMM 312\". Omit to list the student's own units." })),
	search: Type.Optional(Type.String({ description: "Words to find a unit by title when the code is unknown, e.g. \"fluid mechanics\"." })),
});
const downloadInput = Type.Object({
	unit: Type.String({ description: "The unit code, e.g. \"EMM 312\"." }),
	id: Type.Optional(Type.String({ description: "The file's id from hub_files (the number in brackets). The id decides which file; the name only helps when the id is missing." })),
	name: Type.Optional(Type.String({ description: "The file's name from hub_files." })),
});

export function createHubTools(request: Request = cruxRequest): Record<string, AgentTool<any>> {
	return {
		hub_files: {
			name: "hub_files",
			label: "hub_files",
			description:
				"The Study Hub's files: lecture notes, books and past papers posted for each university unit. " +
				"With no arguments, lists the student's own units. With `search`, finds units by title. " +
				"With `unit`, lists that unit's notes and past papers. Use it when the student names a unit or topic " +
				"so the lesson follows their course material and past papers.",
			parameters: filesInput,
			execute: serverExecute("hub_files", filesInput, async ({ unit, search }) => {
				if (unit) {
					const code = unitCode(unit);
					if (!code) return `"${unit}" is not a unit code. Use a code like "EMM 312", or call hub_files with search.`;
					const reply = await request<{ note: string | null; files: HubFile[] }>("files", { unit: code });
					if (!reply.ok) return `hub_files failed: ${reply.error}`;
					return formatFiles(code, reply.value.files, reply.value.note);
				}
				const reply = await request<{ mine: Unit[]; all: Unit[] }>("units");
				if (!reply.ok) return `hub_files failed: ${reply.error}`;
				const { mine, all } = reply.value;
				if (search?.trim()) {
					const found = findUnits(all.length ? all : mine, search);
					return found.length
						? `Units matching "${search}":\n${found.map((u) => `- ${u.code} ${u.title}`).join("\n")}\nCall hub_files with one of these codes to see its files.`
						: `No unit matches "${search}". Try other words, or ask the student for the unit code.`;
				}
				return mine.length
					? `The student's units:\n${mine.map((u) => `- ${u.code} ${u.title}`).join("\n")}`
					: "The student has not picked units on Crux yet. Ask which unit, or call hub_files with search.";
			}),
		},
		hub_download: {
			name: "hub_download",
			label: "hub_download",
			description:
				"Save one Study Hub file to this computer and return its local path, to read with read or pdf. " +
				"A file already saved is reused and costs nothing; a new one uses one of the student's daily downloads, " +
				"so download only what the lesson needs.",
			parameters: downloadInput,
			execute: serverExecute("hub_download", downloadInput, async ({ unit, id, name }) => {
				const code = unitCode(unit);
				if (!code || !UNIT_CODE.test(code)) return `"${unit}" is not a unit code.`;
				const listed = await request<{ note: string | null; files: HubFile[] }>("files", { unit: code });
				let fileId = id?.trim() ?? "";
				let fileName = name ?? "";
				if (listed.ok && Array.isArray(listed.value?.files)) {
					const found = resolveHubFile(listed.value.files, id, name);
					if ("error" in found) return found.error;
					fileId = found.file.id;
					fileName = found.file.name;
				} else if (!/^\d+$/.test(fileId)) {
					return fileId ? `"${fileId}" is not a hub file id. Use the id in brackets from hub_files.` : "Give the file's id from hub_files.";
				}
				if (!fileName) return "Give the file's name along with its id.";
				const reply = await request<{ path: string; left: number | null; cached: boolean }>("download", { unit: code, fileId, name: fileName });
				if (!reply.ok) return `hub_download failed: ${reply.error}`;
				const left = typeof reply.value.left === "number" ? ` ${reply.value.left} downloads left today.` : "";
				return `${reply.value.cached ? "Already saved" : "Saved"}: ${reply.value.path}.${left} Read it with ${/\.pdf$/i.test(reply.value.path) ? "pdf (read does not open PDFs)" : "read"}.`;
			}),
		},
	};
}

export const hubTools = createHubTools();
