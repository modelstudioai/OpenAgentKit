import type { GatewayLocalTools } from "../types.ts";

export type BuiltinPermission = "allow" | "ask";
export type ProtectedTools = {
	writeProtection: NonNullable<GatewayLocalTools["writeProtection"]>;
	permissions: ReadonlyMap<string, BuiltinPermission>;
};

const record = (value: unknown): value is Record<string, unknown> =>
	!!value && typeof value === "object" && !Array.isArray(value);

const present = (value: unknown) => value != null && !(Array.isArray(value) && value.length === 0);

/** 任何未核实的执行途径都不能纳入云写保护。空列表和 null 是未配置时的两种回显。 */
export function hasOtherExecutors(agent: Record<string, unknown>) {
	return ["mcp_servers", "skills", "multiagent", "managed_tool_config", "sub_agents", "functions"].some((key) =>
		present(agent[key]),
	);
}

/** 只承诺文件工具的受限子集。命令即使要求审批，也不能证明其中每次写入的目标。 */
export function protectedTools(permissions: ReadonlyMap<string, BuiltinPermission>): ProtectedTools | undefined {
	if (!permissions.size) return;
	let writes = false;
	for (const [name, permission] of permissions) {
		if (["read", "glob", "grep"].includes(name) && permission === "allow") continue;
		if ((name !== "write" && name !== "edit") || permission !== "ask") return;
		writes = true;
	}
	return { writeProtection: writes ? "approval" : "read_only", permissions };
}

/** 只识别显式列举的受限声明。普通发布仍沿用原有工具策略。 */
export function plannedProtection(agent: unknown): ProtectedTools | undefined {
	if (!record(agent) || hasOtherExecutors(agent) || !record(agent.tools)) return;
	const { builtin, default_permission = "allow", permissions = {}, mcp } = agent.tools;
	if (!Array.isArray(builtin) || !record(permissions) || present(mcp)) return;
	if (default_permission !== "allow" && default_permission !== "ask") return;
	// 与发布 SDK 的权限键匹配规则一致；避免把大小写不同的 write 覆盖当成缺省。
	const canonical = (name: string) => name.replace(/[^a-zA-Z0-9]/g, "").toLowerCase();
	const overrides = new Map(Object.entries(permissions).map(([key, value]) => [canonical(key), value]));
	const effective = new Map<string, BuiltinPermission>();
	for (const name of builtin) {
		if (typeof name !== "string") return;
		const key = canonical(name);
		if (effective.has(key)) return;
		const policy = overrides.get(key) ?? default_permission;
		if (policy !== "allow" && policy !== "ask") return;
		effective.set(key, policy);
	}
	return protectedTools(effective);
}
