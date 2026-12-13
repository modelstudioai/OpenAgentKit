export interface Identity {
	memberId: string;
	sessionId: string;
}
export interface Receipt extends Identity {
	transaction: string;
}
function field(value: unknown, limit = 256) {
	if (typeof value !== "string" || !value.trim() || value.length > limit) throw new Error("无效的首次登录信息");
	return value;
}

export function linkId(value: unknown) {
	if (value === undefined) return;
	const id = field(value);
	if (!/^[A-Za-z0-9._-]+$/.test(id)) throw new Error("无效的会话标识");
	return id;
}

// 只投影本次展示和提交必需的字段。state 必须和服务端的临时 HttpOnly Cookie 配对。
function onboarding(value: unknown) {
	if (!value || typeof value !== "object") throw new Error("无效的首次登录信息");
	const input = value as Record<string, unknown>;
	const data = input.profile as Record<string, unknown> | undefined;
	const expires_at = field(input.expires_at);
	if (!(Date.parse(expires_at) > Date.now())) throw new Error("首次登录已过期");
	const optional = (v: unknown) => (v === undefined || v === "" ? undefined : field(v, 1024));
	return {
		state: field(input.state),
		expires_at,
		previousSessionId: linkId(input.previousSessionId),
		profile: {
			subject: field(data?.subject, 1024),
			preferred_username: optional(data?.preferred_username),
			display_name: optional(data?.display_name),
			email: optional(data?.email),
		},
	};
}

type Result = Receipt | { transaction: string; onboarding: ReturnType<typeof onboarding> } | null;
export function identity(input: unknown): Identity {
	if (
		typeof input !== "object" ||
		!input ||
		!("memberId" in input) ||
		!("sessionId" in input) ||
		typeof input.memberId !== "string" ||
		typeof input.sessionId !== "string" ||
		!input.memberId.trim() ||
		!input.sessionId.trim() ||
		input.memberId.length > 256 ||
		input.sessionId.length > 256
	)
		throw new Error("无效的会话标识");
	return { memberId: input.memberId, sessionId: input.sessionId };
}

/** 一次性窗口交接。只保存公开标识，不读写凭据。 */
export class LoginHandoff {
	private resolve!: (value: Result) => void;
	readonly result = new Promise<Result>((resolve) => {
		this.resolve = resolve;
	});
	private expected?: Identity;
	private closed = false;
	constructor(
		readonly transaction: string,
		readonly linkSessionId?: string,
	) {}
	transfer(input: unknown) {
		if (this.closed || this.expected || this.linkSessionId) throw new Error("不能移交首次登录");
		this.resolve({ transaction: this.transaction, onboarding: onboarding(input) });
		this.closed = true;
	}
	offer(input: unknown) {
		if (this.closed || this.expected) throw new Error("登录结果已失效");
		this.expected = identity(input);
		this.resolve({ transaction: this.transaction, ...this.expected });
	}
	confirm(transaction: unknown, input: unknown) {
		if (this.closed || transaction !== this.transaction || !this.expected) return false;
		const actual = identity(input);
		this.closed = true;
		return actual.memberId === this.expected.memberId && actual.sessionId === this.expected.sessionId;
	}
	cancel() {
		this.closed = true;
		this.resolve(null);
	}
}
