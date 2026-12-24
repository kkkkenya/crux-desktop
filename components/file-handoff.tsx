"use client";

/** Files picked on the Files page go to the session (or home box) the student came from, as if added there. */
import { useEffect } from "react";
import { usePathname } from "next/navigation";
import { activeNav } from "@/components/crux-nav";
import { INSERT_FILE_PATHS_EVENT } from "@/components/path-input";

let waiting: string[] = [];
let studyPath = "/";

/** Keeps the files for the next box that opens. Returns the page to go to. */
export function sendFilesToSession(paths: string[]): string {
	waiting = [...waiting, ...paths];
	return studyPath;
}

/** Puts files into the open box. False when no screen with a box is open. */
export function insertFiles(paths: string[]): boolean {
	const editor = document.querySelector<HTMLElement>("[data-file-path-default]");
	if (!editor) return false;
	editor.dispatchEvent(new CustomEvent(INSERT_FILE_PATHS_EVENT, { detail: paths }));
	editor.focus();
	return true;
}

export function FileHandoff() {
	const pathname = usePathname();
	useEffect(() => {
		if (activeNav(pathname) !== "home") return;
		studyPath = pathname;
		if (waiting.length === 0) return;
		// The box appears a moment after the page does; a session can take longer to load.
		let tries = 0;
		const timer = setInterval(() => {
			if (insertFiles(waiting)) waiting = [];
			else if (++tries < 100) return;
			clearInterval(timer);
		}, 100);
		return () => clearInterval(timer);
	}, [pathname]);
	return null;
}
