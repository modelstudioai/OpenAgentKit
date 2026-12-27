import type { KitClient } from "@openagentkit/sdk/providers/kit";
import { useEffect, useLayoutEffect, useState } from "react";
import type { Collaboration } from "./use-steer";

type ShareStatus = "starting" | "active" | "failed";

/** 仅同步宿主已共享的事实，不上报选中的窗口名称。服务端在失联 30 秒后回收。 */
function trackSharing(client: KitClient, session: string, update: (status: ShareStatus) => void) {
	let stopped = false;
	let channel: string | undefined;
	let timer: ReturnType<typeof setTimeout> | undefined;
	const close = (id: string) => void client.skydive(session, { op: "share_close", channel: id }).catch(() => {});
	async function open() {
		const result = await client.skydive(session, { op: "share_open" });
		if (!result.channel) throw Error();
		// 用户可能在开通回执抵达前结束协作，迟到的通道只允许关闭。
		if (stopped) return close(result.channel);
		channel = result.channel;
	}
	async function sync() {
		try {
			if (channel) await client.skydive(session, { op: "share_renew", channel });
			else await open();
			if (stopped) return;
			update("active");
			timer = setTimeout(sync, 10_000);
		} catch {
			if (!stopped) update("failed");
		}
	}
	void sync();
	return () => {
		stopped = true;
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
	const [screen, setScreen] = useState<ShareStatus>("starting");
	useEffect(() => {
		if (sharing) return trackSharing(client, session, setScreen);
		setScreen("starting");
	}, [client, session, sharing]);
	const ready = voiceReady || (sharing && screen === "active");
	const state = ready ? "active" : sharing ? "starting" : "inactive";
	useLayoutEffect(() => {
		onCollaboration(state);
		return () => onCollaboration("inactive");
	}, [state, onCollaboration]);
	return sharing && !voiceReady && screen === "failed";
}
