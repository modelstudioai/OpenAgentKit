export type ReplicaAlignResult =
	| { kind: "aligned"; empty: true }
	| { kind: "aligned"; empty: false; revision: string }
	| { kind: "unsettled" }
	| { kind: "mismatch" };

/** 打开历史和会话消息正文补同步定时任务共用：只比较云上末条、本地编号和副本校验值。 */
export async function inspectReplicaAlignment(input: {
	sessionId: string;
	tail: { id: string; settled: boolean } | null;
	savedEventId: string | null | undefined;
	savedEpoch: string | null | undefined;
	messages: {
		page(sessionId: string, limit: number): Promise<unknown[]>;
		matchesReplica(sessionId: string, expected?: string): Promise<boolean>;
	};
}): Promise<ReplicaAlignResult> {
	if (!input.tail) {
		if (input.savedEventId !== "" || (await input.messages.page(input.sessionId, 1)).length !== 0) {
			return { kind: "mismatch" };
		}
		return { kind: "aligned", empty: true };
	}
	if (!input.tail.settled || !input.tail.id || input.tail.id.startsWith("kit.noid.")) return { kind: "unsettled" };
	if (input.savedEventId !== input.tail.id) return { kind: "mismatch" };
	if (!input.savedEpoch || !(await input.messages.matchesReplica(input.sessionId, input.savedEpoch))) {
		return { kind: "mismatch" };
	}
	return { kind: "aligned", empty: false, revision: input.savedEpoch };
}
