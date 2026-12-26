import { randomUUID } from "node:crypto";
import { DeviceError } from "./errors.js";

type Check = { id: string; path: string; finish: (found: boolean) => void };
/** 仅保存短期相对路径提示。缺失设备或没答复时不能把另一个应答者当作唯一匹配。 */
export class DeviceLookups {
	private readonly pending = new Map<string, Check>();
	async find(devices: string[], path: string) {
		if (
			!path ||
			path.length > 1024 ||
			/[\\:\p{Cc}]/u.test(path) ||
			path.split("/").some((p) => !p || p.startsWith("."))
		)
			throw new DeviceError("invalid_request", "仅支持工作区内的相对路径");
		if (devices.some((id) => this.pending.has(id))) throw new DeviceError("conflict", "已有设备定位正在核对");
		const replies = await Promise.all(
			devices.map(
				(device) =>
					new Promise<boolean | undefined>((resolve) => {
						const finish = (found?: boolean) => {
							clearTimeout(timer);
							this.pending.delete(device);
							resolve(found);
						};
						const timer = setTimeout(finish, 18000);
						this.pending.set(device, { id: randomUUID(), path, finish });
					}),
			),
		);
		return replies.includes(undefined) ? [] : devices.filter((_, i) => replies[i]);
	}
	poll(device: string, match?: { id: string; found: boolean }) {
		const query = this.pending.get(device);
		if (!query) return;
		if (match?.id === query.id) {
			query.finish(match.found === true);
			return;
		}
		return { id: query.id, path: query.path };
	}
	cancel(device: string) {
		this.pending.get(device)?.finish(false);
	}
	close() {
		for (const id of this.pending.keys()) this.cancel(id);
	}
}
