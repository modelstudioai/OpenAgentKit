import type { SessionDetail } from "@openagentkit/sdk/protocol";
import type { KitClient } from "@openagentkit/sdk/providers/kit";
import { useCallback, useLayoutEffect, useRef, useState } from "react";

export type Collaboration = "inactive" | "starting" | "active" | "failed";

/** 只持久化手动选择，协作结束后直接使用会话详情里的原值。 */
export function useSteer(
	client: KitClient,
	id: string | null,
	detail: SessionDetail | null,
	reload: () => Promise<SessionDetail | null | undefined>,
	onFailure: () => void,
) {
	const [collaboration, setCollaboration] = useState<{ id: string; state: Collaboration }>();
	const onCollaboration = useCallback(
		(state: Collaboration) => {
			if (id) setCollaboration(state === "inactive" ? undefined : { id, state });
		},
		[id],
	);
	const saving = useRef<AbortController | null>(null);
	const [pending, setPending] = useState(false);
	useLayoutEffect(() => {
		setPending(false);
		if (!id || !client.supports("setSessionSteer")) return;
		return () => {
			saving.current?.abort();
			saving.current = null;
		};
	}, [client, id]);
	const state = collaboration?.id === id ? collaboration.state : "inactive";
	const forced = state !== "inactive";
	const manual = detail?.session_id === id && detail.text_steer_enabled === true;
	async function onChange(enabled: boolean) {
		if (!id || forced || saving.current) return;
		const request = new AbortController();
		saving.current = request;
		setPending(true);
		try {
			const result = await client.setSessionSteer(id, enabled, request.signal);
			if (result.session_id !== id || result.text_steer_enabled !== enabled) throw Error();
		} catch {
			if (!request.signal.aborted) onFailure();
		}
		// 详情查询自行处理错误。回执丢失时只回读，不重放修改。
		if (!request.signal.aborted) await reload();
		if (saving.current === request) {
			saving.current = null;
			setPending(false);
		}
	}
	const steer =
		id && client.supports("setSessionSteer")
			? {
					enabled: manual || forced,
					forced,
					pending: pending || (!manual && state === "starting"),
					unavailable: !manual && state === "failed",
					onChange,
				}
			: undefined;
	return { steer, onCollaboration };
}
