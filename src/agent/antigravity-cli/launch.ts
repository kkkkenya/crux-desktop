import { spawn, type ChildProcessWithoutNullStreams } from "node:child_process";
import { statSync } from "node:fs";
import { getAgyBinary } from "./binary.ts";
import { inspectAgyInstallation, readAgyVersion, type ReadAgyVersion } from "./installation.ts";

export class AgyLaunchError extends Error {}

export type RunAgyOptions = { cwd: string; env: NodeJS.ProcessEnv; signal?: AbortSignal };
export type AgyChild = ChildProcessWithoutNullStreams | null;
export type RunAgy = (args: string[], options: RunAgyOptions) => AgyChild | Promise<AgyChild>;

/** Which file is installed right now: a new version has another size or date. Null when it cannot be read. */
function installedFile(binary: string): string | null {
	try {
		const { size, mtimeMs } = statSync(binary);
		return `${binary}|${size}|${mtimeMs}`;
	} catch {
		return null;
	}
}

/** Injectable seams keep all verification offline; production uses the installed CLI. */
export function createAgyLauncher({
	findBinary = getAgyBinary,
	readVersion = readAgyVersion,
	spawnProcess = spawn,
}: {
	findBinary?: () => string | null;
	readVersion?: ReadAgyVersion;
	spawnProcess?: typeof spawn;
} = {}): RunAgy {
	// `agy --version` takes 2 to 3 s on a student laptop, and longer when it is busy. A pass is kept
	// until the installed file changes; a failure never is.
	let passed: string | null = null;
	return async (args, options) => {
		if (options.signal?.aborted) throw new AgyLaunchError("Request was aborted");
		const binary = findBinary();
		if (!binary) return null;
		const installed = installedFile(binary);
		if (installed === null || installed !== passed) {
			const status = await inspectAgyInstallation(() => binary, readVersion);
			if (status.state === "update-required") {
				throw new AgyLaunchError(`Antigravity CLI ${status.version} requires an update. Crux requires at least ${status.minimumVersion}; update Antigravity CLI outside Crux.`);
			}
			if (status.state !== "meets-minimum") {
				throw new AgyLaunchError("Antigravity CLI's version could not be checked. Check your installation outside Crux and try again.");
			}
			passed = installed;
		}
		if (options.signal?.aborted) throw new AgyLaunchError("Request was aborted");
		return spawnProcess(binary, args, { cwd: options.cwd, env: options.env, stdio: "pipe", windowsHide: true });
	};
}
