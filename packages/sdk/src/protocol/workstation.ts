import { z } from "zod";
import { ProjectAgentCreateInputSchema } from "./project-agents.ts";
import { ResourceDraftViewSchema } from "./resource-drafts.ts";

export const WorkstationConnectionSchema = z.enum(["bailian", "demo", "setup"]);
export type WorkstationConnection = z.infer<typeof WorkstationConnectionSchema>;

export const WorkstationBootstrapSchema = z.object({ ticket: z.string().regex(/^[A-Za-z0-9_-]{43}$/) }).strict();
export const WorkstationStatusSchema = z.object({ connection: WorkstationConnectionSchema });

const agentFields = ProjectAgentCreateInputSchema.pick({ name: true, model: true, instructions: true }).extend({
	name: ProjectAgentCreateInputSchema.shape.name.refine((name) => name.length <= 60, "智能体名称最多 60 个字符"),
	remote_environment_id: z.string().trim().min(1).max(256).optional(),
});

export const WorkstationDraftInputSchema = agentFields
	.extend({
		base_revision: ProjectAgentCreateInputSchema.shape.base_revision,
	})
	.strict();
export type WorkstationDraftInput = z.infer<typeof WorkstationDraftInputSchema>;

export const WorkstationDraftSchema = ResourceDraftViewSchema.extend({
	name: z.string().optional(),
	base_revision: z.string().optional(),
	configuration: agentFields.optional(),
	catalog_slug: z.string().optional(),
});
export type WorkstationDraft = z.infer<typeof WorkstationDraftSchema>;

export const WorkstationEnvironmentsSchema = z.array(z.object({ environment_id: z.string(), name: z.string() }));
