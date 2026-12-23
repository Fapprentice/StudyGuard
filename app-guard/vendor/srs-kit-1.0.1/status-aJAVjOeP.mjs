import { d as defineSchema } from "./schema-DqIdTp8W.mjs";

// src/primitives/status.ts
const scheduleStatuses = Object.freeze([
	"new",
	"learning",
	"review"
]);
const scheduleStatusSchema = defineSchema((value) => value === "new" || value === "learning" || value === "review" ? { value } : { issues: [{ message: "Expected schedule status" }] });

export { scheduleStatuses as n, scheduleStatusSchema as t };
//# sourceMappingURL=status-aJAVjOeP.js.map