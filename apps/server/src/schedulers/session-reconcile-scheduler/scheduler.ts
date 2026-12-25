import { type ScheduledTask, schedule } from "node-cron";
import { reconcileWindow } from "../../utils/session-reconcile-window.ts";
import type { SessionReconcileSchedulerOptions } from "./scheduler.type.ts";

/**
 * 到点或窗口内启动时跑一夜核对。本进程上一轮还在跑时忽略新的触发。
 * 取会话、判断和写进度不在这里。
 */
export class SessionReconcileScheduler {
	private task: ScheduledTask | undefined;
	private started = false;
	private running = false;
	private tail: Promise<void> = Promise.resolve();
	private readonly now: () => Date;

	constructor(private readonly options: SessionReconcileSchedulerOptions) {
		this.now = () => options.now?.() ?? new Date();
	}

	async start(): Promise<void> {
		if (this.started) return;
		this.started = true;
		const { startMinute, startHour } = this.options.config;
		this.task = schedule(`${startMinute} ${startHour} * * *`, () => this.trigger(), {
			timezone: this.options.config.timeZone,
			noOverlap: true,
			unref: true,
		});
		if (reconcileWindow(this.now(), this.options.config).inWindow) this.trigger();
	}

	async stop(): Promise<void> {
		this.started = false;
		await this.task?.stop();
		this.task = undefined;
		this.options.reconcile.stop();
		await this.tail;
	}

	/** 测试和窗口内启动共用。上一轮未结束时直接返回。 */
	trigger(): void {
		if (!this.started || this.running) return;
		this.running = true;
		this.tail = this.execute();
	}

	private async execute(): Promise<void> {
		try {
			await this.options.reconcile.runWindow();
		} catch {
			// 单轮失败由核对进度记下。这里吞掉异常，避免未处理拒绝结束进程。
		} finally {
			this.running = false;
		}
	}
}
