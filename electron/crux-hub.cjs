"use strict";
/*
 * Crux account and hub files (Crux desktop, 2026-11-11).
 *
 * The student signs in to Crux in a small window of its own, on the Crux web
 * origin (Discord sign-in). That window uses a dedicated session partition, so
 * the Crux session cookie never reaches the app's own window or the local
 * server. Every call to Crux's API is made here, in the main process, through
 * that partition. The renderer only receives names, tiers, file lists and
 * local file paths.
 *
 * Hub files (notes, past papers) are downloaded once into
 * Documents/Crux/Hub/<unit>/ and reused from there, so opening a file again
 * never spends another daily download. The teaching agent reads them by path,
 * like any other attached file.
 */
const fs = require("node:fs");
const path = require("node:path");
const { pathToFileURL } = require("node:url");
const { activateStaged, applyPatch, currentVersion, failedVersions, stagedPatch, usablePatch } = require("./crux-patch.cjs");
const { chromeColors, readLook } = require("./crux-chrome.cjs");
const { solutionProblems, withPolicy, isSolutionPage, solutionFileName } = require("./solution-page.cjs");

const ORIGIN = (process.env.CRUX_ORIGIN || "https://crux.engineeringhub.site").replace(/\/+$/, "");
const PARTITION = "persist:crux-account";
const SIGN_IN_HOSTS = new Set([new URL(ORIGIN).host, "discord.com", "www.engineeringhub.site"]);
const FILE_HOSTS = new Set(["cdn.discordapp.com", "media.discordapp.net"]);
const MAX_FILE_BYTES = 100 * 1024 * 1024;
// A file download gives up after a minute and is tried once more; at most three run at a time.
const DOWNLOAD_TIMEOUT_MS = 60_000; // with no bytes arriving: a slow but moving download is fine
// A request to Crux ends at this; "long" is for the answers a model writes (the server allows itself 300 s).
const TIMEOUTS = { api: 30_000, long: 310_000 };
const TEXT_RETRY_MS = 10 * 60_000;
const DOWNLOAD_SLOTS = 3;
// Beside each saved PDF: the text Crux already read from it (scans go through OCR on the server).
const SERVER_TEXT_SUFFIX = ".text.json";
// A student who signed in recently can keep studying without a connection for this long.
const OFFLINE_GRACE_MS = 7 * 24 * 60 * 60 * 1000;
const OPS = new Set([
	"status", "login", "logout", "units", "files", "download", "reveal",
	// Study setup, the notes panel and "open in book" (2026-11-12).
	"study", "catalog", "saveSetup", "skipSetup", "addNote", "removeNote", "learn", "makeGuide", "openAt",
	// The Files chip in the session's top bar: a unit's saved files, opened beside the lesson (2026-11-16).
	"local", "openLocal", "bytes",
	// Marking schemes: a unit's schemes beside their papers, and asking for a missing one (2026-11-17).
	"schemes", "askScheme",
	// Study rooms (2026-11-18): the same rooms as Crux web's Focus page (study/server/rooms-routes.js).
	"rooms", "roomHost", "roomJoin", "roomState", "roomAct", "roomLeave", "roomCheckin", "focus",
	// One door to Crux web's API for later features (fixplan-g G0): only the paths in WEB_PATHS.
	"web",
	// Sharing a file with the class, and the contributor board.
	"uploads", "contributors", "share",
	// The new-version notice.
	"updateCheck", "openUpdate", "applyUpdate", "stageUpdate",
]);
// a free trial's end from /api/me: an ISO time, or nothing
const trialEnd = (tier, v) => (tier === "trial" && typeof v === "string" && /^\d{4}-\d{2}-\d{2}T[\d:.]+Z$/.test(v) ? { trialEnds: v } : {});
const ID = /^[\w-]{1,40}$/;
const UNIT = /^[A-Z]{2,5} ?\d{3}[A-Z]?$/;
const DAY = /^\d{4}-\d{2}-\d{2}$/;
// Crux web API paths the window may call through "web" (fixplan-g G0), with the methods each takes. Anything else is
// refused here before it leaves the computer; Crux web checks the account again on its side.
const WEB_PATHS = {
	"/api/state": ["GET"], "/api/learner": ["GET", "POST"], "/api/ai/usage": ["GET"], "/api/usage": ["GET"],
	"/api/attempts/check": ["POST"], "/api/attempts/broke": ["POST"], "/api/teach": ["POST"], "/api/ask/passage": ["POST"],
	"/api/predict": ["GET"], "/api/class": ["GET"], "/api/hub/desk": ["GET"], "/api/hub/sort": ["POST"], "/api/hub/has": ["GET"],
	"/api/progress": ["GET"], "/api/try": ["GET"], "/api/exams": ["GET", "POST"],
};
/** "/api/x?y=z" split and checked: a listed path, plain characters only, the query as simple key=value pairs. */
function webTarget(method, raw) {
	const s = String(raw || "");
	const [p, q = ""] = s.split("?");
	if (!Object.prototype.hasOwnProperty.call(WEB_PATHS, p) || !WEB_PATHS[p].includes(String(method))) return null;
	if (q.length > 500 || !/^([\w-]+=[\w%.:@ +-]*(&[\w-]+=[\w%.:@ +-]*)*)?$/.test(q)) return null;
	return q ? `${p}?${q}` : p;
}
// a room code: four letters, no vowels (study/server/defs.js ROOMS.codeLetters); a person's handle in a room
const ROOM_CODE = /^[BCDFGHJKLMNPQRSTVWXZ]{4}$/;
const ROOM_ACTIONS = new Set(["start", "pause", "resume", "skip", "settings", "end", "lock", "unlock", "remove", "host", "rename", "work", "board", "voice"]);
const PUBLIC_ROOM_IDS = new Set(["hub", "long"]);
const text = (v, max) => String(v ?? "").trim().slice(0, max);

class CruxError extends Error {
	constructor(code, message, extra) {
		super(message);
		this.code = code;
		this.extra = extra;
	}
}

/** Whether release version a (x.y.z) is newer than b. */
function newerVersion(a, b) {
	const pa = String(a).split(".").map(Number), pb = String(b).split(".").map(Number);
	for (let i = 0; i < 3; i++) { if ((pa[i] || 0) !== (pb[i] || 0)) return (pa[i] || 0) > (pb[i] || 0); }
	return false;
}

/** A name that is safe as one path segment on Windows, macOS and Linux. */
function safeSegment(name, fallback) {
	const cleaned = String(name ?? "")
		.replace(/[<>:"/\\|?*\u0000-\u001f]/g, "_")
		.replace(/\s+/g, " ")
		.replace(/^[ .]+|[ .]+$/g, "")
		.slice(0, 150);
	if (!cleaned || /^(con|prn|aux|nul|com\d|lpt\d)(\..*)?$/i.test(cleaned)) return fallback;
	return cleaned;
}

function createCruxHub({ app, BrowserWindow, session, shell, log = () => {}, timeouts = TIMEOUTS }) {
	const ses = () => session.fromPartition(PARTITION);
	const hubRoot = () => path.join(app.getPath("documents"), "Crux", "Hub");
	let signInWindow = null;
	// The last confirmed account (name and plan only, never the session), for the offline grace.
	/** What a new window shows before its page paints: the app's own light or dark. */
	const windowColor = () => chromeColors(readLook(path.join(app.getPath("userData"), "crux-look.json"))).color;
	const accountFile = () => path.join(app.getPath("userData"), "crux-account.json");
	const remember = (account) => {
		try { fs.writeFileSync(accountFile(), JSON.stringify({ ...account, at: Date.now() })); } catch { /* the grace is a convenience */ }
	};
	const forget = () => { try { fs.rmSync(accountFile(), { force: true }); } catch { /* nothing to forget */ } };
	const remembered = () => {
		try {
			const saved = JSON.parse(fs.readFileSync(accountFile(), "utf8"));
			if (typeof saved?.at !== "number" || Date.now() - saved.at > OFFLINE_GRACE_MS || saved.at > Date.now()) return null;
			const pic = typeof saved.avatar === "string" && saved.avatar.startsWith("https://cdn.discordapp.com/") ? { avatar: saved.avatar } : {};
			return { signedIn: true, name: String(saved.name ?? ""), tier: String(saved.tier ?? ""), ...pic, ...trialEnd(saved.tier, saved.trialEnds), offline: true };
		} catch { return null; }
	};

	async function api(pathname, method = "GET", payload, limitMs = timeouts.api) {
		let response;
		const signal = AbortSignal.timeout(limitMs);
		const unreachable = () => new CruxError("offline", "Could not reach Crux. Check your internet connection and try again.");
		try {
			const headers = { accept: "application/json" };
			if (payload !== undefined) headers["content-type"] = "application/json";
			response = await ses().fetch(`${ORIGIN}${pathname}`, { method, headers, body: payload === undefined ? undefined : JSON.stringify(payload), redirect: "manual", signal });
		} catch {
			throw unreachable();
		}
		if (response.status === 401) throw new CruxError("signed-out", "Sign in to Crux first.");
		let body = null;
		try { body = await response.json(); } catch { if (signal.aborted) throw unreachable(); /* not JSON: handled by the status below */ }
		if (response.status === 403 && body?.error === "no-access") {
			throw new CruxError("no-access", "This Discord account has no Study Hub plan yet. Join the Hub and pick a plan, then sign in again.");
		}
		if (response.status === 429) {
			throw new CruxError(body?.error === "download-limit" ? "download-limit" : "limit",
				body?.error === "download-limit" ? "Today's downloads are used up on your plan." : (typeof body?.error === "string" ? body.error.slice(0, 300) : "Today's limit is used up."),
				{ resetsAt: body?.resetsAt ?? null });
		}
		if (!response.ok || body === null) {
			// Crux's own words for a refusal it explains (a 4xx with { error }), else a plain retry message.
			const said = response.status >= 400 && response.status < 500 && typeof body?.error === "string" ? body.error.slice(0, 300) : "";
			throw new CruxError("failed", said || `Crux answered ${response.status}. Try again in a moment.`, { status: response.status });
		}
		return body;
	}

	async function status() {
		try {
			const me = await api("/api/me");
			const account = { signedIn: true, name: String(me.name ?? ""), tier: String(me.tier ?? ""), ...trialEnd(me.tier, me.trialEnds) };
			// The Discord picture, for the rail; only from Discord's own image host.
			if (typeof me.avatar === "string" && me.avatar.startsWith("https://cdn.discordapp.com/")) account.avatar = me.avatar;
			remember({ name: account.name, tier: account.tier, ...trialEnd(account.tier, account.trialEnds), ...(account.avatar ? { avatar: account.avatar } : {}) });
			return account;
		} catch (err) {
			if (err instanceof CruxError && err.code === "signed-out") { forget(); return { signedIn: false }; }
			if (err instanceof CruxError && err.code === "no-access") { forget(); return { signedIn: false, problem: err.message }; }
			// No connection (or Crux is down): a recent sign-in still counts, for a week.
			if (err instanceof CruxError && (err.code === "offline" || err.code === "failed")) {
				const saved = remembered();
				if (saved) return saved;
				return { signedIn: false, problem: err.message };
			}
			throw err;
		}
	}

	/** Opens the sign-in window and resolves with the status once it closes. */
	function login(parent) {
		if (signInWindow && !signInWindow.isDestroyed()) {
			signInWindow.focus();
			return new Promise((resolve) => signInWindow.once("closed", () => resolve(status().catch(() => ({ signedIn: false })))));
		}
		const win = new BrowserWindow({
			// Wide enough that Discord shows its QR code beside the password form.
			width: 980,
			height: 760,
			parent: parent ?? undefined,
			title: "Sign in to Crux",
			autoHideMenuBar: true,
			backgroundColor: windowColor(),
			webPreferences: { partition: PARTITION, contextIsolation: true, sandbox: true, nodeIntegration: false },
		});
		signInWindow = win;
		const allowed = (target) => {
			try {
				const url = new URL(target);
				return url.protocol === "https:" && (SIGN_IN_HOSTS.has(url.host) || url.host.endsWith(".discord.com"));
			} catch { return false; }
		};
		// Sign-in stays on Crux and Discord. Anything else opens in the real browser.
		const guard = (event, target) => {
			if (allowed(target)) return;
			event.preventDefault();
			if (/^https:\/\//i.test(String(target))) void shell.openExternal(target).catch(() => {});
		};
		win.webContents.on("will-navigate", guard);
		win.webContents.on("will-redirect", guard);
		win.webContents.setWindowOpenHandler(({ url }) => {
			if (/^https:\/\//.test(url)) void shell.openExternal(url).catch(() => {});
			return { action: "deny" };
		});
		// Once Crux has set its session, the page lands back on a Crux (or Hub) page: close.
		const settle = async (target) => {
			try {
				const url = new URL(target);
				if (url.host === "discord.com" || url.host.endsWith(".discord.com") || url.pathname.startsWith("/auth/")) return;
				const now = await status().catch(() => null);
				if (now?.signedIn && !win.isDestroyed()) win.close();
			} catch { /* keep the window open */ }
		};
		win.webContents.on("did-navigate", (_event, target) => void settle(target));
		win.webContents.on("did-redirect-navigation", (_event, target) => void settle(target));
		void win.loadURL(`${ORIGIN}/auth/login`).catch((err) => log(`crux sign-in: ${err?.message ?? err}`));
		return new Promise((resolve) => {
			win.once("closed", () => {
				if (signInWindow === win) signInWindow = null;
				resolve(status().catch(() => ({ signedIn: false })));
			});
		});
	}

	async function logout() {
		if (signInWindow && !signInWindow.isDestroyed()) signInWindow.close();
		await ses().clearStorageData();
		forget();
		aiKey = null; // the hosted-models key belongs to the account that signed out
		return { signedIn: false };
	}

	/** The student's own units on Crux, then the whole catalogue for searching. */
	async function units() {
		const [state, catalog] = await Promise.all([
			api("/api/state").catch((err) => { if (err instanceof CruxError && err.code !== "failed") throw err; return null; }),
			api("/api/catalog").catch(() => null),
		]);
		const mine = Array.isArray(state?.data?.units)
			? state.data.units.filter((u) => u && typeof u.code === "string").map((u) => ({ code: u.code, title: String(u.title ?? "") }))
			: [];
		const all = Array.isArray(catalog?.all)
			? catalog.all.filter((u) => u && typeof u.code === "string").map((u) => ({ code: u.code, title: String(u.title ?? "") }))
			: [];
		return { mine, all };
	}

	// The hub id is part of the saved name: two hub files in one unit can share a name.
	const localPathFor = (unit, name, id) => {
		const safe = safeSegment(name, "file");
		const ext = path.extname(safe);
		return path.join(hubRoot(), safeSegment(unit, "unit"), `${safe.slice(0, safe.length - ext.length)} [${id}]${ext}`);
	};
	const inFlight = new Map();

	async function files(unit) {
		if (typeof unit !== "string" || !unit.trim() || unit.length > 40) throw new CruxError("bad-request", "Pick a unit first.");
		// lite=1: names and page counts only. A file's text is asked for once, when the file is saved (stageServerText).
		const library = await api(`/api/library?unit=${encodeURIComponent(unit.trim())}&lite=1`);
		const rows = Array.isArray(library?.files) ? library.files : [];
		return {
			note: typeof library?.note === "string" ? library.note : null,
			files: rows
				// Hub rows have a numeric id; anything else is a file kept only on someone's own device.
				.filter((f) => f && /^\d+$/.test(String(f.id)) && typeof f.name === "string")
				.map((f) => {
					const local = localPathFor(unit.trim(), f.name, f.id);
					return {
						id: String(f.id),
						name: f.name,
						paper: f.paper === true,
						pages: Number.isFinite(f.pages) ? f.pages : null,
						path: fs.existsSync(local) ? local : null,
					};
				}),
		};
	}

	async function download(unit, id, name) {
		if (typeof unit !== "string" || !unit.trim() || !/^\d+$/.test(String(id)) || typeof name !== "string" || !name) {
			throw new CruxError("bad-request", "That file can't be downloaded.");
		}
		const target = localPathFor(unit.trim(), name, id);
		if (fs.existsSync(target)) {
			// Saved before the text was staged (an older app, or Crux had not read it yet): ask once more, quietly.
			if (!fs.existsSync(target + SERVER_TEXT_SUFFIX)) {
				await stageServerText(unit.trim(), id, target);
			}
			return { path: target, left: null, cached: true };
		}
		// A second request for a file that is already downloading waits for the first,
		// so a double click can never spend two of the day's downloads.
		if (inFlight.has(target)) return inFlight.get(target);
		const job = slot(() => fetchToDisk(target, id, unit.trim())).finally(() => inFlight.delete(target));
		inFlight.set(target, job);
		return job;
	}

	// The unit's text, fetched once per unit per session; a failed fetch is tried again after a cool-down.
	const unitText = new Map();
	const failedAt = new Map();
	// At most DOWNLOAD_SLOTS downloads at once; the rest wait their turn.
	let running = 0;
	const waiting = [];
	function slot(run) {
		return new Promise((resolve, reject) => {
			const start = () => {
				running++;
				Promise.resolve().then(run).then(resolve, reject).finally(() => {
					running--;
					waiting.shift()?.();
				});
			};
			if (running < DOWNLOAD_SLOTS) start(); else waiting.push(start);
		});
	}

	/** The file's text as Crux read it, written next to the PDF. Best effort: a missing or empty reading stages nothing. */
	async function stageServerText(unit, id, target) {
		try {
			let rows = unitText.get(unit);
			if (!rows) {
				if (Date.now() - (failedAt.get(unit) ?? -Infinity) < TEXT_RETRY_MS) return false;
				try {
					const library = await api(`/api/library?unit=${encodeURIComponent(unit)}`);
					rows = new Map((Array.isArray(library?.files) ? library.files : []).filter((f) => f).map((f) => [String(f.id), f]));
					unitText.set(unit, rows);
				} catch { failedAt.set(unit, Date.now()); return false; }
			}
			const row = rows.get(String(id));
			if (!row || typeof row.text !== "string" || !row.text.trim()) return false;
			const pages = Number.isFinite(row.pages) ? row.pages : 0;
			fs.writeFileSync(target + SERVER_TEXT_SUFFIX, JSON.stringify({ source: "crux", pages, text: row.text }));
			return true;
		} catch { return false; }
	}

	/** One try at the file. The timer is a stall timer: it restarts on every chunk, so only a stream that sends nothing for DOWNLOAD_TIMEOUT_MS aborts. */
	async function pull(url) {
		const controller = new AbortController();
		let timer = setTimeout(() => controller.abort(), DOWNLOAD_TIMEOUT_MS);
		const touch = () => { clearTimeout(timer); timer = setTimeout(() => controller.abort(), DOWNLOAD_TIMEOUT_MS); };
		try {
			let response;
			try { response = await fetch(url, { redirect: "error", signal: controller.signal }); } catch { throw new CruxError("offline", controller.signal.aborted ? "The download took too long." : "The download failed. Check your internet connection and try again."); }
			if (!response.ok) throw new CruxError("failed", `The file could not be downloaded (${response.status}).`, { status: response.status });
			if (Number(response.headers.get("content-length")) > MAX_FILE_BYTES) throw new CruxError("failed", "That file is too large to download here.");
			// Read in pieces with a running total, so the size cap holds even without a Content-Length.
			const chunks = [];
			let total = 0;
			const reader = response.body?.getReader();
			if (!reader) throw new CruxError("failed", "The file could not be downloaded.");
			for (;;) {
				let step;
				try { step = await reader.read(); } catch { throw new CruxError("offline", controller.signal.aborted ? "The download took too long." : "The download failed. Check your internet connection and try again."); }
				if (step.done) break;
				touch();
				total += step.value.byteLength;
				if (total > MAX_FILE_BYTES) {
					void reader.cancel().catch(() => {});
					throw new CruxError("failed", "That file is too large to download here.");
				}
				chunks.push(step.value);
			}
			return Buffer.concat(chunks);
		} finally {
			clearTimeout(timer);
		}
	}

	async function fetchToDisk(target, id, unit) {
		const link = await api(`/api/files/${id}/download`);
		let url;
		try { url = new URL(link.url); } catch { throw new CruxError("failed", "Crux sent a link that can't be opened."); }
		if (url.protocol !== "https:" || !FILE_HOSTS.has(url.host)) throw new CruxError("failed", "Crux sent a link that can't be opened.");
		// Tried twice, with the same link (a new link would count as another download): a slow or dropped connection
		// and a server error are worth a retry; a refusal or a too-large file is not.
		let bytes;
		for (let attempt = 1; ; attempt++) {
			try { bytes = await pull(url); break; } catch (err) {
				const again = err instanceof CruxError && (err.code === "offline" || (err.extra?.status ?? 0) >= 500);
				if (!again || attempt >= 2) throw err;
			}
		}
		fs.mkdirSync(path.dirname(target), { recursive: true });
		const partial = `${target}.part`;
		fs.writeFileSync(partial, bytes);
		fs.renameSync(partial, target);
		await stageServerText(unit, id, target);
		return { path: target, left: typeof link.left === "number" ? link.left : null, cached: false };
	}

	/** Show a downloaded hub file in the file manager. Only paths inside the hub folder. */
	function reveal(target) {
		const root = hubRoot();
		const resolved = path.resolve(String(target ?? ""));
		const rel = path.relative(root, resolved);
		if (!rel || rel.startsWith("..") || path.isAbsolute(rel) || !fs.existsSync(resolved)) throw new CruxError("bad-request", "That file isn't in the Hub folder.");
		shell.showItemInFolder(resolved);
		return true;
	}

	// ---- Study setup, notes panel, study guides, open in book (2026-11-12) ----

	// Kept on this computer only: "I'm not an engineering student" skips the setup for good.
	const prefsFile = () => path.join(app.getPath("userData"), "crux-prefs.json");
	const prefs = () => { try { return JSON.parse(fs.readFileSync(prefsFile(), "utf8")) ?? {}; } catch { return {}; } };
	const setPref = (key, value) => {
		try { fs.writeFileSync(prefsFile(), JSON.stringify({ ...prefs(), [key]: value })); } catch { /* a convenience */ }
	};

	const noteOf = (n) => ({ id: String(n?.id ?? ""), text: String(n?.text ?? ""), unit: typeof n?.unit === "string" ? n.unit : null, from: typeof n?.from === "string" ? n.from : "", at: String(n?.at ?? "") });
	const list = (v) => (Array.isArray(v) ? v : []);

	/** What the notes panel and the setup need from the student's Crux document. */
	async function study() {
		const state = await api("/api/state");
		const data = state?.data ?? {};
		return {
			units: list(data.units).filter((u) => u && typeof u.code === "string").map((u) => ({ code: u.code, title: String(u.title ?? ""), catDate: typeof u.catDate === "string" ? u.catDate : null })),
			topics: list(data.topics).filter((t) => t && typeof t.id === "string" && typeof t.unit === "string").map((t) => ({ id: t.id, unit: t.unit, name: String(t.name ?? "") })),
			notes: list(data.stickies).filter((n) => n && typeof n.id === "string").map(noteOf),
			cohort: state?.settings?.cohort ?? null,
			setupSkipped: prefs().setupSkipped === true,
		};
	}

	async function catalog(course, year) {
		const q = new URLSearchParams();
		if (typeof course === "string" && /^[A-Z]{3}$/.test(course)) q.set("course", course);
		if (Number.isInteger(year) && year >= 1 && year <= 5) q.set("year", String(year));
		const c = await api(`/api/catalog?${q}`);
		const units = (v) => list(v).filter((u) => u && typeof u.code === "string").map((u) => ({ code: u.code, title: String(u.title ?? "") }));
		return {
			courses: list(c?.courses).filter((x) => x && typeof x.code === "string").map((x) => ({ code: x.code, name: String(x.name ?? x.code) })),
			course: String(c?.course ?? ""), year: Number(c?.year) || null,
			core: units(c?.core), shared: units(c?.shared),
		};
	}

	/** Course, year and semester, the units taken, and any CAT dates, saved to Crux in that order. */
	async function saveSetup(setup) {
		const cohort = setup?.cohort;
		if (!cohort || !/^[A-Z]{3}$/.test(String(cohort.course)) || ![1, 2, 3, 4, 5].includes(cohort.year) || ![1, 2].includes(cohort.sem)) {
			throw new CruxError("bad-request", "Pick a course, a year and a semester.");
		}
		const picked = list(setup.units).filter((u) => u && UNIT.test(String(u.code))).slice(0, 20)
			.map((u) => ({ code: String(u.code), title: text(u.title, 200) }));
		if (picked.length === 0) throw new CruxError("bad-request", "Pick at least one unit.");
		await api("/api/settings", "POST", { cohort: { course: cohort.course, year: cohort.year, sem: cohort.sem } });
		await api("/api/units", "PUT", picked);
		const dates = setup.dates && typeof setup.dates === "object" ? setup.dates : {};
		for (const u of picked) {
			const d = dates[u.code];
			if (d === "TBA" || (typeof d === "string" && DAY.test(d))) await api(`/api/units?code=${encodeURIComponent(u.code)}`, "PATCH", { catDate: d });
		}
		setPref("setupSkipped", false);
		return study();
	}

	function skipSetup() { setPref("setupSkipped", true); return true; }

	async function addNote(note) {
		const payload = { text: text(note?.text, 2000), unit: typeof note?.unit === "string" && UNIT.test(note.unit) ? note.unit : null };
		if (!payload.text) throw new CruxError("bad-request", "Write something first.");
		const from = text(note?.from, 120);
		if (from) payload.from = from;
		return noteOf(await api("/api/stickies", "POST", payload));
	}

	async function removeNote(id) {
		if (typeof id !== "string" || !ID.test(id)) throw new CruxError("bad-request", "That note can't be removed.");
		await api(`/api/stickies/${id}`, "DELETE");
		return true;
	}

	const refOf = (r) => ({
		fileId: String(r?.fileId ?? ""), name: String(r?.name ?? ""),
		pages: Array.isArray(r?.pages) ? r.pages.filter(Number.isFinite).slice(0, 2) : null,
		snippet: text(r?.snippet, 400),
	});
	const guideOf = (g) => (g && Array.isArray(g.outline) ? {
		overview: text(g.overview, 4000),
		outline: g.outline.slice(0, 20).map((o) => ({
			name: text(o?.name, 200), expect: text(o?.expect, 1000), skip: text(o?.skip, 500),
			formulas: list(o?.formulas).slice(0, 12).map((f) => text(f, 300)),
			read: list(o?.read).slice(0, 8).map((r) => ({ book: text(r?.book, 200), where: text(r?.where, 120), focus: text(r?.focus, 300), page: Number.isFinite(r?.page) ? r.page : null })),
		})),
		exam: text(g.exam, 1500),
		plan: list(g.plan).slice(0, 12).map((x) => text(x, 300)),
		checklist: list(g.checklist).slice(0, 15).map((x) => text(x, 300)),
	} : null);

	/** A topic's study path from Crux: its guide (if made), the pages to read, worked examples, the unit's books. */
	async function learn(unit, topicId) {
		if (!UNIT.test(String(unit)) || !ID.test(String(topicId))) throw new CruxError("bad-request", "Pick a unit and a topic.");
		const p = await api(`/api/learn?unit=${encodeURIComponent(unit)}&topicId=${encodeURIComponent(topicId)}`);
		const refs = (v) => list(v).slice(0, 6).map(refOf).filter((r) => /^\d+$/.test(r.fileId));
		return {
			guide: guideOf(p?.guide),
			read: refs(p?.read), examples: refs(p?.examples),
			books: list(p?.books).filter((b) => b && /^\d+$/.test(String(b.id))).map((b) => ({ id: String(b.id), name: String(b.name ?? "") })),
		};
	}

	/** Make (or remake) the topic's study guide. One AI action on the student's Crux plan. */
	async function makeGuide(unit, topicId, fresh) {
		if (!UNIT.test(String(unit)) || !ID.test(String(topicId))) throw new CruxError("bad-request", "Pick a unit and a topic.");
		const g = await api("/api/learn/guide", "POST", { unit, topicId, fresh: fresh === true }, timeouts.long);
		if (g?.needAi) throw new CruxError("failed", typeof g.message === "string" ? g.message : "Crux has no AI available for this right now.");
		const guide = guideOf(g);
		if (!guide) throw new CruxError("failed", "Crux did not send a study guide back. Try again.");
		return guide;
	}

	// "Open in book · p. 112": the hub file, downloaded once, in a reader window at that page.
	// PDFs and solution pages (HTML) open in a reader window inside Crux; anything else in the computer's own app.
	const readers = new Map();
	const READABLE = /\.(pdf|html?)$/i;
	async function openAt(unit, id, name, page) {
		if (!UNIT.test(String(unit))) throw new CruxError("bad-request", "That file can't be opened.");
		const file = await download(unit, id, name);
		await openFile(file.path, page);
		return { path: file.path, left: file.left };
	}

	/** The resolved path of a file that exists inside the Hub folder, or null. */
	function inHub(target) {
		const root = hubRoot();
		const resolved = path.resolve(String(target ?? ""));
		const rel = path.relative(root, resolved);
		if (!rel || rel.startsWith("..") || path.isAbsolute(rel) || !fs.existsSync(resolved)) return null;
		return resolved;
	}

	/** Where a new reader goes: the right part of the screen the lesson is on, so both stay in view. */
	function readerBounds() {
		try {
			// The lesson window: any open window that is not a reader (the focused one may be a reader, or none).
			const mine = new Set(readers.values());
			const main = (BrowserWindow.getAllWindows?.() ?? []).find((w) => !mine.has(w) && !w.isDestroyed()) ?? null;
			const area = main ? require("electron").screen.getDisplayMatching(main.getBounds()).workArea : null;
			if (area) {
				const width = Math.max(560, Math.round(area.width * 0.45));
				return { x: area.x + area.width - width, y: area.y, width, height: area.height };
			}
		} catch { /* tests and odd displays: the default size */ }
		return { width: 1000, height: 900 };
	}

	async function openFile(target, page) {
		const at = Number.isInteger(page) && page > 0 && page < 100000 ? page : null;
		// HTML opens in the reader only when Crux saved it with its policy; any other page goes to the browser as before.
		const html = /\.html?$/i.test(target);
		let pageOk = true;
		if (html) { try { pageOk = isSolutionPage(fs.readFileSync(target, "utf8").slice(0, 2000)); } catch { pageOk = false; } }
		if (!READABLE.test(target) || !pageOk) {
			// only documents and pictures go to the system's opener: never a program, script or shortcut
			if (!/\.(pdf|html?|md|txt|rtf|docx?|pptx?|xlsx?|od[tps]|csv|png|jpe?g|gif|webp)$/i.test(target)) throw new CruxError("failed", "This kind of file can't be opened from Crux.");
			const problem = await shell.openPath(target);
			if (problem) throw new CruxError("failed", `The file could not be opened: ${problem}`);
			return;
		}
		const pdf = /\.pdf$/i.test(target);
		const url = `${pathToFileURL(target).href}${at && pdf ? `#page=${at}` : ""}`;
		const existing = readers.get(target);
		if (existing && !existing.isDestroyed()) {
			void existing.loadURL(url).catch(() => {});
			existing.focus();
			return;
		}
		const win = new BrowserWindow({
			...readerBounds(), title: path.basename(target), autoHideMenuBar: true, backgroundColor: pdf ? windowColor() : "#ffffff",
			webPreferences: { contextIsolation: true, sandbox: true, nodeIntegration: false, plugins: true, partition: "crux-reader" },
		});
		readers.set(target, win);
		win.on("closed", () => readers.delete(target));
		// The reader shows this one file: links in it open in the browser, nothing else loads here.
		const home = url.split("#")[0];
		win.webContents.on("will-navigate", (event, next) => {
			if (String(next).split("#")[0] === home) return;
			event.preventDefault();
			if (/^https:\/\//i.test(String(next))) void shell.openExternal(next).catch(() => {});
		});
		win.webContents.setWindowOpenHandler(({ url: next }) => {
			if (/^https:\/\//i.test(next)) void shell.openExternal(next).catch(() => {});
			return { action: "deny" };
		});
		void win.loadURL(url).catch((err) => log(`crux reader: ${err?.message ?? err}`));
	}

	/** The PDFs, solution pages and Markdown packs saved for a unit on this computer: solutions first, then newest. */
	function local(unit) {
		if (!UNIT.test(String(unit))) throw new CruxError("bad-request", "Pick a unit first.");
		const dir = path.join(hubRoot(), safeSegment(unit, "unit"));
		const found = [];
		const walk = (folder, depth) => {
			let entries = [];
			try { entries = fs.readdirSync(folder, { withFileTypes: true }); } catch { return; }
			for (const e of entries) {
				const full = path.join(folder, e.name);
				if (e.isDirectory() && depth < 2) walk(full, depth + 1);
				else if (e.isFile() && /\.(pdf|html?|md)$/i.test(e.name)) {
					let at = 0;
					try { at = fs.statSync(full).mtimeMs; } catch { /* listed without a date */ }
					found.push({
						name: e.name.replace(/ \[\d+\](?=\.[^.]+$)/, ""),
						path: full,
						kind: /\.pdf$/i.test(e.name) ? "pdf" : /\.md$/i.test(e.name) ? "md" : "html",
						solution: /solutions?|marking scheme/i.test(path.relative(dir, full)),
						at,
					});
				}
			}
		};
		walk(dir, 0);
		return found.sort((a, b) => Number(b.solution) - Number(a.solution) || b.at - a.at).slice(0, 200)
			.map(({ name, path: p, kind, solution }) => ({ name, path: p, kind, solution }));
	}

	/** Tell the lesson windows to open a saved file as a tab in Crux's viewer (components/crux-reader.tsx). */
	function showInCrux(target) {
		const mine = new Set(readers.values());
		const wins = (BrowserWindow.getAllWindows?.() ?? []).filter((w) => !mine.has(w) && !w.isDestroyed());
		for (const w of wins) w.webContents.send("lh:crux:open", { path: target, name: path.basename(target) });
		return wins.length > 0;
	}

	/** A saved PDF or solution page's bytes, for Crux's own viewer. Only files inside the Hub folder. */
	function bytes(target) {
		const file = inHub(target);
		if (!file || !/\.(pdf|html?)$/i.test(file)) throw new CruxError("bad-request", "That file isn't in the Hub folder.");
		const size = fs.statSync(file).size;
		if (size > MAX_FILE_BYTES) throw new CruxError("failed", "That file is too large to show here.");
		const data = fs.readFileSync(file);
		// A page Crux did not save carries no policy: the viewer shows those in the browser instead.
		const html = /\.html?$/i.test(file);
		// a copy of exactly this file: a small read can sit in Node's shared buffer pool, which must not reach the window
		return { bytes: new Uint8Array(data), kind: html ? "html" : "pdf", safe: !html || isSolutionPage(data.toString("utf8", 0, 2000)) };
	}

	/** A unit's marking schemes from the hub (study/server/schemes.js), plus the pages saved on this computer. */
	async function schemes(unit) {
		if (!UNIT.test(String(unit))) throw new CruxError("bad-request", "Pick a unit first.");
		const r = await api(`/api/schemes?unit=${encodeURIComponent(unit)}`);
		const row = (f) => f && /^\d+$/.test(String(f.id)) && typeof f.name === "string";
		return {
			schemes: list(r?.schemes).filter(row).map((f) => ({ id: String(f.id), name: f.name, paper: typeof f.paper === "string" ? f.paper : null })),
			missing: list(r?.missing).filter(row).map((f) => ({ id: String(f.id), name: f.name })),
			saved: local(unit).filter((f) => f.solution && f.kind !== "md"),
			note: typeof r?.note === "string" ? r.note : null,
		};
	}

	/*
	 * Study rooms: the API is Crux web's; this side only checks what goes out. Plans are numbers, codes four letters,
	 * names one short line. The replies go to the window as they are (names and the clock, never Discord ids).
	 */
	const roomCode = (code) => {
		const c = String(code ?? "").toUpperCase().replace(/[\s-]/g, "");
		if (!ROOM_CODE.test(c)) throw new CruxError("bad-request", "A room code is four letters.");
		return c;
	};
	const roomPlan = (p) => {
		if (p == null) return undefined;
		if (typeof p !== "object") throw new CruxError("bad-request", "Those room settings are not valid.");
		const out = {};
		for (const k of ["focus", "short", "long", "longEvery", "rounds"]) if (k in p) out[k] = Math.round(Number(p[k])) || 0;
		if ("wait" in p) out.wait = p.wait === true;
		return out;
	};
	async function rooms() { return api("/api/rooms"); }
	async function roomHost(room) {
		const r = room && typeof room === "object" ? room : {};
		return api("/api/rooms", "POST", { name: text(r.name, 40), unit: UNIT.test(String(r.unit ?? "")) ? r.unit : null, plan: roomPlan(r.plan) });
	}
	async function roomJoin(code) { return api("/api/rooms/join", "POST", { code: roomCode(code) }); }
	async function roomState(code) { return api(`/api/rooms/state?code=${roomCode(code)}`); }
	async function roomAct(code, action, extra) {
		if (!ROOM_ACTIONS.has(String(action))) throw new CruxError("bad-request", "Unknown room action.");
		const x = extra && typeof extra === "object" ? extra : {};
		const body = { code: roomCode(code), action };
		if (Number.isInteger(x.version)) body.version = x.version;
		if (x.plan != null) body.plan = roomPlan(x.plan);
		if (x.name != null) body.name = text(x.name, 40);
		// the board (F8): text the host presents; Crux web cleans it again (server/rooms.js cleanBoard)
		if (typeof x.on === "boolean") body.on = x.on; // voice: add or remove the room's Discord voice channel
		if (x.board !== undefined) {
			const b = x.board && typeof x.board === "object" ? x.board : null;
			const str = (v, max) => String(v ?? "").slice(0, max);
			body.board = !b || b.on === false ? { on: false } : { title: str(b.title, 120), text: str(b.text, 4000), steps: (Array.isArray(b.steps) ? b.steps : []).slice(0, 30).map((s) => str(s, 600)), step: Number.isInteger(b.step) ? b.step : 0, code: str(b.code, 6000), output: str(b.output, 4000) };
		}
		if (x.work !== undefined) {
			const w = x.work && typeof x.work === "object" ? x.work : null;
			body.work = w ? { text: text(w.text, 140), fileId: /^\d{1,12}$/.test(String(w.fileId ?? "")) ? String(w.fileId) : null, fileName: text(w.fileName, 120) || null, page: Number.isInteger(w.page) ? w.page : null } : null;
		}
		if (x.person != null) { if (!/^[\w-]{1,20}$/.test(String(x.person))) throw new CruxError("bad-request", "That person is not in the room."); body.person = String(x.person); }
		return api("/api/rooms/act", "POST", body);
	}
	async function roomLeave() { return api("/api/rooms/leave", "POST", {}); }
	/** Crux web's API through the allow-list (G0). The body must be JSON-able and under 200 KB. */
	async function web(method, target, body) {
		const t = webTarget(method, target);
		if (!t) throw new CruxError("bad-request", "That isn't something Crux Harness can ask Crux for.");
		if (body !== undefined && JSON.stringify(body).length > 200 * 1024) throw new CruxError("bad-request", "That request is too big.");
		return api(t, method, method === "GET" ? undefined : body ?? {});
	}
	async function roomCheckin(code, how) {
		if (!["done", "partly", "stuck"].includes(String(how))) throw new CruxError("bad-request", "Pick done, partly or stuck.");
		return api("/api/rooms/checkin", "POST", { code: roomCode(code), how });
	}
	/** "I'm focusing until …" for the count of people studying; a public room's id, or none. */
	async function focus(until, room) {
		const end = until == null ? null : new Date(String(until));
		if (end && Number.isNaN(end.getTime())) throw new CruxError("bad-request", "until must be a date.");
		return api("/api/focus", "POST", { until: end ? end.toISOString() : null, unit: PUBLIC_ROOM_IDS.has(String(room)) ? room : null });
	}

	async function askScheme(unit, paperId) {
		if (!UNIT.test(String(unit)) || !/^\d{1,12}$/.test(String(paperId ?? ""))) throw new CruxError("bad-request", "Pick a paper first.");
		const r = await api("/api/schemes/ask", "POST", { unit, paperId: String(paperId) }, timeouts.long);
		return { asked: r?.asked === true };
	}

	async function openLocal(target, page) {
		const file = inHub(target);
		if (!file || !/\.(pdf|html?|md)$/i.test(file)) throw new CruxError("bad-request", "That file isn't in the Hub folder.");
		await openFile(file, page);
		return { path: file };
	}

	/** Save a solution page the tutor wrote (checked in solution-page.cjs) and open it beside the lesson. */
	async function saveSolution(unit, title, html) {
		if (!UNIT.test(String(unit))) throw new CruxError("bad-request", `"${unit}" is not a unit code.`);
		const problems = solutionProblems(html);
		if (problems.length) throw new CruxError("bad-request", `The page was not saved. Fix: ${problems.join(" ")}`);
		const dir = path.join(hubRoot(), safeSegment(unit, "unit"), "Solutions");
		fs.mkdirSync(dir, { recursive: true });
		const target = path.join(dir, solutionFileName(title));
		const partial = `${target}.${process.pid}.${Date.now()}.part`;
		fs.writeFileSync(partial, withPolicy(html), "utf8");
		fs.renameSync(partial, target);
		// Open it as a tab in Crux's own viewer; with no Crux window listening, in the reader window.
		if (!showInCrux(target)) await openFile(target, null).catch((err) => log(`crux reader: ${err?.message ?? err}`));
		return { path: target };
	}

	// ---- Share a file with the class, with the student's consent (2026-11-12) ----
	// Crux web's own pipeline: a signed upload to Crux storage, then the hub PC (the bot)
	// posts it to the unit's Discord thread, credited to the student. Duplicates earn nothing.
	const SHARE_TYPES = /\.(pdf|jpe?g|png|pptx?|docx?)$/i;
	const SHARE_MAX = 50 * 1024 * 1024;
	const sameName = (a, b) => String(a).toLowerCase().replace(/\.[a-z0-9]+$/, "").replace(/[^a-z0-9]+/g, " ").trim() === String(b).toLowerCase().replace(/\.[a-z0-9]+$/, "").replace(/[^a-z0-9]+/g, " ").trim();

	async function uploads(unit) {
		if (!UNIT.test(String(unit))) throw new CruxError("bad-request", "Pick a unit first.");
		const r = await api(`/api/uploads?unit=${encodeURIComponent(unit)}`);
		const c = r?.credits ?? {};
		return {
			files: list(r?.files).slice(0, 20).map((f) => ({ name: text(f?.name, 200), status: text(f?.status, 20), at: text(f?.created_at, 40) })),
			credits: { count: Number(c.count) || 0, goal: Number(c.goal) || 10, until: typeof c.until === "string" ? c.until : null, premium: c.premium === true, earned: c.earned === true },
		};
	}

	async function contributors() {
		const r = await api("/api/contributors");
		const pic = (v) => (typeof v === "string" && v.startsWith("https://cdn.discordapp.com/") ? v : null);
		return {
			top: list(r?.top).slice(0, 10).map((c) => ({ name: text(c?.name, 80), files: Number(c?.files) || 0, you: c?.you === true, medal: c?.medal === true, avatar: pic(c?.avatar) })),
			you: r?.you && Number.isFinite(r.you.rank) ? { rank: r.you.rank, files: Number(r.you.files) || 0 } : null,
			goal: Number(r?.goal) || 10,
		};
	}

	/** { unit, name, bytes, consent: true } → the file joins the hub PC's queue. */
	async function share(request) {
		if (request?.consent !== true) throw new CruxError("bad-request", "Tick the box to agree to share the file first.");
		const unit = String(request.unit ?? "");
		const name = text(request.name, 200);
		const bytes = request.bytes instanceof Uint8Array ? request.bytes : null;
		if (!UNIT.test(unit)) throw new CruxError("bad-request", "Pick one of your units first.");
		if (!SHARE_TYPES.test(name)) throw new CruxError("bad-request", "PDFs, photos (JPG, PNG), PowerPoint and Word files only.");
		if (!bytes || bytes.byteLength === 0) throw new CruxError("bad-request", "That file is empty.");
		if (bytes.byteLength > SHARE_MAX) throw new CruxError("bad-request", "Up to 50 MB a file.");
		// The hub already has one by this name: say so instead of spending the upload.
		const have = await files(unit).catch(() => null);
		const twin = have?.files.find((f) => sameName(f.name, name));
		if (twin) throw new CruxError("duplicate", `The hub already has "${twin.name}" for ${unit}. Duplicates don't earn credit.`);
		const start = await api("/api/uploads/start", "POST", { unit, name, size: bytes.byteLength, batch: String(Date.now()) });
		let url;
		try { url = new URL(start?.uploadUrl); } catch { throw new CruxError("failed", "Crux sent an upload link that can't be used."); }
		if (url.protocol !== "https:" || !url.host.endsWith(".supabase.co")) throw new CruxError("failed", "Crux sent an upload link that can't be used.");
		const form = new FormData();
		form.append("cacheControl", "3600");
		form.append("", new Blob([bytes]), name);
		let put;
		// no progress is reported for an upload, so its limit grows with the file (25 KB/s at the slowest)
		try { put = await fetch(url, { method: "PUT", body: form, redirect: "error", signal: AbortSignal.timeout(60_000 + Math.ceil(bytes.byteLength / 25)) }); } catch { throw new CruxError("offline", "The upload failed. Check your connection and try again."); }
		if (!put.ok) throw new CruxError("failed", `The upload failed (${put.status}).`);
		await api("/api/uploads/done", "POST", { id: start.id });
		return uploads(unit);
	}


	// ---- "A new version of Crux is out" (2026-11-12) ----
	// Crux web serves desktop/latest.json: { version, url, notes }. The app compares it with its own
	// version and the renderer shows a banner; the download opens in the browser. Downloads come
	// only from the Crux desktop releases on GitHub.
	const RELEASES = "https://github.com/kkkkenya/crux-desktop/releases/";
	const fetchLatest = () => fetch(`${ORIGIN}/desktop/latest.json`, { headers: { accept: "application/json" }, cache: "no-store", redirect: "error", signal: AbortSignal.timeout(timeouts.api) });
	async function updateCheck() {
		let latest;
		try {
			const response = await fetchLatest();
			if (!response.ok) return { available: false };
			latest = await response.json();
		} catch { return { available: false }; } // offline: say nothing
		const version = typeof latest?.version === "string" ? latest.version.trim() : "";
		const url = typeof latest?.url === "string" ? latest.url : "";
		if (!/^\d+\.\d+\.\d+$/.test(version) || !url.startsWith(RELEASES)) return { available: false };
		const current = currentVersion(app.getPath("userData"), app.getVersion());
		const patch = usablePatch(latest, app.getVersion(), current, failedVersions(app.getPath("userData")));
		// What's new, shown before installing: plain text only, at most 12 lines.
		const changes = (Array.isArray(latest.changes) ? latest.changes : []).slice(0, 40)
			.map((c) => ({ title: typeof c?.title === "string" ? c.title.slice(0, 120) : "", text: typeof c?.text === "string" ? c.text.slice(0, 300) : "" }))
			.filter((c) => c.title || c.text).slice(0, 12);
		return { available: newerVersion(version, current), version, current, url, notes: text(latest.notes, 300), ...(changes.length ? { changes } : {}), patch: Boolean(patch) };
	}
	// Background download (0.8.0): the patch named in latest.json, unpacked beside the running one but not active yet.
	// The window shows the green Restart bar once this resolves; Restart (applyUpdate) then takes a moment.
	async function stageUpdate() {
		const userData = app.getPath("userData");
		let latest;
		try {
			const response = await fetchLatest();
			latest = response.ok ? await response.json() : null;
		} catch { throw new CruxError("offline", "Crux could not check for the update."); }
		const ready = stagedPatch(userData, app.getVersion());
		if (latest?.patch?.version && ready?.version === latest.patch.version) return { version: ready.version };
		if (!latest?.patch) throw new CruxError("failed", "This update needs the installer.");
		try {
			return await applyPatch(latest.patch, { userData, shellVersion: app.getVersion(), activate: false });
		} catch (err) { throw new CruxError("failed", err?.message || "The update failed."); }
	}
	// "Restart" / "Update now": the staged patch if there is one (instant), else the server zip named in latest.json,
	// installed in place; then a restart (electron/crux-patch.cjs).
	async function applyUpdate() {
		const staged = activateStaged(app.getPath("userData"), app.getVersion());
		if (staged) {
			log?.(`update ${staged.version} switched on; restarting`);
			setTimeout(() => { app.relaunch(); app.quit(); }, 300);
			return true;
		}
		let latest;
		try {
			const response = await fetchLatest();
			latest = response.ok ? await response.json() : null;
		} catch { throw new CruxError("offline", "Crux could not check for the update. Check your connection and try again."); }
		if (!latest?.patch) throw new CruxError("failed", "This update needs the installer. Choose Download instead.");
		try {
			const done = await applyPatch(latest.patch, { userData: app.getPath("userData"), shellVersion: app.getVersion() });
			log?.(`update ${done.version} installed; restarting`);
		} catch (err) {
			throw new CruxError("failed", err?.message || "The update failed.");
		}
		setTimeout(() => { app.relaunch(); app.quit(); }, 300);
		return true;
	}
	// The relay key for hosted models (study/server/ai-relay.js): 12 hours, fetched again 10 minutes before it ends.
	let aiKey = null;
	async function aiToken() {
		if (aiKey && aiKey.exp - Date.now() > 10 * 60 * 1000) return { token: aiKey.token, exp: aiKey.exp };
		const r = await api("/api/ai/token");
		if (typeof r?.token !== "string" || !Number.isFinite(r?.exp)) throw new CruxError("failed", "Crux did not send a key for hosted models.");
		aiKey = { token: r.token, exp: r.exp };
		return { token: aiKey.token, exp: aiKey.exp };
	}

	async function openUpdate(url) {
		if (typeof url !== "string" || !url.startsWith(RELEASES)) throw new CruxError("bad-request", "That download link isn't a Crux release.");
		await shell.openExternal(url);
		return true;
	}

	return { status, login, logout, units, files, download, reveal, hubRoot, study, catalog, saveSetup, skipSetup, addNote, removeNote, learn, makeGuide, openAt, local, openLocal, bytes, schemes, askScheme, rooms, roomHost, roomJoin, roomState, roomAct, roomLeave, roomCheckin, focus, web, saveSolution, uploads, contributors, share, updateCheck, openUpdate, applyUpdate, stageUpdate, aiToken };
}

/** Renderer commands. The caller has already checked the sender is the trusted app window. */
async function cruxControl(command, hub, parentWindow) {
	try {
		if (!hub || !command || typeof command !== "object" || !OPS.has(command.op)) throw new CruxError("bad-request", "Unknown request.");
		switch (command.op) {
			case "status": return { ok: true, value: await hub.status() };
			case "login": return { ok: true, value: await hub.login(parentWindow) };
			case "logout": return { ok: true, value: await hub.logout() };
			case "units": return { ok: true, value: await hub.units() };
			case "files": return { ok: true, value: await hub.files(command.unit) };
			case "download": return { ok: true, value: await hub.download(command.unit, command.id, command.name) };
			case "reveal": return { ok: true, value: hub.reveal(command.path) };
			case "study": return { ok: true, value: await hub.study() };
			case "catalog": return { ok: true, value: await hub.catalog(command.course, command.year) };
			case "saveSetup": return { ok: true, value: await hub.saveSetup(command.setup) };
			case "skipSetup": return { ok: true, value: hub.skipSetup() };
			case "addNote": return { ok: true, value: await hub.addNote(command.note) };
			case "removeNote": return { ok: true, value: await hub.removeNote(command.id) };
			case "learn": return { ok: true, value: await hub.learn(command.unit, command.topicId) };
			case "makeGuide": return { ok: true, value: await hub.makeGuide(command.unit, command.topicId, command.fresh) };
			case "openAt": return { ok: true, value: await hub.openAt(command.unit, command.id, command.name, command.page) };
			case "local": return { ok: true, value: hub.local(command.unit) };
			case "openLocal": return { ok: true, value: await hub.openLocal(command.path, command.page) };
			case "bytes": return { ok: true, value: hub.bytes(command.path) };
			case "schemes": return { ok: true, value: await hub.schemes(command.unit) };
			case "askScheme": return { ok: true, value: await hub.askScheme(command.unit, command.paperId) };
			case "rooms": return { ok: true, value: await hub.rooms() };
			case "roomHost": return { ok: true, value: await hub.roomHost(command.room) };
			case "roomJoin": return { ok: true, value: await hub.roomJoin(command.code) };
			case "roomState": return { ok: true, value: await hub.roomState(command.code) };
			case "roomAct": return { ok: true, value: await hub.roomAct(command.code, command.action, command.extra) };
			case "roomLeave": return { ok: true, value: await hub.roomLeave() };
			case "web": return { ok: true, value: await hub.web(command.method, command.path, command.body) };
			case "roomCheckin": return { ok: true, value: await hub.roomCheckin(command.code, command.how) };
			case "focus": return { ok: true, value: await hub.focus(command.until, command.room) };
			case "uploads": return { ok: true, value: await hub.uploads(command.unit) };
			case "contributors": return { ok: true, value: await hub.contributors() };
			case "share": return { ok: true, value: await hub.share(command.request) };
			case "updateCheck": return { ok: true, value: await hub.updateCheck() };
			case "openUpdate": return { ok: true, value: await hub.openUpdate(command.url) };
			case "applyUpdate": return { ok: true, value: await hub.applyUpdate() };
			case "stageUpdate": return { ok: true, value: await hub.stageUpdate() };
		}
	} catch (err) {
		// Errors cross IPC as data so the renderer can show the reason and react to the code.
		if (err instanceof CruxError) return { ok: false, code: err.code, error: err.message, ...(err.extra ?? {}) };
		return { ok: false, code: "failed", error: "Something went wrong talking to Crux. Try again." };
	}
}

/*
 * The tutor's hub tools (src/agent/tools/hub.ts) run in the local server child.
 * They ask over the child's private IPC channel; the Crux session stays here.
 * The student's units, a unit's hub files, saving a checked solution page, and one file
 * downloaded to the Hub folder (its local path comes back, nothing else).
 */
function attachCruxChild(child, getHub) {
	let disposed = false;
	const send = (packet) => { if (!disposed && child.connected) { try { child.send(packet, () => {}); } catch { /* child exited */ } } };
	const listener = async (message) => {
		if (disposed || message?.channel !== "lh:crux" || typeof message.id !== "string") return;
		const { id, op } = message;
		const hub = getHub();
		let reply;
		if (!hub) reply = { ok: false, code: "signed-out", error: "Crux is still starting. Try again in a moment." };
		else if (op === "units") reply = await cruxControl({ op: "units" }, hub, null);
		else if (op === "files") reply = await cruxControl({ op: "files", unit: message.unit }, hub, null);
		else if (op === "download") reply = await cruxControl({ op: "download", unit: message.unit, id: message.fileId, name: message.name }, hub, null);
		// A solution page the tutor wrote: checked, saved to the unit's Solutions folder and opened beside the lesson.
		else if (op === "saveSolution") {
			try { reply = { ok: true, value: await hub.saveSolution(message.unit, message.title, message.html) }; }
			catch (err) { reply = { ok: false, code: err?.code ?? "failed", error: err?.code ? err.message : "The solution page could not be saved." }; }
		}
		// The relay key goes to the local server only, never to the window.
		else if (op === "aiToken") {
			try { reply = { ok: true, value: await hub.aiToken() }; }
			catch (err) { reply = { ok: false, code: err?.code ?? "failed", error: err?.code ? err.message : "Crux could not give a key for hosted models." }; }
		}
		else reply = { ok: false, code: "bad-request", error: "Unknown request." };
		send({ channel: "lh:crux", id, op, ...reply });
	};
	child.on("message", listener);
	return { dispose() { disposed = true; child.removeListener("message", listener); } };
}

module.exports = { createCruxHub, cruxControl, attachCruxChild, safeSegment, newerVersion, webTarget, CRUX_ORIGIN: ORIGIN };
