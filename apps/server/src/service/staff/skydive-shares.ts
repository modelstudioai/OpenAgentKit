import { randomUUID } from "node:crypto";
import { KitError } from "@openagentkit/sdk/protocol";

const shareLifetime = 30_000;
type Share = { session: string; channel: string; expires: number; timer: NodeJS.Timeout };

/** 每位成员只有一个当前共享目标。这里只记录临时引导状态，不控制桌面权限。 */
export class SkydiveShares {
	private readonly byOwner = new Map<string, Share>();

	active(owner: string, session: string) {
		const share = this.byOwner.get(owner);
		return share?.session === session && share.expires > Date.now();
	}

	open(owner: string, session: string) {
		const channel = randomUUID();
		this.keepAlive(owner, session, channel);
		return { channel };
	}

	renew(owner: string, session: string, channel: string) {
		if (!this.active(owner, session) || this.byOwner.get(owner)?.channel !== channel)
			throw new KitError("conflict", "共享已结束，请重新选择画面");
		this.keepAlive(owner, session, channel);
	}

	close(owner: string, session: string, channel: string) {
		const share = this.byOwner.get(owner);
		if (share?.session !== session || share.channel !== channel) return;
		clearTimeout(share.timer);
		this.byOwner.delete(owner);
	}

	clear() {
		for (const share of this.byOwner.values()) clearTimeout(share.timer);
		this.byOwner.clear();
	}

	private keepAlive(owner: string, session: string, channel: string) {
		clearTimeout(this.byOwner.get(owner)?.timer);
		const timer = setTimeout(() => this.close(owner, session, channel), shareLifetime);
		timer.unref();
		this.byOwner.set(owner, { session, channel, expires: Date.now() + shareLifetime, timer });
	}
}
