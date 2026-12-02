import { setTimeout as delay } from "node:timers/promises";

export class Socket extends EventTarget {
	readyState = 0;
	frames = [];

	constructor(device) {
		super();
		this.device = device;
		queueMicrotask(() => {
			this.readyState = 1;
			this.dispatchEvent(new Event("open"));
		});
	}
	send(raw) {
		const frame = JSON.parse(raw);
		this.frames.push(frame);
		let reply;
		switch (frame.type) {
			case "authenticate":
				reply = { type: "ready", protocol: "1", ...this.device };
				break;
			case "tools.replace":
				reply = { type: "tools.registered" };
				break;
			case "tool.preview.result":
				reply = { type: "tool.preview.ack", invocationId: frame.invocationId };
				break;
			case "tool.result":
				reply = { type: "tool.ack", invocationId: frame.invocationId };
				break;
			default:
				throw new Error("unexpected frame");
		}
		queueMicrotask(() => this.deliver(reply));
	}
	deliver(data) {
		this.dispatchEvent(new MessageEvent("message", { data: JSON.stringify(data) }));
	}
	close(code = 1000) {
		this.readyState = 3;
		this.dispatchEvent(Object.assign(new Event("close"), { code }));
	}
}

export async function until(check, attempts = 100) {
	for (let i = 0; i < attempts; i++) {
		if (check()) return;
		await delay(10);
	}
	throw new Error("Timed out waiting for frame");
}
