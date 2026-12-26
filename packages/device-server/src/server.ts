import { join } from "node:path";
import type { DeviceRoutingPolicy } from "@openagentkit/device-sdk/routing";
import { DeviceDispatchService } from "./dispatch.js";
import { DeviceError } from "./errors.js";
import type { DeviceDispatchHost } from "./host.js";
import { DeviceQueue } from "./queue.js";
import { openOwnerDatabase } from "./queue-database.js";

/** 先独占持久化目录，再建队列。宿主完成身份、会话与原始回执适配后才启动调度。 */
export function openDeviceServer(config: { directory: string; ttlMs?: number }) {
	const release = acquireScheduler(config.directory);
	let queue: DeviceQueue;
	try {
		queue = new DeviceQueue(join(config.directory, "device-queue.sqlite"));
	} catch (error) {
		release();
		throw error;
	}
	let dispatch: DeviceDispatchService | undefined;
	let closing: Promise<void> | undefined;
	async function close() {
		try {
			await dispatch?.onModuleDestroy();
		} finally {
			try {
				queue.close();
			} finally {
				release();
			}
		}
	}
	return {
		queue,
		start(host: DeviceDispatchHost, policy?: DeviceRoutingPolicy) {
			if (dispatch || closing) throw new DeviceError("conflict", "设备调度器已启动或关闭");
			const service = new DeviceDispatchService(queue, host, { ttlMs: config.ttlMs });
			dispatch = service;
			if (policy) service.bindRoutingPolicy(policy);
			return service;
		},
		close: () => (closing ??= close()),
	};
}

/** 每个目录只运行一个调度器。独立锁不占用队列事务，进程异常退出时由操作系统释放。 */
export function acquireScheduler(directory: string): () => void {
	if (!directory.trim() || directory === ":memory:")
		throw new DeviceError("invalid_request", "设备调度需要独立的持久化目录");
	const owner = openOwnerDatabase(join(directory, "device-scheduler.sqlite"));
	try {
		owner.exec("PRAGMA busy_timeout=0; BEGIN IMMEDIATE");
	} catch (error) {
		owner.close();
		// 仅 SQLite 忙或锁定表示已有调度器。文件与 I/O 错误仍交由宿主处理。
		const code = (error as { errcode?: number }).errcode;
		if (code === 5 || code === 6) throw new DeviceError("conflict", "该目录已有设备调度器在运行");
		throw error;
	}
	return () => {
		if (owner.isOpen) owner.close();
	};
}
