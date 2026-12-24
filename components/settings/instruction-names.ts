/** Plain names for the tutor's instruction files. The file name itself is shown as small print under the name. */
const NAMES: Record<string, string> = {
	"teacher/05-method.md": "How it builds understanding",
	"teacher/10-planning.md": "Planning the lesson",
	"teacher/20-teaching.md": "Teaching each idea",
	"teacher/28-predictions.md": "Asking you to predict first",
	"teacher/30-question-principles.md": "Writing good questions",
	"teacher/40-jobs.md": "Research and background work",
	"teacher/50-demos.md": "Interactive demos",
	"teacher/55-images.md": "Your pictures and PDF figures",
	"prober/10-probe-doctrine.md": "Finding your level",
	"practice/00-base.md": "How practice runs",
	"practice/10-doctrine.md": "What practice is for",
	"shared/10-voice.md": "Tone and wording",
	"shared/15-accuracy.md": "Getting facts right",
	"shared/16-mental-model.md": "Reading your thinking",
	"shared/20-question-tools.md": "Quizzes and questions",
	"shared/25-confidence.md": "How sure you are",
	"shared/30-learner-files.md": "Using your files",
	"shared/34-figures.md": "Engineering figures",
	"shared/35-study-hub.md": "Study Hub material",
	"shared/36-marking-scheme.md": "Marking schemes",
	"shared/38-programming.md": "Programming topics",
	"shared/40-formatting.md": "Layout and equations",
};

export function instructionName(path: string): string {
	const words = path.split("/").at(-1)!.replace(/\.md$/, "").replace(/^\d+-/, "").replace(/-/g, " ");
	return NAMES[path] ?? words.charAt(0).toUpperCase() + words.slice(1);
}
