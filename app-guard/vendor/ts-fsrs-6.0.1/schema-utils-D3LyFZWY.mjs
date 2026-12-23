// src/help.ts
function clamp(value, min, max) {
	return Math.min(Math.max(value, min), max);
}
function roundTo(num, decimals) {
	const factor = 10 ** decimals;
	return Math.round(num * factor) / factor;
}

// src/kit/schema-utils.ts
function isObject(value) {
	return typeof value === "object" && value !== null;
}
function isNumberArray(value) {
	if (!Array.isArray(value)) return false;
	for (const item of value) if (typeof item !== "number" || !Number.isFinite(item)) return false;
	return true;
}

export { roundTo as i, isObject as n, clamp as r, isNumberArray as t };