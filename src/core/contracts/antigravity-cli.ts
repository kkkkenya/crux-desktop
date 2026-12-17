export const ANTIGRAVITY_CLI_PROVIDER = "antigravity-cli";

/** Installation/version only. Never an authentication, quota, or billing verdict. */
export interface AntigravityCliStatus {
	state: "not-found" | "meets-minimum" | "update-required" | "version-unchecked";
	version: string | null;
	minimumVersion: string;
}

// 1.4.10 is the verified baseline for custom Markdown agents (.agents/agents/*.md),
// workspace Streamable HTTP MCP (.agents/mcp_config.json with eager tool loading),
// --input-format/--output-format stream-json, and --settings permission overrides.
export const ANTIGRAVITY_CLI_MINIMUM_VERSION = "1.4.10";
