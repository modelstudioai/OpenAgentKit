import type { UtilityProcess } from "electron";

type Picker = "configure" | "mcpConfig" | "skillsDir";
type Settings = { skydive?: boolean; workspace: string; mcpConfig?: string; skillsDir?: string; serverOrigin: string };
type Pending = { resolve: (data: unknown) => void; reject: (error: Error) => void; timer: NodeJS.Timeout };
type Child = Pick<UtilityProcess, "on" | "postMessage" | "kill">;

function operation(input: unknown) {
	if (input && typeof input === "object" && "op" in input && typeof input.op === "string") return input.op;
	throw new Error("无效的本机操作");
}

/** 只接受原生选择器回传的路径。工作区和扩展配置均归属于当前页面的这一代连接。 */
export class DesktopTools {
	private settings?: Settings;
	private child?: Child;
	private generation = 0;
	private sequence = 0;
	private calls = new Map<number, Pending>();

	constructor(
		private readonly api: string,
		private readonly fork: () => Child,
		private readonly choose: (kind: Picker) => Promise<string | undefined>,
		private readonly host?: {
			workspace: () => string;
			run: (id: string, kind: string, text: string, ticket: number) => Promise<unknown>;
			stop: (reason: "disconnect" | number) => void;
		},
	) {}

	close() {
		this.generation++;
		if (this.settings?.skydive) this.host?.stop("disconnect");
		this.settings = undefined;
		const previous = this.child;
		this.child = undefined;
		for (const entry of this.calls.values()) {
			clearTimeout(entry.timer);
			entry.reject(new Error("本机连接已关闭，执行中的操作请核对结果"));
		}
		this.calls.clear();
		if (previous) {
			// 让运行时先取消 Shell 的进程组以及 MCP 子进程。
			const fallback = setTimeout(() => previous.kill(), 2500);
			fallback.unref();
			previous.on("exit", () => clearTimeout(fallback));
			try {
				previous.postMessage({ close: true });
			} catch {
				clearTimeout(fallback);
				previous.kill();
			}
		}
	}

	private async select(kind: Picker) {
		if (kind !== "configure" && !this.settings) throw new Error("请先选择工作区");
		const generation = ++this.generation;
		const result = await this.choose(kind);
		if (!result || generation !== this.generation) return false;
		const settings =
			kind === "configure"
				? { workspace: result, serverOrigin: new URL(this.api).origin }
				: { ...this.settings!, [kind]: result };
		this.close();
		this.settings = settings;
		return true;
	}

	private start() {
		const child = this.fork();
		this.child = child;
		child.on("message", ({ id, data, error, ticket, session, kind, text, abort }) => {
			if (child !== this.child) return;
			if (this.settings?.skydive && Number.isSafeInteger(abort) && abort > 0) {
				this.host?.stop(abort);
				return;
			}
			if (this.settings?.skydive && Number.isSafeInteger(ticket) && ticket > 0 && this.host) {
				void this.host
					.run(session, kind, text, ticket)
					.catch(() => undefined)
					.then((result) => {
						if (this.child === child) child.postMessage({ ticket, result });
					});
				return;
			}
			const call = this.calls.get(id);
			if (!call || this.child !== child) return;
			this.calls.delete(id);
			clearTimeout(call.timer);
			if (error) call.reject(new Error("本机工具操作失败，请检查配置并重新连接"));
			else call.resolve(data);
		});
		const terminated = () => {
			if (this.child !== child) return;
			this.child = undefined;
			this.close();
		};
		child.on("error", terminated);
		child.on("exit", terminated);
		child.postMessage({ settings: this.settings });
		return child;
	}

	async request(input: unknown) {
		const op = operation(input);
		if (op === "skydive" && this.host) {
			this.close();
			this.settings = { skydive: true, workspace: this.host.workspace(), serverOrigin: new URL(this.api).origin };
			return true;
		}
		if (this.settings?.skydive && (op === "skillsDir" || op === "mcpConfig")) throw Error("请先断开桌面协作");
		if (op === "configure" || op === "mcpConfig" || op === "skillsDir") return this.select(op);
		if (op === "disconnect") {
			this.close();
			return null;
		}
		if (!this.settings || !["list", "bind", "execute", "cancel"].includes(op)) throw new Error("本机操作不可用");
		const id = ++this.sequence;
		return new Promise<unknown>((resolve, reject) => {
			const timer = setTimeout(() => this.close(), 180_000);
			this.calls.set(id, { resolve, reject, timer });
			try {
				const child = this.child ?? this.start();
				child.postMessage({ id, input });
			} catch {
				// IPC 已不可用。统一撤销本代请求及定时器，避免泄露底层异常中的本机路径。
				this.close();
			}
		});
	}
}
