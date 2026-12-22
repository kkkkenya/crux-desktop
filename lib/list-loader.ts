/** Loads a list the server owns, one request at a time. A request has a time limit, a failed one is tried again, and a
 *  refresh asked for while one is running runs once more after it. Only a real list is reported, so a failure can never
 *  look like an empty list. */
export function createListLoader<T>({ load, onList, timeoutMs = 10_000, retryMs = 2_000 }: {
	load: (signal: AbortSignal) => Promise<T>;
	onList: (list: T) => void;
	timeoutMs?: number;
	retryMs?: number;
}) {
	let running = false;
	let again = false;
	let stopped = false;
	let retry: ReturnType<typeof setTimeout> | undefined;
	// Doubles after each timeout (up to 8x), so a server that is only slow is reached in the end.
	let limitMs = timeoutMs;

	async function refresh(): Promise<void> {
		if (stopped) return;
		if (running) { again = true; return; }
		running = true;
		clearTimeout(retry);
		const limit = new AbortController();
		let timer: ReturnType<typeof setTimeout> | undefined;
		try {
			const timedOut = new Promise<never>((_, reject) => {
				timer = setTimeout(() => { limit.abort(); reject(new Error("timed out")); }, limitMs);
			});
			const list = await Promise.race([load(limit.signal), timedOut]);
			limitMs = timeoutMs;
			if (!stopped) onList(list);
		} catch {
			if (limit.signal.aborted) limitMs = Math.min(limitMs * 2, timeoutMs * 8);
			if (!stopped) retry = setTimeout(() => void refresh(), retryMs);
		} finally {
			clearTimeout(timer);
			running = false;
		}
		if (again) { again = false; void refresh(); }
	}

	return {
		refresh,
		start() { stopped = false; },
		stop() { stopped = true; again = false; clearTimeout(retry); },
	};
}
