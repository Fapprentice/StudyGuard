import { d as defineSchema } from "./schema-DqIdTp8W.mjs";

// src/primitives/rating.ts
const Rating = Object.freeze({
	Manual: 0,
	Again: 1,
	Hard: 2,
	Good: 3,
	Easy: 4
});
const ratings = Object.freeze([
	Rating.Manual,
	Rating.Again,
	Rating.Hard,
	Rating.Good,
	Rating.Easy
]);
const grades = Object.freeze([
	Rating.Again,
	Rating.Hard,
	Rating.Good,
	Rating.Easy
]);
const ratingSchema = defineSchema((value) => value === Rating.Manual || value === Rating.Again || value === Rating.Hard || value === Rating.Good || value === Rating.Easy ? { value } : { issues: [{ message: "Expected rating" }] });
const gradeSchema = defineSchema((value) => value === Rating.Again || value === Rating.Hard || value === Rating.Good || value === Rating.Easy ? { value } : { issues: [{ message: "Expected grade" }] });

// src/primitives/state.ts
const State = Object.freeze({
	New: 0,
	Learning: 1,
	Review: 2,
	Relearning: 3
});
const states = Object.freeze([
	State.New,
	State.Learning,
	State.Review,
	State.Relearning
]);
const stateSchema = defineSchema((value) => value === State.New || value === State.Learning || value === State.Review || value === State.Relearning ? { value } : { issues: [{ message: "Expected state" }] });

export { gradeSchema as a, ratings as c, Rating as i, stateSchema as n, grades as o, states as r, ratingSchema as s, State as t };
//# sourceMappingURL=state-NPwq38gs.js.map