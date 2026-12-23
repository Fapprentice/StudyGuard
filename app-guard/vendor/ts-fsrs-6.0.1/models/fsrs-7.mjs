import { FSRSValidationError } from "../error.mjs";
import { i as roundTo, r as clamp, t as isNumberArray } from "../schema-utils-D3LyFZWY.mjs";
import { Rating, defineModel, defineSchema, isFiniteNumber, isObject } from "../../srs-kit-1.0.1/index.mjs";

// src/models/fsrs-7/constants.ts
const INIT_S_MAX = 100;
const FSRS7_MODEL_BOUNDS = Object.freeze({
	sMin: 1e-4,
	sMax: 36500,
	stabilityFastMin: 1e-4,
	stabilityFastMax: 36500,
	dMin: 1,
	dMax: 10
});
const { sMin, dMin, dMax } = FSRS7_MODEL_BOUNDS;
/** Fresh box bounds in weight-index order; the clipper also enforces cross-parameter constraints. */
const FSRS7ParameterBounds = () => [
	[sMin, 100 / 2],
	[sMin, 100],
	[sMin, 100],
	[sMin, 100],
	[dMin, dMax],
	[.001, 4],
	[.1, 4],
	[0, 4],
	[0, 1.2],
	[.3, 3],
	[.01, 1.5],
	[.1, 1],
	[0, 3.5],
	[0, 1],
	[1, 7],
	[0, 4],
	[0, 2],
	[.5, 6],
	[.001, 1.5],
	[.001, 1],
	[0, 5],
	[0, 1],
	[1, 7],
	[.01, .25],
	[.01, .95],
	[.2, .85],
	[.5, .99],
	[.01, 1],
	[.1, 1],
	[0, .9],
	[.1, 1.1],
	[0, 1],
	[0, .6],
	[0, .6]
];
const FSRS7_DEFAULT_WEIGHTS = Object.freeze([
	.1104,
	2.2395,
	3.9221,
	11.7841,
	6.1686,
	.6457,
	3.6807,
	1.9795,
	0,
	1.3826,
	.7024,
	.5999,
	.8146,
	.6398,
	1,
	1.3207,
	.6707,
	3.8668,
	.4416,
	.0934,
	1.8631,
	.6162,
	1.0869,
	.1567,
	.0801,
	.2421,
	.9464,
	.1433,
	.7145,
	0,
	.5667,
	.3734,
	.5333,
	.3048
]);
const MIN_T = 1 / 86400;
const LOG_MIN_T = Math.log(MIN_T);
const DR_MIN = 1e-4;
const DR_MAX = .9999;

// src/models/fsrs-7/algorithm.ts
function prepare_fast(w, s) {
	const decay = -clamp(w[23] * Math.pow(s, w[33] - .3), .01, .95);
	return {
		decay,
		scale: (Math.exp(Math.min(Math.log(w[25]) / decay, 60)) - 1) / s
	};
}
function fast_component(t, params) {
	const days = Math.max(t, 0);
	const { decay, scale } = params;
	const base = 1 + scale * days;
	return {
		recall: Math.pow(base, decay),
		derivative: decay * Math.pow(base, decay - 1) * scale
	};
}
/** Clamp the state and prepare time-independent values once per curve or interval solve. */
function prepare_curve(w, state, bounds) {
	const { sMin, sMax, stabilityFastMin, stabilityFastMax, dMin, dMax } = bounds;
	const s = clamp(state.stability, sMin, sMax);
	const sFast = clamp(state.stabilityFast, stabilityFastMin, stabilityFastMax);
	const d = clamp(state.difficulty, dMin, dMax);
	const fast = prepare_fast(w, sFast);
	const decay = -clamp(w[24], .01, .95);
	const scale = (Math.pow(w[26], 1 / decay) - 1) * Math.exp((d - 5) * (w[32] - .3)) / s;
	const weight1 = w[27] * Math.pow(sFast, -w[29]);
	const weight2 = w[28] * Math.pow(s, w[30]) * Math.exp((d - 5) * (w[31] - .5));
	return {
		fast,
		decay,
		scale,
		weight1,
		weight2,
		total: weight1 + weight2
	};
}
function compute_curve(t, params) {
	const { decay, scale, weight1, weight2, total } = params;
	const days = Math.max(t, 0);
	const fast = fast_component(days, params.fast);
	const base = 1 + scale * days;
	const slow = Math.pow(base, decay);
	const derivative = decay * Math.pow(base, decay - 1) * scale;
	return {
		retrievability: (weight1 * fast.recall + weight2 * slow) / total * .99998 + 1e-5,
		derivative: (weight1 * fast.derivative + weight2 * derivative) / total * .99998,
		fast: fast.recall,
		slow,
		fastWeight: weight1,
		slowWeight: weight2,
		total
	};
}
/**
* Evaluate the FSRS-7 dual-trace curve using the standard model bounds.
* Does not validate weights; callers must supply valid FSRS-7 weights.
*/
function curve(weights, elapsedDays, state) {
	return compute_curve(elapsedDays, prepare_curve(weights, state, FSRS7_MODEL_BOUNDS));
}
/** Dual-trace FSRS-7, ported from fsrs-rs model_v7.rs. Times are fractional days; callers validate inputs. */
var FSRS7Algorithm = class {
	weights;
	bounds;
	logSMax;
	constructor(weights, bounds) {
		this.weights = weights;
		this.bounds = bounds;
		if (!Array.isArray(weights) || weights.length !== 34 || !weights.every(Number.isFinite)) throw new FSRSValidationError("FSRS7Algorithm requires exactly 34 finite weights");
		this.logSMax = Math.log(bounds.sMax);
	}
	init_stability(grade) {
		return clamp(this.weights[grade - 1], this.bounds.sMin, this.bounds.sMax);
	}
	init_difficulty(grade) {
		const w = this.weights;
		return w[4] - Math.exp(w[5] * (grade - 1)) + 1;
	}
	/**
	* Retrievability and its elapsed-day derivative, plus the raw trace recalls
	* and the unnormalised weights mixing them.
	*/
	curve(t, state) {
		return compute_curve(t, prepare_curve(this.weights, state, this.bounds));
	}
	/** Raw fractional days for retention in (0,1); rates >= 0.9999 yield zero. */
	next_interval(state, desiredRetention) {
		const { sMin, sMax, stabilityFastMin, stabilityFastMax } = this.bounds;
		if (!Number.isFinite(desiredRetention) || desiredRetention <= 0 || desiredRetention >= 1) throw new FSRSValidationError("Desired retention rate should be in the range (0,1)");
		const target = clamp(desiredRetention, DR_MIN, DR_MAX);
		if (target >= .9999) return 0;
		const s = clamp(state.stability, sMin, sMax);
		const sFast = clamp(state.stabilityFast, stabilityFastMin, stabilityFastMax);
		const maxStability = Math.max(s, sFast);
		const params = prepare_curve(this.weights, state, this.bounds);
		let logT = Math.log(maxStability);
		for (let i = 0; i < 7; i++) {
			logT = clamp(logT, LOG_MIN_T, this.logSMax);
			const t = clamp(Math.exp(logT), MIN_T, sMax);
			const { retrievability, derivative } = compute_curve(t, params);
			logT -= clamp((retrievability - target) / Math.min(derivative * t, -1e-12), -4, 4);
			if (!Number.isFinite(logT)) break;
		}
		const interval = clamp(Math.exp(logT), 0, sMax);
		if (Math.abs(compute_curve(interval, params).retrievability - target) <= .001) return interval;
		let low = 0;
		let high = Math.min(Math.max(maxStability, 1), sMax);
		while (compute_curve(high, params).retrievability > target && high < sMax) high = Math.min(high * 2, sMax);
		for (let i = 0; i < 50; i++) {
			const mid = (low + high) / 2;
			if (compute_curve(mid, params).retrievability > target) low = mid;
			else high = mid;
		}
		return (low + high) / 2;
	}
	next_stability(s, d, r, grade, start) {
		const w = this.weights;
		const fail = w[start + 3] * (Math.pow(s + 1, w[start + 4]) - 1) * Math.exp((1 - r) * w[start + 5]);
		const pls = Math.min(s, fail);
		if (grade === Rating.Again) return pls;
		const hardPenalty = grade === Rating.Hard ? w[start + 6] : 1;
		const easyBonus = grade === Rating.Easy ? w[start + 7] : 1;
		const increase = Math.exp(w[start] - 1.5) * (11 - d) * Math.pow(s, -w[start + 1]) * (Math.exp((1 - r) * w[start + 2]) - 1) * hardPenalty * easyBonus + 1;
		return Math.max(pls, s * increase);
	}
	next_state(memoryState, elapsedDays, rating, retrievability) {
		const { sMin, sMax, stabilityFastMin, stabilityFastMax, dMin, dMax } = this.bounds;
		if (!Number.isSafeInteger(rating) || rating < Rating.Manual || rating > Rating.Easy) throw new FSRSValidationError(`Invalid grade "${rating}"`);
		const state = memoryState === null ? {
			stability: 0,
			stabilityFast: 0,
			difficulty: 0
		} : memoryState;
		if (rating === Rating.Manual) return {
			stability: state.stability,
			stabilityFast: state.stabilityFast,
			difficulty: state.difficulty
		};
		const grade = rating;
		if (state.stability === 0 && state.stabilityFast === 0 && state.difficulty === 0) {
			const stability = this.init_stability(grade);
			return {
				stability: clamp(roundTo(stability, 8), sMin, sMax),
				stabilityFast: clamp(roundTo(stability * .8, 8), stabilityFastMin, stabilityFastMax),
				difficulty: clamp(roundTo(this.init_difficulty(grade), 8), dMin, dMax)
			};
		}
		if (state.stability <= 0 || state.stabilityFast <= 0) throw new FSRSValidationError("Invalid FSRS7 memory state: both stabilities must be positive");
		if (retrievability !== void 0 && (!Number.isFinite(retrievability) || retrievability <= 0 || retrievability >= 1)) throw new FSRSValidationError("Retrievability should be in the range (0,1)");
		const s = clamp(state.stability, sMin, sMax);
		const sFast = clamp(state.stabilityFast, stabilityFastMin, stabilityFastMax);
		const d = clamp(state.difficulty, dMin, dMax);
		const r = retrievability ?? compute_curve(elapsedDays, prepare_curve(this.weights, state, this.bounds)).retrievability;
		const stability = this.next_stability(s, d, r, grade, 7);
		let stabilityFast = this.next_stability(sFast, d, fast_component(elapsedDays, prepare_fast(this.weights, sFast)).recall, grade, 15);
		if (grade === Rating.Again) stabilityFast = Math.min(stabilityFast, stability * .8);
		let deltaD = -this.weights[6] * (grade - 3);
		if (grade === Rating.Again) deltaD *= r + .1;
		const difficulty = .01 * this.init_difficulty(Rating.Easy) + .99 * (d + (10 - d) * deltaD / 9);
		return {
			stability: clamp(roundTo(stability, 8), sMin, sMax),
			stabilityFast: clamp(roundTo(stabilityFast, 8), stabilityFastMin, stabilityFastMax),
			difficulty: clamp(roundTo(difficulty, 8), dMin, dMax)
		};
	}
};

// src/models/fsrs-7/parameters.ts
/** FSRS-7's fast trace is intrinsic; clipping is independent of learning steps. */
function clipFSRS7Parameters(parameters) {
	const clipped = Array.from(parameters);
	if (clipped.length < FSRS7_DEFAULT_WEIGHTS.length) return clipped;
	for (const [index, [min, max]] of FSRS7ParameterBounds().entries()) {
		const low = index > 0 && index < 4 ? Math.max(min, clipped[index - 1]) : index === 26 ? Math.max(min, clipped[25]) : min;
		clipped[index] = clamp(Number.isFinite(clipped[index]) ? clipped[index] : low, low, max);
	}
	return clipped;
}
function checkFSRS7Parameters(parameters) {
	if (parameters.length !== FSRS7_DEFAULT_WEIGHTS.length || !clipFSRS7Parameters(parameters).every((value, index) => value === parameters[index])) throw new FSRSValidationError("Expected FSRS7 weights within model bounds.");
	return parameters;
}
/** Previous FSRS parameter layouts cannot be converted into the dual-trace model. */
function migrateFSRS7Parameters(parameters) {
	if (!parameters || parameters.length === 0) return [...FSRS7_DEFAULT_WEIGHTS];
	if (parameters.length !== FSRS7_DEFAULT_WEIGHTS.length) throw new FSRSValidationError(`Invalid parameters length "${parameters.length}", expected 34. FSRS-7 requires its own weights; replay review history to migrate memory states.`);
	return Array.from(parameters);
}

// src/models/fsrs-7/schema.ts
const decaySchema = defineSchema((value) => {
	if (isFiniteNumber(value) && value >= .01 && value <= .95) return { value };
	return { issues: [{ message: "Expected finite decay in the range [0.01, 0.95]" }] };
});
const fsrs7ConfigSchema = defineSchema((value) => {
	if (isObject(value) && isNumberArray(value.weights) && value.weights.length === FSRS7_DEFAULT_WEIGHTS.length) return { value: { weights: value.weights } };
	return { issues: [{ message: `Expected FSRS7 config with exactly ${FSRS7_DEFAULT_WEIGHTS.length} finite weights` }] };
});
const FSRS7MemoryStateSchema = defineSchema((value) => {
	if (isObject(value) && isFiniteNumber(value.stability) && isFiniteNumber(value.stabilityFast) && isFiniteNumber(value.difficulty)) return { value: {
		stability: value.stability,
		stabilityFast: value.stabilityFast,
		difficulty: value.difficulty
	} };
	return { issues: [{ message: "Expected FSRS7 memory state with finite stability, stabilityFast and difficulty" }] };
});

// src/models/fsrs-7/model.ts
function createFSRS7Model(config) {
	const bounds = FSRS7_MODEL_BOUNDS;
	const algorithm = new FSRS7Algorithm(config.weights, bounds);
	return {
		config,
		bounds,
		algorithm,
		step: ({ memoryState, elapsedDays, rating, retrievability }) => algorithm.next_state(memoryState, elapsedDays, rating, retrievability),
		nextInterval: (state, desiredRetention) => algorithm.next_interval(state, desiredRetention),
		forgettingCurve: (state, elapsedDays) => algorithm.curve(elapsedDays, state).retrievability,
		forward({ history, initialState }) {
			const states = [];
			let state = initialState ?? null;
			for (const { rating, deltaT } of history) {
				state = algorithm.next_state(state, deltaT, rating);
				states.push(state);
			}
			return states;
		}
	};
}
const FSRS7Model = defineModel({
	name: "fsrs-7",
	schema: {
		config: fsrs7ConfigSchema,
		memoryState: FSRS7MemoryStateSchema
	},
	defaultValue: { memoryState() {
		return {
			stability: 0,
			stabilityFast: 0,
			difficulty: 0
		};
	} },
	create({ config, migrate = true, clip = true, check = true, bypass = false }) {
		if (bypass) return createFSRS7Model(config);
		let weights = migrate ? migrateFSRS7Parameters(config.weights) : config.weights;
		if (clip && Array.isArray(weights)) weights = clipFSRS7Parameters(weights);
		if (check) checkFSRS7Parameters(weights);
		return createFSRS7Model(Object.freeze(fsrs7ConfigSchema.parse({ weights })));
	}
});

export { FSRS7Algorithm, FSRS7MemoryStateSchema, FSRS7Model, FSRS7ParameterBounds, FSRS7_DEFAULT_WEIGHTS, FSRS7_MODEL_BOUNDS, checkFSRS7Parameters, clipFSRS7Parameters, curve, decaySchema, fsrs7ConfigSchema, migrateFSRS7Parameters };