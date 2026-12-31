/*
 * Preload (2026-09-17, narrow-window wave): the ONLY bridge between the
 * sandboxed renderer and the main process. contextIsolation + sandbox are
 * on (electron/main.cjs), so this file is the renderer's entire access to
 * Electron — keep it a minimal, explicit API surface.
 *
 *   window.lh.platform — read-only OS identity for native window-control
 *   gutters (darwin: left traffic lights; win32/linux: right overlay).
 *
 *   window.lh.expandWindow() — widen the window to the sidebar auto-close
 *   threshold (928px) when the sidebar is opened below it. The main
 *   process clamps: no-op if the window is already wide enough.
 *
 *   window.lh.onZoom(cb) / window.lh.getZoom() — the zoom truth (owner
 *   round 7, 2026-10-05): every ⌘±/⌘0 change arrives as "lh:zoom" with
 *   the new factor; getZoom covers the first-paint race. The renderer
 *   publishes it as --lh-zoom so physical-constant lengths (the traffic-
 *   light gutter) can divide by it.
 *
 *   window.lh.onUpdateStatus(cb) / window.lh.installUpdate() — the
 *   auto-update channel (Wave C, 2026-10-10): "lh:update-status" pushes
 *   {status, version, revision} on updater events; installUpdate asks main
 *   to kill the server and quit-and-install. getUpdateState retrieves the
 *   snapshot for a late subscriber; checkForUpdates requests a manual
 *   check (including download/install-on-quit, even with automatic checks OFF).
 *
 *   window.lh.onOpenSettings(cb) — menu navigation, buffered until React
 *   subscribes after a window is reopened. Browser builds have no bridge.
 *
 * Channel names are mirrored in electron/main.cjs — keep them in sync.
 */
const { contextBridge, ipcRenderer, webUtils } = require("electron");

let openSettingsListener = null;
let pendingOpenSettings = null;
ipcRenderer.on("lh:open-settings", (_event, section) => {
	if (openSettingsListener) openSettingsListener(section);
	else pendingOpenSettings = section;
});

contextBridge.exposeInMainWorld("lh", {
	platform: process.platform,
	// Resolve only a renderer-supplied, OS-backed File. No filesystem API,
	// uploads, copies, or DOM File IPC to main; sandbox/isolation stay on.
	getPathForFile: (file) => webUtils.getPathForFile(file),
	chooseAttachmentFolder: () => ipcRenderer.invoke("lh:attachment:pick", "folder"),
	...(process.argv?.includes("--lh-web-subscriptions") ? {
		subscriptionTransport: "web",
		openSubscriptionBrowser: (action) => ipcRenderer.invoke("lh:subscriptions:web-browser", action),
	} : {}),
	chatgpt: {
		status: () => ipcRenderer.invoke("lh:chatgpt:control", { op: "status" }),
		login: (id) => ipcRenderer.invoke("lh:chatgpt:control", { op: "login", id }),
		cancel: () => ipcRenderer.invoke("lh:chatgpt:control", { op: "cancel" }),
		select: (id) => ipcRenderer.invoke("lh:chatgpt:control", { op: "select", id }),
		disconnect: (id) => ipcRenderer.invoke("lh:chatgpt:control", { op: "disconnect", id }),
		logout: (id) => ipcRenderer.invoke("lh:chatgpt:control", { op: "logout", id }),
		consent: (enabled) => ipcRenderer.invoke("lh:chatgpt:control", { op: "consent", enabled }),
		onChange: (cb) => {
			const listener = () => cb();
			ipcRenderer.on("lh:chatgpt:changed", listener);
			return () => ipcRenderer.removeListener("lh:chatgpt:changed", listener);
		},
	},
	subscriptions: {
		status: () => ipcRenderer.invoke("lh:subscriptions:control", { op: "status" }),
		login: (providerId, enabled) => ipcRenderer.invoke("lh:subscriptions:control", { op: "login", providerId, enabled }),
		cancel: (providerId) => ipcRenderer.invoke("lh:subscriptions:control", { op: "cancel", providerId }),
		respond: (providerId, attemptId, promptId, value) => ipcRenderer.invoke("lh:subscriptions:control", { op: "respond", providerId, attemptId, promptId, value }),
		open: (providerId, attemptId, actionId) => ipcRenderer.invoke("lh:subscriptions:control", { op: "open", providerId, attemptId, actionId }),
		retry: (providerId) => ipcRenderer.invoke("lh:subscriptions:control", { op: "retry", providerId }),
		disconnect: (providerId) => ipcRenderer.invoke("lh:subscriptions:control", { op: "disconnect", providerId }),
		consent: (providerId, enabled) => ipcRenderer.invoke("lh:subscriptions:control", { op: "consent", providerId, enabled }),
		onChange: (cb) => {
			const listener = () => cb();
			ipcRenderer.on("lh:subscriptions:changed", listener);
			return () => ipcRenderer.removeListener("lh:subscriptions:changed", listener);
		},
	},
	// Crux account and hub files (electron/crux-hub.cjs). The Crux session stays in the
	// main process; the renderer gets names, file lists and local paths only.
	crux: {
		status: () => ipcRenderer.invoke("lh:crux:control", { op: "status" }),
		login: () => ipcRenderer.invoke("lh:crux:control", { op: "login" }),
		logout: () => ipcRenderer.invoke("lh:crux:control", { op: "logout" }),
		units: () => ipcRenderer.invoke("lh:crux:control", { op: "units" }),
		files: (unit) => ipcRenderer.invoke("lh:crux:control", { op: "files", unit }),
		download: (unit, id, name) => ipcRenderer.invoke("lh:crux:control", { op: "download", unit, id, name }),
		reveal: (path) => ipcRenderer.invoke("lh:crux:control", { op: "reveal", path }),
		study: () => ipcRenderer.invoke("lh:crux:control", { op: "study" }),
		catalog: (course, year) => ipcRenderer.invoke("lh:crux:control", { op: "catalog", course, year }),
		saveSetup: (setup) => ipcRenderer.invoke("lh:crux:control", { op: "saveSetup", setup }),
		skipSetup: () => ipcRenderer.invoke("lh:crux:control", { op: "skipSetup" }),
		addNote: (note) => ipcRenderer.invoke("lh:crux:control", { op: "addNote", note }),
		removeNote: (id) => ipcRenderer.invoke("lh:crux:control", { op: "removeNote", id }),
		learn: (unit, topicId) => ipcRenderer.invoke("lh:crux:control", { op: "learn", unit, topicId }),
		makeGuide: (unit, topicId, fresh) => ipcRenderer.invoke("lh:crux:control", { op: "makeGuide", unit, topicId, fresh }),
		openAt: (unit, id, name, page) => ipcRenderer.invoke("lh:crux:control", { op: "openAt", unit, id, name, page }),
		local: (unit) => ipcRenderer.invoke("lh:crux:control", { op: "local", unit }),
		openLocal: (path, page) => ipcRenderer.invoke("lh:crux:control", { op: "openLocal", path, page }),
		bytes: (path) => ipcRenderer.invoke("lh:crux:control", { op: "bytes", path }),
		schemes: (unit) => ipcRenderer.invoke("lh:crux:control", { op: "schemes", unit }),
		askScheme: (unit, paperId) => ipcRenderer.invoke("lh:crux:control", { op: "askScheme", unit, paperId }),
		// Study rooms (components/crux-rooms.tsx)
		rooms: () => ipcRenderer.invoke("lh:crux:control", { op: "rooms" }),
		roomHost: (room) => ipcRenderer.invoke("lh:crux:control", { op: "roomHost", room }),
		roomJoin: (code) => ipcRenderer.invoke("lh:crux:control", { op: "roomJoin", code }),
		roomState: (code) => ipcRenderer.invoke("lh:crux:control", { op: "roomState", code }),
		roomAct: (code, action, extra) => ipcRenderer.invoke("lh:crux:control", { op: "roomAct", code, action, extra }),
		roomLeave: () => ipcRenderer.invoke("lh:crux:control", { op: "roomLeave" }),
		roomCheckin: (code, how) => ipcRenderer.invoke("lh:crux:control", { op: "roomCheckin", code, how }),
		// Crux web's API through an allow-list (fixplan-g G0)
		web: (method, path, body) => ipcRenderer.invoke("lh:crux:control", { op: "web", method, path, body }),
		focus: (until, room) => ipcRenderer.invoke("lh:crux:control", { op: "focus", until, room }),
		// A file the tutor saved (solution_page), to open as a tab in Crux's viewer.
		onOpen: (cb) => {
			const listener = (_event, file) => cb(file);
			ipcRenderer.on("lh:crux:open", listener);
			return () => ipcRenderer.removeListener("lh:crux:open", listener);
		},
		uploads: (unit) => ipcRenderer.invoke("lh:crux:control", { op: "uploads", unit }),
		contributors: () => ipcRenderer.invoke("lh:crux:control", { op: "contributors" }),
		share: (request) => ipcRenderer.invoke("lh:crux:control", { op: "share", request }),
		updateCheck: () => ipcRenderer.invoke("lh:crux:control", { op: "updateCheck" }),
		openUpdate: (url) => ipcRenderer.invoke("lh:crux:control", { op: "openUpdate", url }),
		applyUpdate: () => ipcRenderer.invoke("lh:crux:control", { op: "applyUpdate" }),
		stageUpdate: () => ipcRenderer.invoke("lh:crux:control", { op: "stageUpdate" }),
	},
	// The Hub files desk (electron/hub-desk.cjs): staff put files into the drive dumper's Drop folder. Laptop only.
	desk: {
		status: () => ipcRenderer.invoke("lh:desk:control", { op: "status" }),
		pickFiles: () => ipcRenderer.invoke("lh:desk:control", { op: "pickFiles" }),
		pickFolder: () => ipcRenderer.invoke("lh:desk:control", { op: "pickFolder" }),
		hash: (path) => ipcRenderer.invoke("lh:desk:control", { op: "hash", path }),
		drop: (files) => ipcRenderer.invoke("lh:desk:control", { op: "drop", files }),
		retry: (name) => ipcRenderer.invoke("lh:desk:control", { op: "retry", name }),
	},
	// Study from your phone (electron/crux-remote.cjs): turned on and off here, on the laptop only.
	remote: {
		status: () => ipcRenderer.invoke("lh:remote:control", { op: "status" }),
		enable: () => ipcRenderer.invoke("lh:remote:control", { op: "enable" }),
		disable: () => ipcRenderer.invoke("lh:remote:control", { op: "disable" }),
		newCode: () => ipcRenderer.invoke("lh:remote:control", { op: "newCode" }),
		removePhone: (id) => ipcRenderer.invoke("lh:remote:control", { op: "removePhone", id }),
		setAwake: (on) => ipcRenderer.invoke("lh:remote:control", { op: "setAwake", on }),
		onProgress: (cb) => {
			const listener = (_event, p) => cb(p);
			ipcRenderer.on("lh:remote:progress", listener);
			return () => ipcRenderer.removeListener("lh:remote:progress", listener);
		},
	},
	setLook: (dark) => ipcRenderer.send("lh:look", dark === true),
	setLite: (on) => ipcRenderer.send("lh:lite", on === true),
	expandWindow: () => ipcRenderer.send("lh:expand-window"),
	onZoom: (cb) => {
		const listener = (_event, factor) => cb(factor);
		ipcRenderer.on("lh:zoom", listener);
		return () => ipcRenderer.removeListener("lh:zoom", listener);
	},
	getZoom: () => ipcRenderer.invoke("lh:zoom:get"),
	onUpdateStatus: (cb) => {
		const listener = (_event, status) => cb(status);
		ipcRenderer.on("lh:update-status", listener);
		return () => ipcRenderer.removeListener("lh:update-status", listener);
	},
	installUpdate: () => ipcRenderer.send("lh:update-install"),
	getUpdateState: () => ipcRenderer.invoke("lh:update:get"),
	checkForUpdates: () => ipcRenderer.invoke("lh:update:check"),
	onOpenSettings: (cb) => {
		openSettingsListener = cb;
		if (pendingOpenSettings !== null) {
			const section = pendingOpenSettings;
			pendingOpenSettings = null;
			cb(section);
		}
		return () => {
			if (openSettingsListener === cb) openSettingsListener = null;
		};
	},
});
