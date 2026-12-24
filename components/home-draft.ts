/** What was typed on the home screen, kept while the student looks at another page, so nothing is lost by leaving. */
export interface HomePick { id: string; name: string; statement: string }
export interface HomeDraft { topic: string; mode: "teach" | "practice"; picks: HomePick[]; documents: File[] }

let kept: Partial<HomeDraft> = {};
export function keepHomeDraft(part: Partial<HomeDraft>) { kept = { ...kept, ...part }; }
export function takeHomeDraft(): Partial<HomeDraft> { const draft = kept; kept = {}; return draft; }
