import { KitError } from "@openagentkit/sdk/protocol";

export interface AuthStreamBinding {
	signal: AbortSignal;
	assertActive(): void | Promise<void>;
	close(): void;
}

export function expiringAuthStream(
	expiresAt?: string,
	controller: AbortController = new AbortController(),
): AuthStreamBinding {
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

/** 空闲连接定期复核。每次读取最新期限，使前台续期和跨实例撤销生效。 */
export async function watchSessionStream(
	streams: Map<string, Set<AbortController>>,
	tokenHash: string,
	readExpiresAt: () => Promise<string>,
	unauthorized: () => KitError,
): Promise<AuthStreamBinding> {
	const controller = new AbortController();
	const owned = streams.get(tokenHash) ?? new Set<AbortController>();
	owned.add(controller);
	streams.set(tokenHash, owned);
	let closed = false;
	let timer: ReturnType<typeof setTimeout>;
	const check = async () => {
		controller.signal.throwIfAborted();
		const expiresAt = await readExpiresAt();
		controller.signal.throwIfAborted();
		return expiresAt;
	};
	const schedule = (expiresAt: string) => {
		if (closed || controller.signal.aborted) return;
		timer = setTimeout(
			() => {
				void check().then(schedule, () => controller.abort(unauthorized()));
			},
			Math.min(30_000, Math.max(0, Date.parse(expiresAt) - Date.now())),
		);
		timer.unref();
	};
	const close = () => {
		closed = true;
		clearTimeout(timer);
		owned.delete(controller);
		if (!owned.size && streams.get(tokenHash) === owned) streams.delete(tokenHash);
	};
	try {
		schedule(await check());
		return {
			signal: controller.signal,
			assertActive: async () => {
				await check();
			},
			close,
		};
	} catch (error) {
		close();
		throw error;
	}
}
