import { randomBytes } from "node:crypto";
import { KitError } from "@openagentkit/sdk/protocol";

const lifetimeMs = 150_000;
const maxRequests = 20;
const maxOutputTokens = 36_000;
const maxInputBytes = 8 * 1024 * 1024;

interface Grant {
	token: string;
	scope: string;
	recipient?: string;
	deadline: number;
	controller: AbortController;
	requests: number;
	outputTokens: number;
	inputBytes: number;
	busy: boolean;
	committed: boolean;
}

/** 每个服务进程只给一个待办发放一次规划预算。过期记录保留到待办关闭。 */
export class ComputerUseGrants {
	private readonly grants = new Map<string, Grant>();

	issue(key: string, scope: string, recipient?: string) {
		if (this.grants.has(key)) throw new KitError("conflict", "此桌面调用已有授权");
		if (this.grants.size >= 4096) throw new KitError("rate_limited", "桌面授权已达上限");
		const token = randomBytes(32).toString("hex");
		const deadline = Date.now() + lifetimeMs;
		this.grants.set(key, {
			token,
			scope,
			recipient,
			deadline,
			controller: new AbortController(),
			requests: 0,
			outputTokens: 0,
			inputBytes: 0,
			busy: false,
			committed: false,
		});
		return { token, expires_at: new Date(deadline).toISOString() };
	}

	private require(key: string, scope: string, token: string) {
		const grant = this.grants.get(key);
		if (
			!grant ||
			grant.scope !== scope ||
			grant.token !== token ||
			Date.now() >= grant.deadline ||
			grant.controller.signal.aborted
		)
			throw new KitError("confirmation_required", "桌面任务未批准或授权已过期");
		if (grant.committed) throw new KitError("conflict", "本次桌面写操作已获准执行，不能重试");
		if (grant.busy) throw new KitError("conflict", "Computer Use 正在规划");
		return grant;
	}

	commit(key: string, scope: string, token: string, recipient?: string) {
		const grant = this.require(key, scope, token);
		if (!recipient || grant.recipient !== recipient) throw new KitError("conflict", "当前私聊与批准的收件人不一致");
		grant.committed = true;
	}

	acquire(key: string, scope: string, token: string, request: Record<string, unknown>) {
		const grant = this.require(key, scope, token);
		const outputTokens = request.max_tokens;
		const inputBytes = Buffer.byteLength(JSON.stringify(request));
		if (
			typeof outputTokens !== "number" ||
			!Number.isSafeInteger(outputTokens) ||
			outputTokens < 1 ||
			grant.requests >= maxRequests ||
			grant.outputTokens + outputTokens > maxOutputTokens ||
			grant.inputBytes + inputBytes > maxInputBytes
		) {
			grant.controller.abort();
			throw new KitError("rate_limited", "本次桌面任务的规划预算已用尽");
		}
		grant.requests++;
		grant.outputTokens += outputTokens;
		grant.inputBytes += inputBytes;
		grant.busy = true;
		return {
			signal: AbortSignal.any([grant.controller.signal, AbortSignal.timeout(Math.max(1, grant.deadline - Date.now()))]),
			release: () => {
				grant.busy = false;
			},
		};
	}

	close(key: string) {
		this.grants.get(key)?.controller.abort();
		this.grants.delete(key);
	}

	revoke(key: string, token: string) {
		const grant = this.grants.get(key);
		if (grant?.token === token) grant.controller.abort();
	}

	revokeSession(subject: string, sessionId: string) {
		const prefix = `${JSON.stringify([subject, sessionId]).slice(0, -1)},`;
		for (const [key, grant] of this.grants) {
			if (key.startsWith(prefix)) grant.controller.abort();
		}
	}
}
