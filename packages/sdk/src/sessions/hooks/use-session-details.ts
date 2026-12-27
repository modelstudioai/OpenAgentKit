import { useCallback, useLayoutEffect, useMemo, useRef } from "react";
import { useLifecycle, useSnapshot } from "../../hooks/shared.ts";
import type { MessageFileAssociation, SessionDetail } from "../../protocol/index.ts";
import type { KitClient } from "../../providers/kit/client.ts";
import { useResolvedClient } from "../../providers/kit/react/use-resolved-client.ts";
import { createSessionDetails } from "../session-details.ts";

export function useSessionDetails(options: {
	client?: KitClient;
	sessionId: string | null;
	setMessageFiles?: (entries: MessageFileAssociation[] | null) => void;
}) {
	const client = useResolvedClient(options.client);
	const target = useMemo(() => ({ client, sessionId: options.sessionId }), [client, options.sessionId]);
	const callback = useRef({ target, apply: options.setMessageFiles });
	useLayoutEffect(() => {
		callback.current = { target, apply: options.setMessageFiles };
	});
	const controller = useMemo(
		() =>
			createSessionDetails(target.client, target.sessionId, (entries) => {
				// 内联回调只更新绑定；旧目标的迟到通知不能写入当前会话。
				const current = callback.current;
				if (current.target === target) current.apply?.(entries);
			}),
		[target],
	);
	const start = useCallback(() => {
		if (client.supports("session")) void controller.refresh();
	}, [client, controller]);
	useLifecycle(controller, start);
	const reload = useMemo(() => {
		// 写后核对由本次或更新一代的成功读取完成。聚焦刷新取代在途请求时保留核对回调。
		let verify: ((value: SessionDetail) => void) | undefined;
		let revision = 0;
		return async (options?: { onVerified?: (value: SessionDetail) => void }) => {
			const current = ++revision;
			if (options?.onVerified) verify = options.onVerified;
			const value = await controller.refresh();
			if (current === revision && value && value.session_id === target.sessionId) {
				const notify = verify;
				verify = undefined;
				notify?.(value);
			}
			return value;
		};
	}, [controller, target]);
	return { ...useSnapshot(controller), reload };
}
