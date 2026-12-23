import { i as Rating, t as State } from "./state-NPwq38gs.mjs";
import { b as isObject, d as defineSchema } from "./schema-DqIdTp8W.mjs";

// src/middleware/middleware.ts
function defineMiddleware(definition) {
	return definition;
}

// src/middleware/stats/schema.ts
const statsConfigSchema = defineSchema((value) => {
	if (!isObject(value)) return { issues: [{ message: "Expected stats config object" }] };
	const { clearStatsOnForget } = value;
	if (clearStatsOnForget === void 0) return { value: { clearStatsOnForget: true } };
	if (typeof clearStatsOnForget !== "boolean") return { issues: [{ message: "Expected boolean clearStatsOnForget" }] };
	return { value: { clearStatsOnForget } };
});
const statsFieldsSchema = defineSchema((value) => {
	if (!isObject(value)) return { issues: [{ message: "Expected stats object" }] };
	const { reps, lapses } = value;
	if (typeof reps !== "number" || !Number.isSafeInteger(reps) || reps < 0) return { issues: [{ message: "Expected non-negative integer reps" }] };
	if (typeof lapses !== "number" || !Number.isSafeInteger(lapses) || lapses < 0) return { issues: [{ message: "Expected non-negative integer lapses" }] };
	return { value: {
		reps,
		lapses
	} };
});

// src/middleware/stats/middleware.ts
const schedulerStatsMiddleware = defineMiddleware({
	name: Symbol("srs-kit.stats"),
	schema: {
		config: statsConfigSchema,
		card: statsFieldsSchema
	},
	defaultValue: { card(ctx) {
		if (ctx.operation === "forget" && ctx.config.clearStatsOnForget === false) {
			const card = ctx.input;
			return {
				reps: card.reps,
				lapses: card.lapses
			};
		}
		return {
			reps: 0,
			lapses: 0
		};
	} },
	handlers: {
		review(ctx, next) {
			next();
			const card = ctx.input.card;
			const previousState = card.state;
			const previousLapses = card.lapses;
			const isLapse = ctx.input.grade === Rating.Again && previousState === State.Review;
			ctx.result.card.reps = card.reps + 1;
			ctx.result.card.lapses = isLapse ? previousLapses + 1 : previousLapses;
		},
		rollback(ctx, next) {
			next();
			const card = ctx.input.card;
			const revlog = ctx.input.revlog;
			const isLapse = revlog.rating === Rating.Again && revlog.state === State.Review;
			ctx.result.card.reps = Math.max(0, card.reps - 1);
			ctx.result.card.lapses = Math.max(0, card.lapses - (isLapse ? 1 : 0));
		}
	}
});

export { defineMiddleware as i, statsConfigSchema as n, statsFieldsSchema as r, schedulerStatsMiddleware as t };
//# sourceMappingURL=middleware-DRu8gnqy.js.map