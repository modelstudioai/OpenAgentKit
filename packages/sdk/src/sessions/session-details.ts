import { KitError, type MessageFileAssociation } from "../protocol/index.ts";
import type { KitClient } from "../providers/kit/client.ts";
import { createQuery } from "../state.ts";

function isTemporaryFailure(error: unknown) {
	if (!(error instanceof KitError)) return error instanceof TypeError;
	if (error.code === "unauthorized" || error.code === "forbidden" || error.code === "not_found") return false;
	return error.status === 408 || error.status === 429 || error.status >= 500;
}

/** Historical file associations are injected into the existing chat store, not a second message model. */
export function createSessionDetails(
	client: KitClient,
	sessionId: string | null,
	setMessageFiles?: (entries: MessageFileAssociation[] | null) => void,
) {
	let temporary = false;
	const query = createQuery(async (signal) => {
		try {
			return sessionId ? await client.session(sessionId, signal) : null;
		} catch (error) {
			if (!signal.aborted) temporary = isTemporaryFailure(error);
			throw error;
		}
	});
	// 再次刷新时通用查询先清空 error。保留失败类别，直到新读取成功才能恢复写入。
	type Failure = "temporary" | "other" | null;
	let snapshot = { ...query.getSnapshot(), readFailure: null as Failure };
	const unsubscribe = query.subscribe(() => {
		const state = query.getSnapshot();
		const readFailure = state.loading
			? snapshot.readFailure
			: state.error === null
				? null
				: temporary
					? "temporary"
					: "other";
		snapshot = { ...state, readFailure };
		const detail = state.data;
		if (detail !== undefined) setMessageFiles?.(detail?.message_files ?? []);
	});
	return {
		...query,
		getSnapshot: () => snapshot,
		dispose() {
			unsubscribe();
			query.dispose();
		},
	};
}
