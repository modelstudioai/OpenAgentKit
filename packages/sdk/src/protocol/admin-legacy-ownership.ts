import { z } from "zod";
import { ApplyRequestSchema, PlanResponseSchema } from "./api.ts";
import { OidcSubjectSchema } from "./oidc.ts";

export const LegacyAdminOwnershipRequestSchema = z.strictObject({
	legacy_subject: z.string().regex(/^admin:(admin|auditor):[0-9a-f]{8}$/),
	keycloak_sub: OidcSubjectSchema.optional(),
	admin_id: z
		.string()
		.regex(/^member_[a-f0-9-]{36}$/)
		.optional(),
});
export type LegacyAdminOwnershipRequest = z.infer<typeof LegacyAdminOwnershipRequestSchema>;

export const LegacyAdminOwnershipApplySchema = LegacyAdminOwnershipRequestSchema.extend({
	...ApplyRequestSchema.shape,
	plan_id: z.string().regex(/^[0-9a-f]{64}-[0-9a-f]{32}$/),
	confirm_token: z.string().max(2048).optional(),
});
export type LegacyAdminOwnershipApply = z.infer<typeof LegacyAdminOwnershipApplySchema>;

export const LegacyAdminOwnershipViewSchema = z.object({
	legacy_subject: LegacyAdminOwnershipRequestSchema.shape.legacy_subject,
	admin_subject: z.string(),
	draft_ids: z.array(z.string()),
	operation_ids: z.array(z.string()),
	audit_count: z.int().nonnegative(),
});
export type LegacyAdminOwnershipView = z.infer<typeof LegacyAdminOwnershipViewSchema>;

export const LegacyAdminOwnershipPlanSchema = PlanResponseSchema.extend(LegacyAdminOwnershipViewSchema.shape);
export type LegacyAdminOwnershipPlan = z.infer<typeof LegacyAdminOwnershipPlanSchema>;
