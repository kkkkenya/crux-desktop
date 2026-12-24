/**
 * What a free-trial student is told about its end. Pure. Crux Web runs this same file (study/tools/sync-tutor.js).
 * `trialEnds` comes from Crux's /api/me: an ISO time, or null when the join date is unknown.
 */
export interface TrialView { days: number; when: string; soon: boolean }

const DAY = 864e5;
/** Days left when Home starts saying so. */
const SOON = 3;
const nairobi = (ms: number, opts?: Intl.DateTimeFormatOptions) => new Date(ms).toLocaleDateString(opts ? "en-GB" : "en-CA", { timeZone: "Africa/Nairobi", ...opts });

/** `days`: whole Nairobi days left, 0 = today. Null when there is nothing to say. */
export function trialView(user: { tier?: string; trialEnds?: string | null } | null | undefined, now = Date.now()): TrialView | null {
	const end = user?.tier === "trial" ? Date.parse(user.trialEnds || "") : NaN;
	if (!Number.isFinite(end)) return null;
	const days = Math.max(0, Math.round((Date.parse(nairobi(end)) - Date.parse(nairobi(now))) / DAY));
	return { days, when: nairobi(end, { weekday: "long", day: "numeric", month: "long" }).replace(",", ""), soon: days <= SOON };
}

export const trialLine = ({ days, when }: TrialView) =>
	days === 0 ? "Your free trial ends today." : days === 1 ? "Your free trial ends tomorrow." : `Your free trial ends in ${days} days, on ${when}.`;
export const TRIAL_KEEPS = "Your work stays saved. To keep using Crux after that, pick a plan on Discord.";
export const PLANS_URL = "https://discord.com/channels/1114845424004632597/1554749649280049246";
/** The day a note was put away, so it comes back tomorrow. */
export const trialDay = (now = Date.now()) => nairobi(now);
