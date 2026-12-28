import { randomUUID } from "node:crypto";
import { type Action, failure, LocalError, type Result, type Tool } from "./tools.js";

export interface Binding {
	bindingId: string;
	sessionId: string;
	automatic: boolean;
	actions: ReadonlyMap<string, Action>;
}

export function bindTools(
	catalog: Pick<ReadonlyMap<string, Tool>, "get">,
	{ sessionId, ids, automatic }: { sessionId: string; ids: readonly string[]; automatic: boolean },
) {
	const actions = new Map<string, Action>();
	for (const id of ids) {
		const tool = catalog.get(id);
		if (!tool) throw new LocalError("本机工具已变化，请重新连接。");
		for (const action of tool.actions) actions.set(action.spec.name, action);
	}
	const binding: Binding = { bindingId: randomUUID(), sessionId, actions, automatic };
	const selected = [...actions.values()];
	return {
		binding,
		summary: {
			bindingId: binding.bindingId,
			inferredWriteProtection: true,
			tools: selected.map((action) => action.spec),
			confirm: selected.filter((action) => action.confirmation).map((action) => action.spec.name),
		},
	};
}

export function authorizeAction(
	binding: Binding | undefined,
	sessionId: string,
	name: string,
	approved: boolean,
): Action | Result {
	const action = binding?.actions.get(name);
	if (!binding || sessionId !== binding.sessionId || !action) return failure("该会话未授权此工具。");
	if (action.confirmation && !binding.automatic && !approved) return failure("本次操作需要用户确认。");
	return action;
}
