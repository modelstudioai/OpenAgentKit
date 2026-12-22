import { createHash } from "node:crypto";
import {
	KitError,
	type MemberLoginRequest,
	MemberLoginRequestSchema,
	MemberPasswordSchema,
} from "@openagentkit/sdk/protocol";
import type { ServerConfig } from "../../config.ts";
import type { KitAccountType } from "../../entity/tables/kit-members.entity.ts";
import { hashPassword, verifyPassword } from "../../utils/passwords.ts";
import { createRateLimiter } from "../../utils/rate-limit.ts";
import { LoginPolicy } from "./login-policy.ts";
import type { MemberDirectoryService } from "./member-directory.ts";

const digest = (value: string) => createHash("sha256").update(value).digest("hex");

export class PasswordProvider {
	private readonly accountLimiter = createRateLimiter({ rps: 1 / 60, burst: 10 });
	private readonly globalLimiter = createRateLimiter({ rps: 5, burst: 50 });
	private checkingPasswords = 0;
	constructor(
		private readonly config: ServerConfig,
		private readonly members: MemberDirectoryService,
	) {}
	async newPassword(username: string, password: string, subject: string) {
		LoginPolicy.member.requirePassword(this.config);
		if (!MemberPasswordSchema.safeParse(password).success || password.toLowerCase().includes(username.toLowerCase()))
			throw new KitError("invalid_request", "密码不符合要求或包含用户名");
		return this.withPasswordLimit(digest(`password:${subject}`), () => hashPassword(password));
	}

	private async withPasswordLimit<T>(key: string, work: () => Promise<T>) {
		const global = this.globalLimiter.take("login");
		if (!global.ok) PasswordProvider.failLimited(global.retryAfterSeconds);
		const limit = this.accountLimiter.take(key);
		if (!limit.ok) PasswordProvider.failLimited(limit.retryAfterSeconds);
		// 未鉴权入口不能无限排队消耗 scrypt 线程池和内存，派生与验证共用并发上限。
		if (this.checkingPasswords >= 4) PasswordProvider.failLimited(1);
		this.checkingPasswords++;
		try {
			return await work();
		} finally {
			this.checkingPasswords--;
		}
	}

	async verifyCredentials(input: MemberLoginRequest, type: KitAccountType = "member") {
		LoginPolicy[type].requirePassword(this.config);
		const parsed = MemberLoginRequestSchema.safeParse(input);
		if (!parsed.success) throw new KitError("invalid_request", "请输入有效的用户名和密码");
		const { username, password } = parsed.data;
		const key = digest(`${type}:${username}`);
		const { credential, valid } = await this.withPasswordLimit(key, async () => {
			const credential = await this.members.findCredentials(username, type);
			return { credential, valid: await verifyPassword(password, credential?.passwordHash) };
		});
		if (!valid || !credential || credential.member.status !== "active") {
			throw new KitError("unauthorized", "用户名或密码错误", {
				messageKey: "serverErrors.invalidCredentials",
			});
		}
		// 仅归还本次成功验证预占的一次尝试，不清空并发失败记录或全局上限。
		this.accountLimiter.refund(key);
		return { member: credential.member, version: credential.version };
	}

	static failLimited(seconds: number): never {
		throw new KitError("rate_limited", "登录尝试过于频繁，请稍后重试", {
			retryable: true,
			details: { retry_after: seconds },
		});
	}
}
