import { z } from "zod";

export const AgentPermissionSchema = z.enum(["read", "use"]);
export type AgentPermission = z.infer<typeof AgentPermissionSchema>;

export const AgentAccessModeSchema = z.enum(["prepare", "enforced"]);
export type AgentAccessMode = z.infer<typeof AgentAccessModeSchema>;

export const AgentAccessQuerySchema = z.object({
	search: z.string().trim().max(100).optional(),
	unlinked_only: z.enum(["true", "false"]).optional(),
	limit: z.coerce.number().int().min(1).max(100).default(30),
	offset: z.coerce.number().int().min(0).max(1_000_000).default(0),
});
export type AgentAccessQuery = z.infer<typeof AgentAccessQuerySchema>;

export const AgentAccessEntrySchema = z.object({
	catalog_entry_id: z.string(),
	display_name: z.string(),
	slug: z.string(),
	status: z.enum(["listed", "unlisted", "deleted"]),
});
export type AgentAccessEntry = z.infer<typeof AgentAccessEntrySchema>;

export const AgentAccessPageSchema = z.object({
	data: z.array(AgentAccessEntrySchema),
	total: z.number().int().nonnegative(),
	mode: AgentAccessModeSchema,
});

export const AgentAccessDetailsSchema = z.object({
	entry: AgentAccessEntrySchema,
	access_revision: z.number().int().nonnegative(),
	member_grants: z.array(
		z.object({
			member_id: z.string(),
			display_name: z.string(),
			username: z.string(),
			permission: AgentPermissionSchema,
		}),
	),
	group_grants: z.array(z.object({ group_id: z.string(), name: z.string(), permission: AgentPermissionSchema })),
});
export type AgentAccessDetails = z.infer<typeof AgentAccessDetailsSchema>;

const AgentAccessChangeSchema = z.object({
	principal_type: z.enum(["member", "group"]),
	principal_id: z.string().min(1).max(128),
	permission: AgentPermissionSchema.nullable(),
});
export type AgentAccessChange = z.infer<typeof AgentAccessChangeSchema>;

export const AgentAccessPatchSchema = z
	.object({
		base_revision: z.number().int().nonnegative(),
		changes: z.array(AgentAccessChangeSchema).min(1),
	})
	.refine(
		({ changes }) =>
			new Set(changes.map(({ principal_type, principal_id }) => JSON.stringify([principal_type, principal_id])))
				.size === changes.length,
		{ message: "同一次保存中每个授权主体只允许出现一次", path: ["changes"] },
	);
export type AgentAccessPatch = z.infer<typeof AgentAccessPatchSchema>;
