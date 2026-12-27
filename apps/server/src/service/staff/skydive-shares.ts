import { randomUUID } from "node:crypto";
import { KitError, type SkydiveResult } from "@openagentkit/sdk/protocol";

const shareLifetime = 30_000;
type Share = { session: string; channel: string; confirmed: boolean; expires: number; timer: NodeJS.Timeout };

/** 每位成员只有一个当前共享目标。这里只记录临时引导状态，不控制桌面权限。 */
export class SkydiveShares {
	private readonly byOwner = new Map<string, Share>();
	private readonly pending = { share_open: new Map<string, symbol>(), open: new Map<string, symbol>() };

	/** 同一成员的语音、共享各自按到达顺序开通。过期或已取消的请求不能替换现有通道。 */
	async openLatest(
		owner: string,
		kind: keyof SkydiveShares["pending"],
		authorize: () => Promise<unknown>,
		start: () => SkydiveResult | Promise<SkydiveResult>,
		signal?: AbortSignal,
	) {
		const opening = this.pending[kind];
		const attempt = Symbol();
		opening.set(owner, attempt);
		try {
			await authorize();
			if (opening.get(owner) !== attempt || signal?.aborted)
				throw new KitError("conflict", "实时协作请求已失效，请核对当前会话");
			return start();
		} finally {
			if (opening.get(owner) === attempt) opening.delete(owner);
		}
	}

	active(owner: string, session: string) {
		const share = this.byOwner.get(owner);
		return share?.session === session && share.confirmed && share.expires > Date.now();
	}

	open(owner: string, session: string, deferActivation = false) {
		const channel = randomUUID();
		// 被取消的 HTTP 请求可能收不到通道 ID。未确认的通道不能作为临时引导授权。
		this.keepAlive(owner, session, channel, !deferActivation);
		return { channel };
	}

	renew(owner: string, session: string, channel: string) {
		const share = this.byOwner.get(owner);
		if (share?.session !== session || share.channel !== channel || share.expires <= Date.now())
			throw new KitError("conflict", "共享已结束，请重新选择画面");
		this.keepAlive(owner, session, channel, true);
	}

	close(owner: string, session: string, channel: string) {
		const share = this.byOwner.get(owner);
		if (share?.session !== session || share.channel !== channel) return;
		clearTimeout(share.timer);
		this.byOwner.delete(owner);
	}

	clear() {
		this.pending.open.clear();
		this.pending.share_open.clear();
		for (const share of this.byOwner.values()) clearTimeout(share.timer);
		this.byOwner.clear();
	}

	private keepAlive(owner: string, session: string, channel: string, confirmed: boolean) {
		clearTimeout(this.byOwner.get(owner)?.timer);
		const timer = setTimeout(() => this.close(owner, session, channel), shareLifetime);
		timer.unref();
		this.byOwner.set(owner, { session, channel, confirmed, expires: Date.now() + shareLifetime, timer });
	}
}
