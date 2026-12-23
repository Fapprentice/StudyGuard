import { a as gradeSchema, i as Rating, n as stateSchema, o as grades, t as State } from "./state-NPwq38gs.mjs";
import { n as scheduleStatuses } from "./status-aJAVjOeP.mjs";
import { _ as emptyRecordPrototype, a as desiredRetentionSchema, b as isObject, d as defineSchema, f as parse, g as assignObjectFields, h as assignEnumerableDataFields, l as scheduledDaysSchema, n as createLazyIterable, o as elapsedDaysSchema, p as validateSync, t as runMiddlewares, y as isFunction } from "./schema-DqIdTp8W.mjs";

// src/schema/attached-value.ts
function getAttachedValue(target, key) {
	return target[key];
}
function rememberAttachedValue(target, key, value) {
	Object.defineProperty(target, key, {
		value,
		writable: false,
		enumerable: false,
		configurable: false
	});
	return target;
}

// src/scheduler/scheduler-schema.ts
const parsedModelConfigSymbol = Symbol("parsedModelConfig");
const parsedCardMemoryStateSymbol = Symbol("parsedCardMemoryState");
function createSchedulerSchema(ctx) {
	const { model, chrono, middlewares } = ctx;
	const modelConfigSchema = model.schema.config;
	const chronoSchema = chrono.schema;
	const chronoConfigSchema = chronoSchema.config;
	const chronoCardSchema = chronoSchema.card;
	const chronoRevlogSchema = chronoSchema.revlog;
	const middlewareConfigSchemas = [];
	const middlewareCardInitInputSchemas = [];
	const middlewareCardSchemas = [];
	const middlewareRevlogSchemas = [];
	for (const middleware of middlewares) {
		const schema = middleware.schema;
		if (!schema) continue;
		if (schema.config) middlewareConfigSchemas.push(schema.config);
		if (schema.cardInitInput) middlewareCardInitInputSchemas.push(schema.cardInitInput);
		if (schema.card) middlewareCardSchemas.push(schema.card);
		if (schema.revlog) middlewareRevlogSchemas.push(schema.revlog);
	}
	const scheduleStatusSchema = defineSchema((value) => {
		if (typeof value !== "string") return { issues: [{ message: "Expected scheduleStatus string" }] };
		let isKnownStatus = scheduleStatuses.includes(value);
		for (const middleware of middlewares) {
			if (isKnownStatus) break;
			isKnownStatus = middleware.scheduleStatus?.includes(value) === true;
		}
		if (!isKnownStatus) return { issues: [{ message: "Expected known scheduleStatus" }] };
		return { value };
	});
	const parseCoreFields = (fields, options) => {
		const scheduleStatus = validateSync(scheduleStatusSchema, fields.scheduleStatus);
		if (scheduleStatus.issues) return scheduleStatus;
		const state = validateSync(stateSchema, fields.state);
		if (state.issues) return state;
		if (!options?.rating) return { value: {
			state: state.value,
			scheduleStatus: scheduleStatus.value
		} };
		const rating = validateSync(gradeSchema, fields.rating);
		if (rating.issues) return rating;
		return { value: {
			state: state.value,
			scheduleStatus: scheduleStatus.value,
			rating: rating.value
		} };
	};
	return {
		config: defineSchema((value) => {
			if (!isObject(value)) return { issues: [{ message: "Expected scheduler config object" }] };
			const modelResult = validateSync(modelConfigSchema, value);
			if (modelResult.issues) return modelResult;
			const result = {};
			assignObjectFields(result, modelResult.value);
			if (chronoConfigSchema) {
				const chronoResult = validateSync(chronoConfigSchema, value);
				if (chronoResult.issues) return chronoResult;
				assignObjectFields(result, chronoResult.value);
			}
			for (const schema of middlewareConfigSchemas) {
				const middlewareResult = validateSync(schema, value);
				if (middlewareResult.issues) return middlewareResult;
				assignObjectFields(result, middlewareResult.value);
			}
			return { value: rememberAttachedValue(result, parsedModelConfigSymbol, modelResult.value) };
		}),
		cardInitInput: defineSchema((value) => {
			if (!isObject(value)) return { issues: [{ message: "Expected card init input object" }] };
			const { now, ...middlewareValue } = value;
			let firstMiddlewareFields;
			let combinedFields;
			for (const schema of middlewareCardInitInputSchemas) {
				const middlewareResult = validateSync(schema, middlewareValue);
				if (middlewareResult.issues) return middlewareResult;
				const fields = middlewareResult.value;
				if (firstMiddlewareFields === void 0) {
					firstMiddlewareFields = fields;
					continue;
				}
				combinedFields ??= { ...firstMiddlewareFields };
				assignObjectFields(combinedFields, fields);
			}
			return { value: {
				input: combinedFields ?? firstMiddlewareFields ?? {},
				now
			} };
		}),
		card: defineSchema((value) => {
			if (!isObject(value)) return { issues: [{ message: "Expected card object" }] };
			const modelResult = validateSync(model.schema.memoryState, value);
			if (modelResult.issues) return modelResult;
			const memoryState = modelResult.value;
			const card = { ...memoryState };
			if (chronoCardSchema) {
				const chronoCard = validateSync(chronoCardSchema, value);
				if (chronoCard.issues) return chronoCard;
				assignEnumerableDataFields(card, chronoCard.value);
			}
			const coreFields = parseCoreFields(value);
			if (coreFields.issues) return coreFields;
			card.state = coreFields.value.state;
			card.scheduleStatus = coreFields.value.scheduleStatus;
			for (const schema of middlewareCardSchemas) {
				const middlewareCard = validateSync(schema, value);
				if (middlewareCard.issues) return middlewareCard;
				assignEnumerableDataFields(card, middlewareCard.value);
			}
			return { value: rememberAttachedValue(card, parsedCardMemoryStateSymbol, memoryState) };
		}),
		revlog: defineSchema((value) => {
			if (!isObject(value)) return { issues: [{ message: "Expected revlog object" }] };
			const modelResult = validateSync(model.schema.memoryState, value);
			if (modelResult.issues) return modelResult;
			const result = modelResult.value;
			if (chronoRevlogSchema) {
				const chronoRevlog = validateSync(chronoRevlogSchema, value);
				if (chronoRevlog.issues) return chronoRevlog;
				assignEnumerableDataFields(result, chronoRevlog.value);
			}
			const coreFields = parseCoreFields(value, { rating: true });
			if (coreFields.issues) return coreFields;
			result.scheduleStatus = coreFields.value.scheduleStatus;
			result.rating = coreFields.value.rating;
			result.state = coreFields.value.state;
			for (const schema of middlewareRevlogSchemas) {
				const middlewareRevlog = validateSync(schema, value);
				if (middlewareRevlog.issues) return middlewareRevlog;
				assignEnumerableDataFields(result, middlewareRevlog.value);
			}
			return { value: result };
		}),
		scheduleStatus: scheduleStatusSchema
	};
}

// src/scheduler/base.ts
const DEFAULT_DESIRED_RETENTION = .9;
const FORWARD_PREPARE_OPTIONS = { freezeCard: false };
var ReviewInput = class {
	input;
	constructor(input) {
		this.input = input;
	}
	get card() {
		return this.input.card;
	}
	set card(_value) {
		throw new Error("Review input card cannot be changed");
	}
	get grade() {
		return this.input.grade;
	}
	set grade(_value) {
		throw new Error("Review input grade cannot be changed");
	}
	get now() {
		return this.input.now;
	}
	set now(_value) {
		throw new Error("Review input now cannot be changed");
	}
};
var BaseScheduler = class {
	config;
	model;
	chrono;
	schedulerDefinition;
	defaultValue;
	schema;
	nextIntervalHandlers;
	reviewHandlers;
	reviewIntervalHandlers;
	rollbackHandlers;
	constructor(ctx) {
		const { model, chrono, schema, defaultValue, middlewares = [] } = ctx;
		this.schedulerDefinition = Object.freeze({
			model,
			chrono
		});
		this.schema = schema;
		this.defaultValue = defaultValue;
		const config = parse(schema.config, ctx.config);
		this.config = config;
		this.model = model.create({
			config: getAttachedValue(config, parsedModelConfigSymbol),
			bypass: true
		});
		this.chrono = Reflect.apply(chrono.create, chrono, [{ config }]);
		this.nextIntervalHandlers = middlewares.map((middleware) => middleware.handlers?.nextInterval);
		this.reviewHandlers = middlewares.map((middleware) => middleware.handlers?.review);
		this.reviewIntervalHandlers = this.reviewHandlers.flatMap((handler, index) => [handler, this.nextIntervalHandlers[index]]);
		this.rollbackHandlers = middlewares.map((middleware) => middleware.handlers?.rollback);
	}
	get definition() {
		return this.schedulerDefinition;
	}
	createNewCard = (options) => {
		const { now, input } = parse(this.schema.cardInitInput, options === void 0 ? {} : options);
		return this.defaultValue.newCard({
			operation: "newCard",
			config: this.config,
			input
		}, this.parseNow(now));
	};
	newCard = this.createNewCard;
	/**
	* Replays a review history and returns the card and revlog produced by each
	* review.
	*
	* The history is consumed as given: it must already be sorted by review time
	* and must not contain manual ratings.
	*/
	forward = (input) => {
		const { history } = input;
		if (history.length === 0) return [];
		const results = new Array(history.length);
		const initialCard = input.initialCard == null ? this.createNewCard({ now: history[0].reviewTime }) : input.initialCard;
		let card = parse(this.schema.card, initialCard);
		for (let index = 0; index < history.length; index++) {
			const review = history[index];
			const now = review.reviewTime;
			const prepared = this.prepareParsedReview(card, now, FORWARD_PREPARE_OPTIONS);
			const result = this.parseReviewResult(this.runReview(prepared, review.rating, now));
			results[index] = result;
			card = result.card;
		}
		return results;
	};
	forget = (input) => {
		const card = parse(this.schema.card, input.card);
		const now = this.parseNow(input.now);
		return this.defaultValue.newCard({
			operation: "forget",
			config: this.config,
			input: card
		}, now);
	};
	nextInterval = (memoryState, desiredRetention, context) => {
		const grade = parse(gradeSchema, context.grade);
		const elapsedDays = parse(elapsedDaysSchema, context.elapsedDays);
		const retention = parse(desiredRetentionSchema, desiredRetention);
		const card = Object.freeze(parse(this.schema.card, context.card));
		const _memoryState = getAttachedValue(card, parsedCardMemoryStateSymbol);
		if (!_memoryState) throw new Error("Parsed scheduler card is missing model memory state");
		const nextMemoryState = parse(this.schedulerDefinition.model.schema.memoryState, memoryState);
		const candidate = this.createCandidate(_memoryState, elapsedDays, void 0, [grade, nextMemoryState], retention);
		const ctx = {
			instance: this,
			config: this.config,
			input: Object.freeze({
				card,
				grade,
				desiredRetention: retention
			}),
			elapsedDays,
			scheduledDays: void 0,
			candidate
		};
		runMiddlewares(this.nextIntervalHandlers, ctx, (ctx) => {
			const memoryState = ctx.candidate.step(ctx.input.grade);
			ctx.scheduledDays ??= ctx.candidate.nextInterval(memoryState, parse(desiredRetentionSchema, ctx.candidate.desiredRetention[ctx.input.grade]));
		});
		return parse(scheduledDaysSchema, ctx.scheduledDays);
	};
	review = (input) => {
		const { card: inputCard, grade: inputGrade } = input;
		const grade = parse(gradeSchema, inputGrade);
		const now = this.parseNow(input.now);
		const prepared = this.prepareReview(inputCard, now);
		return this.parseReviewResult(this.runReview(prepared, grade, now));
	};
	preview = (input) => {
		const inputCard = input.card;
		const now = this.parseNow(input.now);
		const prepared = this.prepareReview(inputCard, now);
		return createLazyIterable(grades, (grade) => {
			const { card, revlog } = this.parseReviewResult(this.runReview(prepared, grade, now));
			return {
				grade,
				card,
				revlog
			};
		});
	};
	rollback = (input) => {
		const { card: inputCard, revlog: inputRevlog } = input;
		const revlog = parse(this.schema.revlog, inputRevlog);
		const card = parse(this.schema.card, inputCard);
		const ctx = {
			instance: this,
			config: this.config,
			input: {
				card: Object.freeze(card),
				revlog: Object.freeze(revlog)
			},
			result: { card: {} }
		};
		runMiddlewares(this.rollbackHandlers, ctx, (ctx) => this.finalizeRollback(ctx));
		this.applyRollbackChronoDefaults(ctx.result, revlog);
		return parse(this.schema.card, ctx.result.card);
	};
	prepareReview(inputCard, now) {
		const parsedCard = parse(this.schema.card, inputCard);
		return this.prepareParsedReview(parsedCard, now);
	}
	prepareParsedReview(parsedCard, now, { freezeCard = true } = {}) {
		const memoryState = getAttachedValue(parsedCard, parsedCardMemoryStateSymbol);
		if (!memoryState) throw new Error("Parsed scheduler card is missing model memory state");
		const card = freezeCard ? Object.freeze(parsedCard) : parsedCard;
		const time = parse(this.schedulerDefinition.chrono.normalize, {
			card,
			time: now
		});
		const _elapsedDays = card.state === State.New ? 0 : this.chrono.difference(time.previous ?? time.current, now);
		const elapsedDays = elapsedDaysSchema.parse(_elapsedDays);
		const retrievability = this.model.forgettingCurve(memoryState, elapsedDays);
		return {
			card,
			time,
			elapsedDays,
			memoryState,
			retrievability,
			candidate: this.createCandidate(memoryState, elapsedDays, retrievability)
		};
	}
	createCandidate(memoryState, elapsedDays, retrievability, initial, desiredRetention = DEFAULT_DESIRED_RETENTION) {
		const memoryStateByGrade = new Map(initial ? [initial] : void 0);
		const gradeByMemoryState = /* @__PURE__ */ new Map();
		const step = (grade) => {
			let nextMemoryState = memoryStateByGrade.get(grade);
			if (nextMemoryState === void 0) {
				retrievability ??= this.model.forgettingCurve(memoryState, elapsedDays);
				nextMemoryState = this.model.step({
					memoryState,
					rating: grade,
					elapsedDays,
					retrievability
				});
				memoryStateByGrade.set(grade, nextMemoryState);
			}
			gradeByMemoryState.set(nextMemoryState, grade);
			return nextMemoryState;
		};
		const findGrade = (nextMemoryState) => gradeByMemoryState.get(nextMemoryState);
		const intervalCache = /* @__PURE__ */ new Map();
		const nextInterval = (nextMemoryState, desiredRetention) => {
			let inner = intervalCache.get(nextMemoryState);
			if (inner) {
				const cached = inner.get(desiredRetention);
				if (cached !== void 0) return cached;
			} else {
				inner = /* @__PURE__ */ new Map();
				intervalCache.set(nextMemoryState, inner);
			}
			const value = this.model.nextInterval(nextMemoryState, desiredRetention);
			inner.set(desiredRetention, value);
			return value;
		};
		return {
			desiredRetention: {
				[Rating.Again]: desiredRetention,
				[Rating.Hard]: desiredRetention,
				[Rating.Good]: desiredRetention,
				[Rating.Easy]: desiredRetention
			},
			step,
			findGrade,
			nextInterval
		};
	}
	runReview(prepared, grade, now) {
		const ctx = {
			instance: this,
			config: this.config,
			input: new ReviewInput({
				card: prepared.card,
				grade,
				now
			}),
			elapsedDays: prepared.elapsedDays,
			retrievability: prepared.retrievability,
			scheduledDays: void 0,
			candidate: prepared.candidate,
			result: {
				card: {},
				revlog: {}
			}
		};
		runMiddlewares(this.reviewIntervalHandlers, ctx, (ctx) => {
			const memoryState = ctx.candidate.step(ctx.input.grade);
			ctx.scheduledDays ??= ctx.candidate.nextInterval(memoryState, parse(desiredRetentionSchema, ctx.candidate.desiredRetention[ctx.input.grade]));
			this.finalizeReview(prepared, ctx, memoryState);
		});
		this.applyReviewChronoDefaults(prepared, ctx);
		return ctx.result;
	}
	parseReviewResult(result) {
		return {
			card: parse(this.schema.card, result.card),
			revlog: parse(this.schema.revlog, result.revlog)
		};
	}
	finalizeReview(prepared, ctx, newMemoryState) {
		const { memoryState } = prepared;
		const { grade } = ctx.input;
		const result = ctx.result;
		assignEnumerableDataFields(result.card, newMemoryState, {
			state: State.Review,
			scheduleStatus: "review"
		});
		assignEnumerableDataFields(result.revlog, memoryState, {
			rating: grade,
			state: prepared.card.state,
			scheduleStatus: prepared.card.scheduleStatus
		});
		return result;
	}
	finalizeRollback(ctx) {
		const result = ctx.result;
		const revlog = ctx.input.revlog;
		assignEnumerableDataFields(result.card, parse(this.schedulerDefinition.model.schema.memoryState, revlog));
		result.card.state = revlog.state;
		result.card.scheduleStatus = revlog.scheduleStatus;
		return result.card;
	}
	applyReviewChronoDefaults(prepared, ctx) {
		const { result, scheduledDays, input: { now } } = ctx;
		if (scheduledDays === void 0) throw new Error("Expected scheduledDays after review middleware");
		const chronoCardDefault = this.schedulerDefinition.chrono.defaultValue?.card;
		if (chronoCardDefault) assignEnumerableDataFields(result.card, chronoCardDefault({
			config: this.config,
			time: this.chrono.add(now, scheduledDays),
			previous: now
		}));
		const chronoRevlogDefault = this.schedulerDefinition.chrono.defaultValue?.revlog;
		if (chronoRevlogDefault) assignEnumerableDataFields(result.revlog, chronoRevlogDefault({
			config: this.config,
			time: prepared.time.current,
			previous: {
				previous: prepared.time.previous,
				current: now
			}
		}));
	}
	applyRollbackChronoDefaults(result, revlog) {
		if (!this.schedulerDefinition.chrono.schema.card) return;
		const normalizedTime = parse(this.schedulerDefinition.chrono.normalize, { revlog });
		const isNew = revlog.state === State.New;
		const cardFields = this.schedulerDefinition.chrono.defaultValue?.card?.({
			config: this.config,
			previous: isNew ? null : normalizedTime.previous,
			time: normalizedTime.current
		});
		if (cardFields) assignEnumerableDataFields(result.card, cardFields);
	}
	parseNow(now) {
		return now === void 0 ? this.chrono.now() : parse(this.schedulerDefinition.chrono.schema.time, now);
	}
};

// src/scheduler/default-value.ts
function resolveChronoDefault(value) {
	return isFunction(value) ? value : void 0;
}
function createSchedulerDefaultValue(ctx) {
	const { model, chrono, middlewares } = ctx;
	const chronoCardDefault = resolveChronoDefault(chrono.defaultValue?.card);
	const cardDefaults = middlewares.map((middleware) => middleware.defaultValue?.card).filter(isFunction);
	return { newCard(defaultValue, time) {
		const { config } = defaultValue;
		const card = Object.assign(Object.create(emptyRecordPrototype), model.defaultValue.memoryState({ config }));
		card.state = State.New;
		card.scheduleStatus = "new";
		if (chronoCardDefault) Object.assign(card, chronoCardDefault({
			config,
			time,
			previous: null
		}));
		for (const getDefaults of cardDefaults) Object.assign(card, getDefaults(defaultValue));
		return Object.setPrototypeOf(card, Object.prototype);
	} };
}

// src/scheduler/define-scheduler.ts
const emptyMiddlewares = [];
function flattenMiddlewares(node) {
	if (!node) return emptyMiddlewares;
	const middlewares = new Array(node.length);
	let index = node.length;
	for (let current = node; current; current = current.parent) middlewares[--index] = current.middleware;
	return middlewares;
}
function defineScheduler(definition) {
	const { model, chrono } = definition;
	function build(node) {
		let middlewares;
		let defaultValue;
		let schedulerSchema;
		let initialized = false;
		const getMiddlewares = () => {
			middlewares ??= flattenMiddlewares(node);
			return middlewares;
		};
		const scheduler = {
			name: model.name,
			modelDef: model,
			chronoDef: chrono,
			get defaultValue() {
				defaultValue ??= createSchedulerDefaultValue({
					model,
					chrono,
					middlewares: getMiddlewares()
				});
				return defaultValue;
			},
			get schema() {
				schedulerSchema ??= createSchedulerSchema({
					model,
					chrono,
					middlewares: getMiddlewares()
				});
				return schedulerSchema;
			},
			create(ctx) {
				if (!initialized) {
					schedulerSchema = scheduler.schema;
					defaultValue = scheduler.defaultValue;
					initialized = true;
				}
				return new BaseScheduler({
					model,
					chrono,
					schema: schedulerSchema,
					defaultValue,
					middlewares,
					config: ctx.config
				});
			},
			use(...added) {
				if (added.length === 0) return scheduler;
				let child = node;
				let length = node?.length ?? 0;
				for (const middleware of added) child = {
					parent: child,
					middleware,
					length: ++length
				};
				return build(child);
			}
		};
		return scheduler;
	}
	return build();
}

export { defineScheduler as t };
//# sourceMappingURL=scheduler-B7ow3Zw2.js.map