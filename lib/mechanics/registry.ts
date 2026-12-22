/**
 * Registry of all figure kinds. Adding a new kind is one file plus one line in REGISTRY.
 */
import { beamDef } from "./beam.ts";
import { bodeDef } from "./bode.ts";
import { circuitDef } from "./circuit.ts";
import { controlDef } from "./control.ts";
import { cycleDef } from "./cycle.ts";
import { frameDef } from "./frame.ts";
import { graphDef } from "./graph.ts";
import { inclineDef } from "./incline.ts";
import { influenceDef } from "./influence.ts";
import { jointDef } from "./joint.ts";
import { logicDef } from "./logic.ts";
import { mechanismDef } from "./mechanism.ts";
import { mohrDef } from "./mohr.ts";
import { netlistDef } from "./netlist.ts";
import { phasorDef } from "./phasor.ts";
import { powerDef } from "./power.ts";
import { powersysDef } from "./powersys.ts";
import { pulleyDef } from "./pulley.ts";
import { shaftDef } from "./shaft.ts";
import { threephaseDef } from "./threephase.ts";
import { trussDef } from "./truss.ts";
import type { Control, Figure, Solution, Theme } from "./types.ts";
import type { Raw } from "./util.ts";
import { waveformDef } from "./waveform.ts";

export interface KindDef<S extends { kind: string }> {
	kind: S["kind"];
	parse(raw: Raw): S;
	solve(s: S): Solution;
	draw(s: S, sol: Solution, theme: Theme, id: string): Figure;
	controls(s: S): Control[];
	apply(s: S, key: string, v: number): S;
	summary: string;
	valueNames: readonly string[];
	topics: readonly string[];
}

export const REGISTRY = [
	inclineDef,
	beamDef,
	pulleyDef,
	shaftDef,
	jointDef,
	phasorDef,
	waveformDef,
	powerDef,
	bodeDef,
	circuitDef,
	graphDef,
	mechanismDef,
	mohrDef,
	frameDef,
	trussDef,
	influenceDef,
	controlDef,
	cycleDef,
	netlistDef,
	threephaseDef,
	logicDef,
	powersysDef,
] as const;

export type Kind = (typeof REGISTRY)[number]["kind"];

export type Spec = ReturnType<(typeof REGISTRY)[number]["parse"]>;

// eslint-disable-next-line @typescript-eslint/no-explicit-any
const BY_KIND = new Map<string, KindDef<any>>(REGISTRY.map((d) => [d.kind, d]));

// eslint-disable-next-line @typescript-eslint/no-explicit-any
export function kindDef(kind: string): KindDef<any> | undefined {
	return BY_KIND.get(kind);
}
