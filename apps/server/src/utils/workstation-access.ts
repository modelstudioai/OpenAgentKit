import { randomBytes, timingSafeEqual } from "node:crypto";
import { KitError, type WorkstationConnection } from "@openagentkit/sdk/protocol";

export const WORKSTATION_OWNER = "workstation:owner";
export const WORKSTATION_BOOTSTRAP_PATH = "/api/personal/bootstrap";
export const WORKSTATION_STATUS_PATH = "/api/personal/status";
const COOKIE = "kit_workstation";

function matches(value: string | undefined, secret: string) {
	if (!value || !/^[A-Za-z0-9_-]{43}$/.test(value)) return false;
	return timingSafeEqual(Buffer.from(value), Buffer.from(secret));
}

/** 启动凭据仅能交换一次。会话凭据随本机 Server 进程退出而作废。 */
export class WorkstationAccess {
	private ticket = randomBytes(32).toString("base64url");
	private readonly expiresAt = Date.now() + 5 * 60_000;
	private readonly session = randomBytes(32).toString("base64url");

	constructor(
		readonly origin: string,
		readonly connection: WorkstationConnection,
	) {}

	requireOrigin(host: string | undefined, origin: string | undefined, write: boolean) {
		if (host !== new URL(this.origin).host || ((origin || write) && origin !== this.origin)) {
			throw new KitError("forbidden", "工作台仅接受本机启动地址的请求");
		}
	}

	launchUrl() {
		const url = new URL(this.origin);
		url.hash = `ticket=${this.ticket}`;
		return url.href;
	}

	exchange(ticket: string) {
		if (!this.ticket || Date.now() >= this.expiresAt || !matches(ticket, this.ticket)) {
			throw new KitError("unauthorized", "工作台启动链接已使用或过期，请重新运行 pa");
		}
		this.ticket = "";
		return `${COOKIE}=${this.session}; Path=/api; HttpOnly; SameSite=Strict`;
	}

	requireSession(header: string | undefined) {
		const session = header
			?.split(";")
			.map((part) => part.trim())
			.find((part) => part.startsWith(`${COOKIE}=`));
		if (!matches(session?.slice(COOKIE.length + 1), this.session)) {
			throw new KitError("unauthorized", "请通过 pa 输出的启动链接打开工作台");
		}
	}
}
