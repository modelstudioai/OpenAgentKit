import { id, tools } from "../src/domain.js";
import { Studio } from "../src/studio.js";

const base = "https://ws-test.cn-beijing.maas.aliyuncs.com";
const data = {};
const image = (label, c) => ({
	id: id(),
	kind: "image",
	name: "frame.jpg",
	label,
	thumb:
		"data:image/svg+xml," +
		encodeURIComponent(
			'<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 160 90"><rect width="160" height="90" fill="#f6bd84"/><circle cx="88" cy="40" r="15" fill="#ffefc2"/><path d="M0 64L70 32L120 62L160 45V90H0Z" fill="#735876"/><path d="' +
				c +
				'" fill="#31506a"/></svg>',
		),
	read: async () => new Uint8Array([255, 216]),
});
const io = {
	get: async (k) => data[k],
	put: async (k, v) => {
		data[k] = v;
	},
	current: async () => ({ name: "山湖纪行 · 模拟", path: "/fixture", seq: "片头", guid: "demo" }),
	capture: async (_, mode) => ({
		gap: 3,
		assets: [image("山脊", "M0 36L90 82L160 56V90H0Z"), image("湖面", "M0 70H160V90H0Z")].slice(
			0,
			mode === "pair" ? 2 : 1,
		),
	}),
	selection: async () => ({ frame: 1 / 24, clips: [], playhead: 3 }),
	outputFolder: async () => ({ name: "样片" }),
	write: async () => ({ nativePath: "/local" }),
	importMedia: async () => {},
};
const events = [];
let pending;
const cloud = {
	submit: async () => id(),
	status: async () => ({ task_status: "SUCCEEDED", video_url: "test" }),
	download: async () => new Uint8Array([137, 80]),
	catalog: Object.values(tools).map((name) => ({ name })),
	listTools: async () => Object.values(tools),
	image: async () => "test",
	ma: async (path, body) => {
		if (path.startsWith("/environments?") || path.startsWith("/agents?")) return { data: [] };
		if (path === "/environments" || path === "/agents" || path === "/sessions") return { id: "test" };
		if (path === "/environments/test") return { id: "test", status: "ready" };
		if (path === "/agents/test") return { metadata: { happywan: "happywan-premiere-v1" }, tools: [] };
		if (path.includes("/events?")) return { data: events };
		if (path.endsWith("/events")) {
			if (body.input[0].role === "user") {
				events.unshift({ ...body.input[0], id: id() });
				pending = id();
				events.unshift({
					type: "function_call",
					id: id(),
					content: [
						{
							data: {
								call_id: pending,
								name: "prepare_generation_draft",
								arguments: JSON.stringify({
									mode: "text",
									asset_ids: [],
									duration: 3,
									prompt: "山脊后露出晨光下的湖面，镜头向前滑行。",
								}),
							},
						},
					],
				});
			} else {
				pending = null;
				events.unshift({
					type: "message",
					id: id(),
					role: "assistant",
					content: [{ type: "text", text: "已准备 3 秒转场草稿，可继续修改。" }],
				});
			}
			return { data: [] };
		}
		return {
			status: "idle",
			stop_reason: pending ? { type: "requires_action", pending_function_call_ids: [pending] } : {},
		};
	},
};
const app = new Studio(io, { base, model: "模拟 MA" }, cloud);
const ready = app.init();
window.uxpHost = {
	async postMessage(raw) {
		const { rid, op, data: input } = JSON.parse(raw);
		await ready;
		const response = { rid, source: "happywan-host" };
		try {
			if (op !== "state") response.result = await app.run(op, input);
		} catch (e) {
			response.error = e.message;
		}
		window.postMessage(JSON.stringify({ ...response, state: app.view() }), "*");
	},
};
