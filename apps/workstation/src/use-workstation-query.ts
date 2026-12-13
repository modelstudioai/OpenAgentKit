import { createQuery } from "@openagentkit/sdk/state";
import { useEffect, useMemo, useSyncExternalStore } from "react";

export function useWorkstationQuery<Result>(load: (signal: AbortSignal) => Promise<Result>, enabled = true) {
	const query = useMemo(() => createQuery(load), [load]);
	const state = useSyncExternalStore(query.subscribe, query.getSnapshot);
	useEffect(() => {
		if (enabled) void query.refresh();
		return query.dispose;
	}, [enabled, query]);
	return { ...state, reload: query.refresh };
}
