import { z } from "zod";

export const McpTrainingModelSchema = z.enum(["qwen3-4b-instruct-2507", "qwen3-8b"]);
export const McpTrainingDraftSchema = z.strictObject({
	model: McpTrainingModelSchema,
	trainingFile: z.string().min(1).max(128),
	validationFile: z.string().min(1).max(128).optional(),
	hyper: z.record(z.string().max(40), z.string().max(64)),
	demo: z.boolean(),
});
export type McpTrainingDraft = z.infer<typeof McpTrainingDraftSchema>;

export const McpTrainingPlanSchema = z.object({
	planId: z.string(),
	confirmToken: z.string(),
	workspaceId: z.string(),
	payload: z.record(z.string(), z.unknown()),
	demo: z.boolean(),
});
export type McpTrainingPlan = z.infer<typeof McpTrainingPlanSchema>;
