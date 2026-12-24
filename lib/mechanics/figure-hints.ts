/**
 * How to start on a practice figure, one step at a time: the method, never a number from the figure.
 * Shown by components/figure-check.tsx. Crux Web runs this same file (study/tools/sync-tutor.js copies it).
 */
type Spec = Record<string, unknown>;

const HINTS: Record<string, readonly string[]> = {
	incline: [
		"Draw the block alone, with its weight straight down, N square to the slope and friction along it.",
		"Tilt your axes: one along the slope, one square to it. Split the weight into mg sin θ along and mg cos θ square to the slope.",
		"Nothing moves off the slope, so the forces square to it add to zero. That gives N.",
		"Find the friction needed to hold the block still. If it is more than μs N, the block slides and friction is μk N.",
	],
	beam: [
		"Draw the whole beam with every support force on it. Swap each spread load for one force at the middle of its area.",
		"Take moments about one support: its own force drops out and the other one is left.",
		"Add the vertical forces to get the last support force, then check with moments about the other support.",
		"For shear and moment, cut the beam and keep the simpler side. The moment peaks where the shear is zero or changes sign.",
	],
	truss: [
		"Find the support forces from the whole truss first.",
		"For one member in the middle, cut through it and no more than three members, then keep one side.",
		"Take moments about the point where the other two cut members meet.",
	],
	joint: [
		"Draw the joint alone. Point every unknown member away from it, as if it is in tension.",
		"Split each force into x and y using its angle.",
		"Set the x forces to zero and the y forces to zero: two equations, so no more than two unknowns.",
		"A negative answer means that member is in compression.",
	],
	mohr: [
		"The centre of the circle is the average of σx and σy.",
		"The radius comes from half the difference of σx and σy, and τxy: R² = (half the difference)² + τxy².",
		"The principal stresses are the centre plus and minus the radius. The largest in-plane shear is the radius.",
		"An angle on the element is doubled on the circle.",
	],
	shaft: [
		"Add up the torques: at a steady speed they cancel.",
		"Cut the shaft between each pair of gears or pulleys and find the torque carried there.",
		"Use τ = Tr / J for the stress and θ = TL / GJ for the twist, one length at a time.",
	],
	influence: [
		"Forget the real loads. Put a single load of 1 on the beam and let it move across.",
		"Write the reaction, shear or moment you want for that load at a distance x. That is the line.",
		"Each point load gives its size times the height of the line under it. A spread load gives its size times the area under it.",
		"Slide the loads until the total is largest. It happens with a load standing on a peak of the line.",
	],
	mechanism: [
		"Start at the crank. Its speed is v = ωr, square to the crank, with ω in rad/s.",
		"Note the direction each other joint must move in: along its slide, or square to its link.",
		"Use v_B = v_A + v_BA, where v_BA is square to the link AB. Draw it as a triangle, or split it into x and y.",
		"The link's own ω is v_BA divided by its length.",
	],
	flywheel: [
		"Draw the mean torque line across the turning moment diagram: the area under the curve divided by the angle.",
		"Areas above the line speed the wheel up and areas below slow it down. Add them in order.",
		"The largest total minus the smallest is the fluctuation of energy, ΔE.",
		"Then ΔE = I ω² Cs, with ω the mean speed in rad/s.",
	],
	cycle: [
		"List what you know at each corner: p, T and v. Use kelvin.",
		"Go round one process at a time. Constant pressure, constant volume and isentropic each have their own relation.",
		"Find the heat added and the heat rejected. The net work is the difference.",
		"Efficiency is the net work divided by the heat added.",
	],
	circuit: [
		"Mark a current direction in every branch and a + and − on every resistor.",
		"Join resistors that are truly in series or in parallel before writing any equation.",
		"Use Kirchhoff: currents at a node add to zero, and voltages round a loop add to zero.",
		"A negative current only means it flows the other way.",
	],
	netlist: [
		"Pick one node as ground and name the others.",
		"Write the current law at each node you don't know, using (difference in voltage) / R.",
		"For Thévenin, find the open-circuit voltage at the terminals first.",
		"Then switch off the independent sources (a voltage source becomes a wire, a current source a gap) and find the resistance looking in.",
	],
	phasor: [
		"Pick one phasor as the reference, at 0°. In a series circuit use the current, in parallel the voltage.",
		"Voltage is in phase with current in a resistor, 90° ahead in an inductor and 90° behind in a capacitor.",
		"Add phasors as x and y parts, never by their sizes alone.",
	],
	power: [
		"Draw the triangle: P across, Q up, and S as the long side.",
		"S² = P² + Q², and the power factor is P / S.",
		"A lagging load has positive Q. A capacitor takes Q away and leaves P alone.",
	],
	powersys: [
		"Put everything on one base: choose the MVA, then one voltage base for each side of a transformer.",
		"Change each per-unit impedance to that base, then draw the one-line circuit in per unit.",
		"Work in per unit as in any circuit, and turn back to real units at the end.",
	],
	threephase: [
		"Decide star or delta first. It fixes which of the line and phase values differ by √3.",
		"In star the line voltage is √3 times the phase voltage. In delta the line current is √3 times the phase current, if the load is balanced.",
		"Work on one phase: I = V / Z, with the angle.",
		"For a balanced load the total power is √3 V_L I_L cos φ.",
	],
	waveform: [
		"Read the peak, the period and any shift up or down from the axes.",
		"Frequency is 1 divided by the period, and ω = 2πf.",
		"The average is the area over one period divided by the period. For the rms, square first, then average, then take the root.",
	],
	control: [
		"Write the open-loop transfer function and list its poles and zeros.",
		"For the closed loop, set 1 + G(s)H(s) = 0.",
		"The loci start at the poles and end at the zeros or run to infinity.",
		"To find where they cross the imaginary axis, put s = jω, or use the Routh table.",
	],
	bode: [
		"Write each factor as (1 + s/ω): its corner is at ω.",
		"Start with the gain and any poles or zeros at the origin. Each pole at the origin slopes −20 dB per decade.",
		"At each corner the slope changes by −20 dB per decade for a pole and +20 for a zero.",
		"Read the phase margin where the gain crosses 0 dB, and the gain margin where the phase crosses −180°.",
	],
	logic: [
		"Name the wire after every gate and write what it is in terms of the inputs.",
		"Work from the inputs to the output, one gate at a time.",
		"Fill in the truth table row by row, then simplify with a Karnaugh map or Boolean rules.",
	],
	graph: [
		"Read both axes first: what each one is, its unit and its scale.",
		"Mark the points that matter: where it crosses an axis, turns or changes slope.",
		"Ask what the slope and the area under the line stand for.",
	],
};

const FRAME = [
	"Count the support forces against the equations you have. If there are more, statics alone is not enough.",
	"When it is not enough, use moment distribution or slope-deflection. Find the fixed-end moments first.",
	"With the end moments known, take each member alone: moments about one end give the shear at the other.",
	"Signs here: up and right are plus, and a fixed wall's moment is plus when it turns anticlockwise.",
];

function pulley(spec: Spec): string[] {
	const heavy = spec.pulley !== undefined && spec.pulley !== null;
	if (spec.case === "two-cable") return [
		"Draw the ring or knot alone, with the load down and one tension along each cable.",
		"It is at rest, so the x forces add to zero and the y forces add to zero.",
		"Use the x equation to write one tension in terms of the other, then put it in the y equation.",
	];
	return [
		"Draw each mass alone, with its weight, the rope pulling on it, and N and friction if it touches a surface.",
		heavy ? "This pulley has mass, so the tension is different on its two sides. That difference is what turns it." : "The pulley is light and smooth, so one rope has the same tension all along it.",
		spec.case === "movable" ? "Follow the rope. When its free end moves, the moving pulley goes half as far, so it has half the acceleration. Two lengths of rope hold it up." : "The rope doesn't stretch, so masses on the same rope have the same size of acceleration.",
		"Choose the way it moves as plus for every mass, then write the net force = ma for each one.",
		heavy ? "Add one more equation for the pulley: (difference in tension) × r = I a / r." : "Add the equations so the tension cancels. That gives a, and then T.",
	];
}

export function hintsFor(spec: Spec): string[] {
	const kind = spec.kind === "graph" && spec.flywheel ? "flywheel" : String(spec.kind);
	if (kind === "pulley") return pulley(spec);
	if (kind === "frame") return Array.isArray(spec.hinges) && spec.hinges.length ? [...FRAME.slice(0, 1), "No moment passes through a hinge. Taking moments about it for one side gives one more equation.", ...FRAME.slice(1)] : [...FRAME];
	return Object.hasOwn(HINTS, kind) ? [...HINTS[kind]!] : [];
}
