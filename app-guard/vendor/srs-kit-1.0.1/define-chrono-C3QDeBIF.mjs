import { d as defineSchema } from "./schema-DqIdTp8W.mjs";

// src/chrono/define-chrono.ts
function defineChronoTimeNormalizer(validate) {
	return defineSchema(validate);
}
function resolveChronoTimeNormalizer(normalize) {
	if (typeof normalize === "function") return defineChronoTimeNormalizer(normalize);
	return normalize;
}
function defineChrono(definition) {
	return {
		schema: {
			time: definition.schema.time,
			...definition.schema.config ? { config: definition.schema.config } : {},
			...definition.schema.card ? { card: definition.schema.card } : {},
			...definition.schema.revlog ? { revlog: definition.schema.revlog } : {}
		},
		normalize: resolveChronoTimeNormalizer(definition.normalize),
		defaultValue: definition.defaultValue ?? {},
		create: definition.create
	};
}

export { defineChronoTimeNormalizer as n, defineChrono as t };
//# sourceMappingURL=define-chrono-C3QDeBIF.js.map