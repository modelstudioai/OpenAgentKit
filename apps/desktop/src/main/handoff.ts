export interface Identity {
	memberId: string;
	sessionId: string;
}
export interface Receipt extends Identity {
	transaction: string;
}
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
	private resolve!: (value: Receipt | null) => void;
	readonly result = new Promise<Receipt | null>((resolve) => {
		this.resolve = resolve;
	});
	private expected?: Identity;
	private closed = false;
	constructor(readonly transaction: string) {}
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
