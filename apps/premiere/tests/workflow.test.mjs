import assert from "node:assert/strict";
import test from "node:test";
import { Assistant, agentSpec, decision, pending, provision, setupPlan } from "../src/assistant.js";
import { b64, Cloud, imageArguments, outputs } from "../src/cloud.js";
import { defaults, origin, plan, selectionFrames, tools, videoBody } from "../src/domain.js";
import { mp4Duration } from "../src/premiere.js";
import { Studio } from "../src/studio.js";

const domain = "ws-fixture.cn-beijing.maas.aliyuncs.com";
const base = "https://" + domain;
const config = { base, model: "fixture" };
const draft = { ...defaults, prompt: "从山顶向下俯拍" };
const asset = (kind = "image", seconds = 0) => ({
	kind,
	seconds,
	name: kind === "image" ? "图.jpg" : "参考.mp4",
	id: kind,
	read: async () => new Uint8Array([1, 2, 3]),
});

function fixture() {
	const events = [];
	const store = {};
	const project = { guid: "p1", path: "/t.prproj", sequenceId: "s1" };
	const io = {
		current: async () => ({ ...project }),
		get: async (k) => structuredClone(store[k]),
		put: async (k, v) => {
			store[k] = structuredClone(v);
		},
		outputFolder: async () => ({ name: "样片" }),
		write: async (_, name) => {
			events.push("write");
			return { nativePath: name };
		},
		importMedia: async () => {
			events.push("import");
		},
		selection: async () => ({ clips: [], frame: 1 / 24, playhead: 1 }),
		capture: async () => ({ assets: [asset()] }),
	};
	const cloud = {
		submit: async () => {
			events.push("paid");
			return "v" + events.length;
		},
		status: async (k) => {
			events.push("status:" + k);
			return { task_status: "SUCCEEDED", video_url: "test" };
		},
		download: async () => {
			events.push("download");
			return new Uint8Array([0, 1, 2, 3]);
		},
	};
	const load = async () => {
		const app = new Studio(io, config, cloud);
		await app.init();
		return app;
	};
	return { events, project, io, cloud, load };
}

test("北京工作空间地址限制，拒绝非 TLS、路径、仿冒后缀和用户信息", () => {
	assert.equal(origin(domain), base);
	assert.equal(origin(base + "/"), base);
	for (const s of [
		"http://" + domain,
		domain + ".invalid",
		domain + "@example.org",
		base + "/api",
		"https://foo@" + domain,
		"ws-test.example.org",
	])
		assert.throws(() => origin(s));
});
test("按帧选择上一镜最后画面和下一镜首帧，跳过音轨，拒绝重叠", () => {
	const list = [
		{ video: true, start: 8, end: 10 },
		{ video: false, start: 3, end: 14 },
		{ video: true, start: 0, end: 5 },
	];
	assert.deepEqual(selectionFrames(list, 1 / 25), { left: 4.96, right: 8, gap: 3 });
	assert.throws(() => selectionFrames([...list, { video: true, start: 0, end: 4 }], 1 / 25));
	list[0].start = 4;
	assert.throws(() => selectionFrames(list, 1 / 25));
});
test("八种模式使用标准版，区分首尾、参考音频、编辑和前后延长", () => {
	const assets = { a: asset(), b: { ...asset(), id: "b" }, v: asset("video", 4), s: asset("audio", 3) };
	for (const [mode, media, types] of [
		["text", "", ""],
		["first", "a", "first_frame"],
		["last", "a", "last_frame"],
		["pair", "ab", "first_frame,last_frame"],
		["reference", "avs", "reference_image,reference_video,reference_audio"],
		["reference", "s", "reference_audio"],
		["edit", "vas", "reference_video,reference_image,reference_audio"],
		["before", "v", "reference_video"],
		["after", "v", "reference_video"],
	]) {
		const batch = plan({ ...draft, mode, media: [...media].map((k) => ({ id: k })), ratio: "16:9" }, (k) => assets[k]);
		const result = videoBody(batch, draft.prompt, Array(media.length).fill("ref"));
		assert.equal(result.model, "happywan");
		assert.equal((result.input.media || []).map((x) => x.type).join(","), types);
		if (mode === "edit") {
			assert.equal(result.parameters.duration, -1);
			assert.equal(result.parameters.ratio, "adaptive");
		}
		if (["before", "after"].includes(mode)) {
			assert.equal(result.parameters.reference_task_type, "extend");
			assert.ok(result.input.prompt.includes(mode === "before" ? "向前" : "向后"));
		}
	}
	assert.throws(() => plan({ ...draft, mode: "pair", media: [{ id: "v" }] }, (k) => assets[k]));
	assert.throws(() => plan({ ...draft, mode: "text", resolution: "4K" }, () => null));
});
test("输入和输出均计费，三组提示词每组两条", () => {
	const batch = plan(
		{ ...draft, prompt: "一\n---\n二\n---\n三", count: 2, mode: "reference", media: [{ id: "v" }] },
		() => asset("video", 4),
	);
	assert.deepEqual([batch.items.length, batch.input, batch.output, batch.price], [6, 24, 30, "16.20"]);
});
test("改稿、取消、连续点击和重开不会重复付费，导入只执行一次", async () => {
	const f = fixture(),
		app = await f.load();
	const first = await app.run("review", draft);
	await app.run("cancel");
	await assert.rejects(app.run("confirm", first));
	const older = await app.run("review", draft);
	const review = await app.run("review", { ...draft, count: 3 });
	await assert.rejects(app.run("confirm", older));
	assert.deepEqual(f.events, []);
	const confirmed = await Promise.allSettled([app.run("confirm", review), app.run("confirm", review)]);
	assert.equal(confirmed.filter((x) => x.status === "fulfilled").length, 1);
	const restored = await f.load();
	await restored.run("refresh");
	assert.equal(f.events.filter((x) => x === "paid").length, 3);
	assert.equal(restored.view().jobs.filter((j) => j.state === "ready").length, 3);
	const j = restored.view().jobs[0];
	await restored.run("import", j);
	await assert.rejects(restored.run("import", j));
	assert.equal(f.events.filter((x) => x === "import").length, 1);
});
test("部分受理后断线，后续不再发起新任务，无 ID 项暂停", async () => {
	const f = fixture(),
		app = await f.load();
	f.cloud.submit = async () => {
		f.events.push("paid");
		if (f.events.length === 2) throw new Error("timeout");
		return "accepted";
	};
	const b = await app.run("review", { ...draft, count: 6 });
	await assert.rejects(app.run("confirm", b), /受理情况未知/);
	const next = await f.load();
	await next.run("refresh");
	assert.deepEqual(f.events, ["paid", "paid", "status:accepted", "download", "write"]);
	assert.deepEqual(
		next.view().jobs.map((x) => x.state),
		["unknown", "ready"],
	);
});
test("下载失败后只重试下载，已保存的文件不能错误导入其他工程", async () => {
	const f = fixture(),
		app = await f.load();
	await app.run("confirm", await app.run("review", draft));
	const download = f.cloud.download;
	f.cloud.download = async () => {
		throw new Error("download");
	};
	await app.run("refresh");
	const j = app.view().jobs[0];
	assert.equal(j.state, "downloadError");
	f.cloud.download = download;
	await app.run("refresh", j);
	f.project.guid = "p2";
	await assert.rejects(app.run("import", j), /工程/);
	assert.deepEqual(f.events, ["paid", "status:v1", "download", "write"]);
});
test("撤销、另存为、切换工程都不再授权 MA，未知本地命令被拒绝", async () => {
	const f = fixture(),
		app = await f.load();
	await app.run("grant", { allow: true });
	assert.equal((await app.local("read_sequence_context", {})).fps, 24);
	await assert.rejects(app.local("run_shell", {}), /未授权/);
	const restored = await f.load();
	assert.equal(restored.view().grant, true);
	await restored.run("grant", { allow: false });
	await assert.rejects(restored.local("capture_frame", {}));
	await restored.run("grant", { allow: true });
	f.project.path = "/other.prproj";
	assert.equal((await f.load()).view().grant, false);
	await assert.rejects(restored.local("capture_frame", {}));
});
test("从上传策略到 OSS 表单再到 HappyWan，不向 OSS 泄漏 API Key", async () => {
	const calls = [];
	const cloud = new Cloud({ ...config, key: "fixture" }, async (url, opts) => {
		calls.push({ url, opts });
		if (url.includes("/uploads?"))
			return Response.json({
				data: {
					upload_host: "https://oss-cn-beijing.aliyuncs.com",
					upload_dir: "dashscope-instant/x",
					oss_access_key_id: "oss",
					policy: "policy",
					signature: "sig",
					x_oss_object_acl: "private",
					x_oss_forbid_overwrite: "true",
				},
			});
		if (url.includes("oss-cn-beijing")) return new Response("");
		return Response.json({ output: { task_id: "ok" } });
	});
	const a = asset("video", 3);
	const batch = plan({ ...draft, mode: "after", media: [a] }, () => a);
	const url = await cloud.upload(a, await a.read(), async () => {});
	assert.match(url, /^oss:\/\/dashscope-instant\/x\/asset-/);
	assert.equal(calls[1].opts.headers.Authorization, undefined);
	assert.match(Buffer.from(calls[1].opts.body).toString(), /name="x-oss-forbid-overwrite"/);
	assert.equal(await cloud.submit(batch, draft.prompt, [url]), "ok");
	assert.equal(calls[2].opts.headers["X-DashScope-OssResourceResolve"], "enable");
	assert.equal(calls[2].opts.headers["X-DashScope-Async"], "enable");
	assert.equal(JSON.parse(calls[2].opts.body).input.media[0].url, url);
});
test("三种图片工具经 MCP 协商、列出、调用，SSE 解析关联 ID", async () => {
	const calls = [];
	const cloud = new Cloud({ ...config, key: "local-only" }, async (url, opts) => {
		assert.ok(url.endsWith("/api/v1/mcps/TextGenerateImage/mcp"));
		const msg = JSON.parse(opts.body);
		if (msg.method === "notifications/initialized") return new Response("", { status: 200 });
		if (msg.method === "initialize")
			return Response.json(
				{ id: msg.id, result: { protocolVersion: "2025-03-26" } },
				{ headers: { "mcp-session-id": "s" } },
			);
		assert.equal(opts.headers["Mcp-Session-Id"], "s");
		if (msg.method === "tools/list")
			return Response.json({
				id: msg.id,
				result: {
					tools: Object.values(tools).map((name) => ({
						name,
						inputSchema: { properties: { image_urls: { type: "array" } } },
					})),
				},
			});
		calls.push(msg.params);
		return new Response(
			"data: " +
				JSON.stringify({
					id: msg.id,
					result: { content: [{ type: "text", text: "https://result.aliyuncs.com/sample.png?sig=x" }] },
				}) +
				"\n\n",
		);
	});
	assert.equal((await cloud.listTools()).length, 3);
	for (const mode of Object.keys(tools)) await cloud.image({ mode, params: { size: "1328*1328" } }, "p", ["a", "b"]);
	assert.deepEqual(
		calls.map((x) => x.name),
		Object.values(tools),
	);
	assert.equal(calls[1].arguments.image_url, "a");
	assert.deepEqual(calls[2].arguments.image_urls, ["a", "b"]);
	assert.throws(() => imageArguments({ mode: "fusion" }, "p", ["a", "b"], {}));
	assert.deepEqual(outputs("https://x.invalid/fixture.png"), []);
});
test("MA 资源复用和图片工具强制审批，未确认不发创建请求", async () => {
	const calls = [];
	const cloud = {
		listTools: async () => Object.values(tools),
		ma: async (path, body) => {
			if (body) calls.push(body);
			if (path.startsWith("/agents?")) return { data: [] };
			if (path.startsWith("/environments?"))
				return { data: [{ id: "env", metadata: { happywan: "happywan-premiere-v1" } }] };
			return path === "/agents" ? { id: "agent" } : { id: "env", status: "ready" };
		},
	};
	const p = await setupPlan(cloud, "mock");
	assert.equal(p.env, "env");
	assert.equal(calls.length, 0);
	await provision(
		cloud,
		p,
		async () => {},
		async () => {},
	);
	assert.equal(calls.length, 1);
	assert.ok(calls[0].tools.at(-1).configs.every((c) => c.permission_policy.type === "always_ask"));
});
test("MA 仅回填当前待处理 Function，重复查询时不重发，图片审批隔离批次", async () => {
	const events = [
		{ type: "function_call", content: [{ data: { call_id: "c1", name: "read_sequence_context", arguments: "{}" } }] },
	];
	const writes = [];
	const cloud = {
		ma: async (path, body) => {
			if (body) {
				writes.push(body);
				return {};
			}
			if (path.includes("/events?")) return { data: events };
			return { status: "idle", stop_reason: { type: "requires_action", pending_function_call_ids: ["c1"] } };
		},
	};
	const a = new Assistant(
		cloud,
		async () => ({ gap: 3 }),
		async () => {},
		null,
		null,
	);
	await a.open({}, "sid");
	await a.poll();
	await a.poll();
	assert.equal(writes.length, 1);
	const e = writes[0].input[0];
	assert.equal(e.type, "function_call_output");
	assert.deepEqual(e.content[0].data, { call_id: "c1", output: '{"gap":3}' });
	const approvals = ["a", "b"].map((call_id) => ({ call_id, tool_type: "mcp", batch_id: "b1", name: tools.gen }));
	assert.equal(decision(approvals, true).length, 2);
	assert.throws(() => decision([approvals[0], { ...approvals[1], batch_id: "other" }], true));
	assert.throws(() => pending([], { pending_function_call_ids: ["c2"] }));
	assert.equal(agentSpec("model", "").tools.length, 5);
});
test("MA 视觉消息等待审核通过，图片和文本同发", async () => {
	const f = new Cloud({ ...config, key: "unit" }, async (_, opts) => {
		assert.ok(opts.body instanceof ArrayBuffer);
		return Response.json({ status: "available", id: "f1" });
	});
	let message;
	f.ma = async (_, body) => {
		message = body.input[0];
		return {};
	};
	const a = new Assistant(f, null, async () => {}, null, null);
	await a.open({}, "session");
	await a.send("描述画面", [asset()]);
	assert.deepEqual(message.content, [
		{ type: "text", text: "描述画面" },
		{ type: "image", file_id: "f1" },
	]);
});
test("MP4 导出不完整时拒绝，读取有效 mvhd 时长", () => {
	const a = new ArrayBuffer(36),
		v = new DataView(a);
	v.setUint32(0, 36);
	v.setUint32(4, 0x6d6f6f76);
	v.setUint32(8, 28);
	v.setUint32(12, 0x6d766864);
	v.setUint32(28, 1000);
	v.setUint32(32, 5000);
	assert.equal(mp4Duration(a), 5);
	assert.equal(mp4Duration(a.slice(0, 33)), null);
	for (let i = 0; i < 10; i++) {
		const raw = Buffer.alloc(i, 232);
		assert.equal(b64(raw), raw.toString("base64"));
	}
});
