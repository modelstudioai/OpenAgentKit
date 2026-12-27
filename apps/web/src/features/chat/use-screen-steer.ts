import type { KitClient } from "@openagentkit/sdk/providers/kit";
import { useEffect, useLayoutEffect, useMemo, useState } from "react";
import type { Collaboration } from "./use-steer";

type ShareStatus = "starting" | "active" | "failed";

/** 仅同步宿主已共享的事实，不上报选中的窗口名称。服务端在失联 30 秒后回收。 */
function trackSharing(client: KitClient, session: string, update: (status: ShareStatus) => void) {
	const controller = new AbortController();
	const { signal } = controller;
	let channel: string | undefined;
	let timer: ReturnType<typeof setTimeout> | undefined;
	const close = (id: string) => void client.skydive(session, { op: "share_close", channel: id }).catch(() => {});
	async function open() {
		const result = await client.skydive(session, { op: "share_open", defer_activation: true }, signal);
		if (!result.channel) throw Error();
		// 用户可能在开通回执抵达前结束协作，迟到的通道只允许关闭。
		if (signal.aborted) return close(result.channel);
		channel = result.channel;
	}
	async function sync() {
		try {
			if (!channel) await open();
			if (signal.aborted || !channel) return;
			// 收到通道后再确认共享。此时即使确认回执迟到，退出也能按通道注销。
			await client.skydive(session, { op: "share_renew", channel }, signal);
			if (signal.aborted) return;
			update("active");
			timer = setTimeout(sync, 10_000);
		} catch {
			if (!signal.aborted) update("failed");
		}
	}
	void sync();
	return () => {
		controller.abort();
		clearTimeout(timer);
		if (channel) close(channel);
	};
}

export function useSkydiveSteer(
	client: KitClient,
	session: string,
	sharing: boolean,
	voiceReady: boolean,
	onCollaboration: (state: Collaboration) => void,
) {
	const [retry, setRetry] = useState(0);
	const lease = useMemo(() => ({ client, session, sharing, retry }), [client, session, sharing, retry]);
	const [result, setResult] = useState<{ lease: typeof lease; status: ShareStatus }>();
	useEffect(() => {
		if (!lease.sharing) return;
		return trackSharing(lease.client, lease.session, (status) => setResult({ lease, status }));
	}, [lease]);
	const screen = result?.lease === lease ? result.status : "starting";
	const shareReady = sharing && screen === "active";
	const shareFailed = sharing && screen === "failed";
	const state = voiceReady ? "active" : sharing ? screen : "inactive";
	useLayoutEffect(() => {
		onCollaboration(state);
		return () => onCollaboration("inactive");
	}, [state, onCollaboration]);
	return {
		shareReady,
		shareFailed,
		retryShare: () => {
			if (shareFailed) setRetry((n) => n + 1);
		},
	};
}
