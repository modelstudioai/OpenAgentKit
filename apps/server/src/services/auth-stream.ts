import { KitError } from "@openagentkit/sdk/protocol";
import type { MemberSessionRecord } from "../store/member-sessions.ts";
import type { AuthStreamBinding, MemberAuthService } from "./member-auth.ts";

/** 成员令牌的过期和撤销会关闭流，管理端调试连接由调用方取消。 */
export async function createAuthStreamGuard(
	auth: MemberAuthService,
	session?: MemberSessionRecord,
): Promise<AuthStreamBinding> {
	if (session) return await auth.bindStream(session);
	return expiringAuthStream();
}

export function expiringAuthStream(expiresAt?: string, controller = new AbortController()): AuthStreamBinding {
	const expires = expiresAt ? Date.parse(expiresAt) : undefined;
	let timer: ReturnType<typeof setTimeout> | undefined;
	function expire() {
		if (expires === undefined) return;
		const remaining = expires - Date.now();
		if (remaining <= 0) controller.abort(new KitError("unauthorized", "登录已过期，请重新登录"));
		else {
			timer = setTimeout(expire, Math.min(remaining, 2_147_483_647));
			timer.unref();
		}
	}
	expire();
	return {
		signal: controller.signal,
		assertActive() {
			controller.signal.throwIfAborted();
			if (expires !== undefined && expires <= Date.now()) throw new KitError("unauthorized", "登录已过期，请重新登录");
		},
		close: () => clearTimeout(timer),
	};
}
