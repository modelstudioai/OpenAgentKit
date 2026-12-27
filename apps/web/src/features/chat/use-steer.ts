import type { SessionDetail } from "@openagentkit/sdk/protocol";
import type { KitClient } from "@openagentkit/sdk/providers/kit";
import { useCallback, useLayoutEffect, useRef, useState } from "react";

export type Collaboration = "inactive" | "starting" | "active" | "failed";

async function savePreference(client: KitClient, id: string, enabled: boolean, signal: AbortSignal) {
	try {
		const result = await client.setSessionSteer(id, enabled, signal);
		return result.session_id === id && result.text_steer_enabled === enabled;
	} catch {
		return false;
	}
}

/** 只持久化手动选择，协作结束后直接使用会话详情里的原值。 */
export function useSteer(
	client: KitClient,
	id: string | null,
	detail: SessionDetail | null,
	reload: () => Promise<SessionDetail | null | undefined>,
	onFailure: () => void,
	connected = true,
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
	const [unverified, setUnverified] = useState<SessionDetail | null>();
	useLayoutEffect(() => {
		setPending(false);
		setUnverified(undefined);
		if (!id || !client.supports("setSessionSteer")) return;
		return () => {
			saving.current?.abort();
			saving.current = null;
		};
	}, [client, id]);
	const state = collaboration?.id === id ? collaboration.state : "inactive";
	const forced = state !== "inactive";
	const manual = detail?.session_id === id && detail.text_steer_enabled === true;
	const blocked = !connected || forced || unverified === detail;
	async function onChange(enabled: boolean) {
		if (!id || blocked || saving.current) return;
		const request = new AbortController();
		saving.current = request;
		setPending(true);
		const saved = await savePreference(client, id, enabled, request.signal);
		// SSE 暂断不代表会话已切换。回执丢失时也只回读，不能自动重放 PATCH。
		if (request.signal.aborted) return;
		const fresh = await reload().catch(() => undefined);
		if (saving.current !== request) return;
		saving.current = null;
		// 详情请求可能被聚焦刷新替代。收到新快照前不能沿用旧偏好决定 Enter 的行为。
		setUnverified(fresh?.session_id === id ? undefined : detail);
		setPending(false);
		if (!saved || fresh?.session_id !== id || !!fresh.text_steer_enabled !== enabled) onFailure();
	}
	const steer =
		id && client.supports("setSessionSteer")
			? {
					enabled: manual || forced,
					forced,
					pending: !connected || pending || unverified === detail || (!manual && state === "starting"),
					unavailable: !manual && state === "failed",
					onChange,
				}
			: undefined;
	return { steer, onCollaboration };
}
