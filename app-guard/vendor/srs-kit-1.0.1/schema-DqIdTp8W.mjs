// src/schema/utils.ts
function isObject(value) {
	return !!value && !Array.isArray(value) && typeof value === "object";
}
function isFiniteNumber(value) {
	return Number.isFinite(value);
}
function isFunction(fn) {
	return typeof fn === "function";
}
const run = (fn) => fn();
function noop() {}
function assert(condition, msg = "no additional info") {
	if (!condition) throw new Error(`AssertionError: ${msg}`);
}
const emptyRecordPrototype = Object.freeze(Object.create(null));
/**
* Write an own data property without invoking a target setter.
* The target must be a library-owned mutable ordinary record.
*/
function defineOwnDataField(target, key, value) {
	const record = target;
	if (key in target) {
		const existing = Object.getOwnPropertyDescriptor(target, key);
		if (existing && "value" in existing && existing.writable) {
			record[key] = value;
			return;
		}
	} else {
		const prototype = Object.getPrototypeOf(target);
		if (prototype === Object.prototype || prototype === null) {
			record[key] = value;
			return;
		}
	}
	Object.defineProperty(target, key, {
		value,
		writable: true,
		enumerable: true,
		configurable: true
	});
}
function assignObjectFields(target, source) {
	const fields = source;
	for (const key in fields) if (Object.hasOwn(fields, key)) defineOwnDataField(target, key, fields[key]);
}
/**
* Shallow-copy own enumerable string and symbol values.
* Later sources override earlier sources.
*
* This is a record merge, not a general-purpose Object.assign replacement.
*/
function assignEnumerableDataFields(target, ...sources) {
	for (const source of sources) {
		if (source == null) continue;
		const fields = Object(source);
		assignObjectFields(target, fields);
		for (const key of Object.getOwnPropertySymbols(fields)) {
			if (!Object.getOwnPropertyDescriptor(fields, key)?.enumerable) continue;
			defineOwnDataField(target, key, fields[key]);
		}
	}
	return target;
}

// src/schema/validate-sync.ts
function isPromiseLike(value) {
	return "then" in value && typeof value.then === "function";
}
function validateSync(schema, input) {
	const result = schema["~standard"].validate(input);
	if (isPromiseLike(result)) {
		Promise.resolve(result).catch((error) => {
			console.error("Async Standard Schema validation rejected", error);
		});
		throw new TypeError("Async Standard Schema validation is not supported");
	}
	return result;
}

// src/schema/validators.ts
function defineSchema(validate) {
	return {
		"~standard": {
			version: 1,
			vendor: "@open-spaced-repetition/srs-kit",
			validate
		},
		parse(input) {
			const result = validate(input);
			if (result.issues) throw new SRSSchemaError(result.issues);
			return result.value;
		},
		safeParse(input) {
			const result = validate(input);
			if (result.issues) return {
				success: false,
				issues: result.issues
			};
			return {
				success: true,
				data: result.value
			};
		}
	};
}
function parse(schema, input) {
	const result = validateSync(schema, input);
	if (result.issues) throw new SRSSchemaError(result.issues);
	return result.value;
}
var SRSSchemaError = class SRSSchemaError extends Error {
	issues;
	constructor(issues) {
		super(issues.map((issue) => issue.message).join("\n"));
		this.name = "SRSSchemaError";
		this.issues = issues;
		Error?.captureStackTrace?.(this, SRSSchemaError);
	}
};

// src/schema/field.ts
const emptyObjectSchema = defineSchema((value) => {
	if (!isObject(value) || Object.keys(value).length > 0) return { issues: [{ message: "Expected empty object" }] };
	return { value: {} };
});
const numberSchema = defineSchema((value) => isFiniteNumber(value) ? { value } : { issues: [{ message: "Expected finite number" }] });
function isValidDate(value) {
	return value instanceof Date && value.getTime() !== 0 && Number.isFinite(value.getTime());
}
const dateSchema = defineSchema((value) => isValidDate(value) ? { value } : { issues: [{ message: "Expected valid Date" }] });
const desiredRetentionSchema = defineSchema((value) => isFiniteNumber(value) && value > 0 && value < 1 ? { value } : { issues: [{ message: "desiredRetention must be finite and in (0, 1)" }] });
const elapsedDaysSchema = defineSchema((value) => isFiniteNumber(value) && value >= 0 ? { value } : { issues: [{ message: "elapsedDays must be finite and non-negative" }] });
const scheduledDaysSchema = defineSchema((value) => isFiniteNumber(value) && value >= 0 ? { value } : { issues: [{ message: "scheduledDays must be finite and non-negative" }] });

// src/schema/fractional-days.ts
const fractionalDaysConfigSchema = defineSchema((value) => {
	if (!isObject(value)) return { issues: [{ message: "Expected fractional days config" }] };
	const fractionalDays = value.fractionalDays === void 0 ? false : value.fractionalDays;
	if (typeof fractionalDays !== "boolean") return { issues: [{ message: "Expected fractionalDays to be a boolean" }] };
	return { value: { fractionalDays } };
});

// src/schema/iterable.ts
function createLazyIterable(keys, getValue) {
	return {
		map(callback) {
			return Array.from(this, (value) => callback(value));
		},
		[Symbol.iterator]() {
			let index = 0;
			const iterator = {
				next() {
					if (index >= keys.length) return {
						value: void 0,
						done: true
					};
					return {
						value: getValue(keys[index++]),
						done: false
					};
				},
				[Symbol.iterator]() {
					return iterator;
				}
			};
			return iterator;
		}
	};
}

// src/schema/middleware.ts
function runMiddlewares(handlers, context, terminal) {
	if (handlers.length === 0) {
		terminal(context);
		return;
	}
	let index = -1;
	const dispatch = (nextIndex) => {
		if (nextIndex <= index) throw new Error("Middleware next() called multiple times");
		index = nextIndex;
		if (nextIndex >= handlers.length) {
			terminal(context);
			return;
		}
		const handler = handlers[nextIndex];
		if (!handler) {
			dispatch(nextIndex + 1);
			return;
		}
		handler(context, () => dispatch(nextIndex + 1));
	};
	dispatch(0);
}

export { run as S, emptyRecordPrototype as _, desiredRetentionSchema as a, isObject as b, numberSchema as c, defineSchema as d, parse as f, assignObjectFields as g, assignEnumerableDataFields as h, dateSchema as i, scheduledDaysSchema as l, assert as m, createLazyIterable as n, elapsedDaysSchema as o, validateSync as p, fractionalDaysConfigSchema as r, emptyObjectSchema as s, runMiddlewares as t, SRSSchemaError as u, isFiniteNumber as v, noop as x, isFunction as y };
//# sourceMappingURL=schema-DqIdTp8W.js.map