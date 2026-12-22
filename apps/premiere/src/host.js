import { ensure, id, origin, safe } from "./domain.js";
import { premiere } from "./premiere.js";
import { Studio } from "./studio.js";

const uxp = require("uxp");
const pp = require("premierepro");
const io = premiere(pp, uxp);
const get = (id) => document.getElementById(id);
const panel = get("panel");
const presetDomain = get("domain").value;
let studio,
	config,
	opened = false,
	responded = false,
	locked = false;
function post(payload) {
	panel.postMessage(JSON.stringify({ source: "happywan-host", ...payload }));
}
async function load() {
	if (studio) studio.live = false;
	const app = new Studio(io, config);
	await app.init();
	studio = app;
}
async function start() {
	config = (await io.get("settings")) || { base: presetDomain, model: "qwen3.7-max" };
	await load();
}
function toggle(value) {
	opened = value;
	get("settings").style.display = value ? "flex" : "none";
	panel.style.display = value ? "none" : "flex";
	get("problem").textContent = "";
	get("domain").value = config.base;
	get("model").value = config.model;
	get("token").value = "";
}
get("close").addEventListener("click", () => toggle(false));
async function store(clear) {
	try {
		const base = clear ? "" : origin(get("domain").value);
		const key = clear ? "" : get("token").value.trim() || (base === config.base ? config.key : "");
		ensure(clear || (key && !/\s/.test(key)), "请输入此工作空间的 API Key。");
		const model = get("model").value.trim() || "qwen3.7-max";
		ensure(/^[\w.-]+$/.test(model), "请输入可用的 MA 模型 ID。");
		const identity = base === config.base && key === config.key && model === config.model ? config.identity : id();
		await io.put("settings", { base, key, model, identity });
		await start();
		toggle(false);
		post({ op: "reset", state: studio.view() });
	} catch (err) {
		get("problem").textContent = safe(err.message);
	}
}
get("save").addEventListener("click", () => store(false));
get("clear").addEventListener("click", () => store(true));
let ready = start().then(
	() => true,
	() => false,
);
function parse(e) {
	if (e.source && e.source !== panel) return;
	let msg;
	try {
		msg = typeof e.data === "string" ? JSON.parse(e.data) : e.data;
	} catch {
		return;
	}
	if (msg?.source !== "happywan-panel" || !msg.rid) return;
	return msg;
}
window.addEventListener("message", async (e) => {
	const msg = parse(e);
	if (!msg) return;
	const { rid, op, data, epoch } = msg;
	responded = true;
	get("notice").style.display = "none";
	if (opened && op === "state") {
		post({ rid });
		return;
	}
	if (locked || opened) {
		post({ rid, error: "正在处理上一次操作，请稍候。" });
		return;
	}
	locked = true;
	try {
		if (!(await ready)) {
			await start();
			ready = Promise.resolve(true);
		}
		if (op === "settings") {
			toggle(true);
			post({ rid });
			return;
		}
		if (await studio.changed()) await load();
		if (op !== "state" && studio.epoch !== epoch) throw new Error("工程已切换，已阻止旧操作。请核对当前工程。");
		const result = op === "state" ? null : await studio.run(op, data);
		if (await studio.changed()) {
			await load();
			throw new Error("工程发生变化，已刷新。");
		}
		post({ rid, result, state: studio.view() });
	} catch (error) {
		post({ rid, error: safe(error.message), state: studio?.view() });
	} finally {
		locked = false;
	}
});
setTimeout(() => {
	if (!responded) get("notice").style.display = "block";
}, 6000);
uxp.entrypoints.setup({
	panels: {
		happywan: {
			show() {
				if (responded && !opened) post({ op: "wake" });
			},
		},
	},
});
