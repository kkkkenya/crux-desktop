/**
 * Map a session's unit (code + title, e.g. "EMM 302 Strength of Materials") to the
 * built fbd figure kinds that unit uses most (at most 3, ordered most useful first).
 * Planned kinds stay in the table and activate automatically once added to REGISTRY.
 */
import { REGISTRY } from "./registry.ts";
import type { Kind } from "./types.ts";

interface UnitKindRule {
	kinds: readonly string[];
	re: RegExp;
}

const MAX_KINDS = 3;
const BUILT = new Set<string>(REGISTRY.map((d) => d.kind));
const CODE_PREFIX = /^(?:[A-Za-z]{2,5}\s*-?\s*\d{2,4}[A-Za-z]?(?:(?:\s*\/\s*)|(?=[\s:—–-]|$)))+[\s:—–-]*/;

const UNIT_KIND_RULES: readonly UnitKindRule[] = [
	// Solids and structures
	{ kinds: ["beam"], re: /strength of materials|solid (and structural )?mechanics|mechanics of (solids|materials)|structur|stress analysis/i },
	{ kinds: ["shaft"], re: /strength of materials|solid (and structural )?mechanics|mechanics of (solids|materials)|machine design|design of machine/i },
	{ kinds: ["joint", "truss"], re: /structur|statics|engineering mechanics|applied mechanics/i },
	{ kinds: ["frame", "truss"], re: /theory of structures|structural analysis/i },
	{ kinds: ["influence"], re: /theory of structures|structural analysis/i },
	{ kinds: ["mohr"], re: /strength of materials|solid (and structural )?mechanics|mechanics of (solids|materials)|stress analysis|elasticity|aerospace structures|aircraft structures?|soil mechanics|geotechnical/i },
	{ kinds: ["thinwall"], re: /aerospace structures|aircraft structures?|thin.walled|structural analysis/i },
	{ kinds: ["rcsection", "section"], re: /structural design/i },
	// Machines, statics and dynamics
	{ kinds: ["mechanism"], re: /mechanics of machines|theory of machines|mechanisms|kinematics|farm power|machinery/i },
	{ kinds: ["gears", "cam"], re: /mechanics of machines|theory of machines|mechanisms|machine design|design of machine|farm power|machinery/i },
	{ kinds: ["incline"], re: /engineering mechanics|applied mechanics|statics|(?<!fluid |gas |flight )\bdynamics\b|kinetics|kinematics|^mechanics i+\b|biomechanics/i },
	{ kinds: ["pulley"], re: /engineering mechanics|applied mechanics|(?<!fluid |gas |flight )\bdynamics\b|kinetics|^mechanics i+\b/i },
	{ kinds: ["vibration"], re: /vibration|mechanics of machines|(?<!fluid |gas )\bdynamics\b/i },
	{ kinds: ["balance"], re: /mechanics of machines|theory of machines/i },
	{ kinds: ["vector"], re: /\bvectors?\b|vector analysis|statics/i },
	// Electrical, electronics, signals and control
	{ kinds: ["ladder"], re: /programmable logic controllers|\bplc\b/i },
	{ kinds: ["logic"], re: /digital electronics|microprocessor|programmable logic|computer(?! aided)/i },
	{ kinds: ["circuit"], re: /electric|electronic|circuit|power transmission|microprocessor|avionics|biosensor/i },
	{ kinds: ["netlist"], re: /circuit theory|electronics|electrical machines/i },
	{ kinds: ["phasor", "power"], re: /electric(al)? (machines|power|technology|engineering)|power systems|power transmission|electrotechn|electromagnetic/i },
	{ kinds: ["threephase"], re: /electrical machines|power systems|utilization of electrical energy|power transmission/i },
	{ kinds: ["powersys"], re: /power systems|power transmission and distribution/i },
	{ kinds: ["waveform"], re: /communication (systems?|engineering)|(mobile|wireless|satellite|radio|digital|data) communication|radio|telecom|signal|satellite|radar|electronic|teletraffic/i },
	{ kinds: ["bode"], re: /(?<!quality )\bcontrol\b|instrumentation|signals?|vibration/i },
	{ kinds: ["control"], re: /(?<!quality )\bcontrol\b|signals and systems|guidance|navigation|vibration|flight dynamics|mechatronic|automation|robotic/i },
	{ kinds: ["field"], re: /electromagnetic fields/i },
	// Thermo, fluids, aerospace, civil and other domain kinds
	{ kinds: ["cycle"], re: /thermo|heat engines|power plant|refrigeration|ic engines|internal combustion|propulsion|gas turbine|energy conversion/i },
	{ kinds: ["channel"], re: /hydraulics|irrigation|water resources|hydrology|fluid mechanics/i },
	{ kinds: ["triangle"], re: /fluid mechanics|turbomachin|propulsion|hydraulic machines|fluid machines|gas turbine/i },
	{ kinds: ["flight"], re: /aerodynamic|aeromechanics|flight mechanics|aircraft performance|aircraft design|flight dynamics/i },
	{ kinds: ["survey"], re: /surveying|highway engineering|photogrammetry|land use/i },
	{ kinds: ["soil"], re: /soil mechanics|foundation engineering|geotechnical|highway materials/i },
	{ kinds: ["orbit"], re: /\borbit|\bspace(?! maintenance)/i },
	{ kinds: ["psychro"], re: /crop processing|drying|air conditioning|refrigeration|agricultural process/i },
	// General-purpose curves (secondary to domain-specific kinds)
	{ kinds: ["graph"], re: /machines|vibration|dynamics|kinetics|aerodynamic|aeromechanics|flight|aircraft performance|propulsion|thermo|heat|fluid|hydraulic|hydrology|irrigation|water resources|traffic|soil mechanics|material|(?<!quality )\bcontrol\b|quality control|measurement|metrology|statistic|numerical|mathematics|maths|calculus|transforms|complex analysis|physics|orbit|renewable|energy|reliability|operations research|modeling|simulation|biomechanics|circuit theory|(analogue|physical|power) electronics|signals and systems|farm power|machinery/i },
];

/** Built fbd figure kinds suited to a unit's title, most useful first, at most 3, no duplicates. */
export function kindsForUnit(unit: string | undefined): Kind[] {
	if (!unit) return [];
	const title = unit.trim().replace(CODE_PREFIX, "").trim();
	if (!title) return [];
	const out: Kind[] = [];
	const seen = new Set<string>();
	for (const rule of UNIT_KIND_RULES) {
		if (!rule.re.test(title)) continue;
		for (const k of rule.kinds) {
			if (!BUILT.has(k) || seen.has(k)) continue;
			seen.add(k);
			out.push(k as Kind);
			if (out.length >= MAX_KINDS) return out;
		}
	}
	return out;
}
