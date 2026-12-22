import assert from "node:assert/strict";
import { test } from "node:test";
import vm from "node:vm";
import { build } from "esbuild";
import { premiere } from "../src/premiere.js";
import { Studio } from "../src/studio.js";

test("打包的宿主脚本可接收本地 WebView 消息，原生输入密钥不回传，切换域名要求新密钥", async () => {
	const source = await build({
		entryPoints: ["src/host.js"],
		bundle: true,
		platform: "browser",
		format: "cjs",
		minify: true,
		external: ["uxp", "premierepro"],
		write: false,
		target: "es2020",
	});
	const listeners = {},
		out = [],
		storage = new Map();
	const nodes = Object.fromEntries(
		"panel settings notice problem close clear save domain model token".split(" ").map((id) => [
			id,
			{
				value: "",
				style: {},
				addEventListener: (name, callback) => {
					listeners[id + name] = callback;
				},
				postMessage: (m) => out.push(JSON.parse(m)),
			},
		]),
	);
	let entry;
	const uxp = {
		entrypoints: {
			setup: (x) => {
				entry = x;
			},
		},
		storage: {
			secureStorage: {
				getItem: async (k) => storage.get(k),
				setItem: async (k, v) => storage.set(k, new TextEncoder().encode(v)),
			},
		},
	};
	const pp = {
		Project: {
			getActiveProject: async () => ({
				guid: "unit",
				path: "/fixture.prproj",
				name: "剪辑",
				getActiveSequence: async () => ({ name: "序列", guid: "s" }),
			}),
		},
	};
	vm.runInNewContext(source.outputFiles[0].text, {
		document: { getElementById: (key) => nodes[key] },
		window: {
			addEventListener: (k, v) => {
				listeners[k] = v;
			},
		},
		setTimeout: () => {},
		TextDecoder,
		require: (name) => (name === "uxp" ? uxp : pp),
		fetch: async () => {
			throw Error("unexpected live request");
		},
	});
	assert.ok(entry.panels.happywan);
	const send = async (op) =>
		listeners.message({ source: nodes.panel, data: JSON.stringify({ source: "happywan-panel", op, rid: "1" }) });
	await send("state");
	assert.equal(out.at(-1).state.ready, true);
	await send("settings");
	nodes.domain.value = "ws-mock.cn-beijing.maas.aliyuncs.com";
	nodes.token.value = "test-value-to-keep-in-host";
	await listeners.saveclick();
	assert.equal(out.at(-1).state.connected, true);
	assert.ok(!JSON.stringify(out).includes("test-value-to-keep-in-host"));
	assert.equal(nodes.token.value, "");
	await send("settings");
	nodes.domain.value = "ws-next.cn-beijing.maas.aliyuncs.com";
	await listeners.saveclick();
	assert.match(nodes.problem.textContent, /API Key/);
	await listeners.clearclick();
	assert.equal(out.at(-1).state.connected, false);
});
test("UXP 两镜取帧使用结束前一帧，按生成文件路径导入当前素材箱", async () => {
	const calls = [],
		files = [];
	const folder = { nativePath: "/test", getEntries: async () => files };
	const pp = {
		TickTime: { createWithSeconds: (seconds) => ({ seconds }) },
		Exporter: {
			exportSequenceFrame: async (_, t, name, path) => {
				calls.push([t.seconds, path]);
				files.push({
					name,
					isFile: true,
					getMetadata: async () => ({ size: 3 }),
					read: async () => new Uint8Array([1, 2, 3]),
				});
				return true;
			},
		},
	};
	const item = (start, end) => ({
		getStartTime: async () => ({ seconds: start }),
		getEndTime: async () => ({ seconds: end }),
		getTrackIndex: async () => 1,
		createAddVideoTransitionAction() {},
	});
	const project = {
		getInsertionBin: async () => "bin",
		importFiles: async (...args) => {
			calls.push(args);
			return true;
		},
	};
	const sequence = {
		getTimebase: async () => String(254016000000 / 25),
		getPlayerPosition: async () => ({ seconds: 4 }),
		getFrameSize: async () => ({ width: 1920, height: 1080 }),
		getSelection: async () => ({ getTrackItems: async () => [item(0, 5), item(8, 10)] }),
	};
	const io = premiere(pp, {
		storage: { formats: { binary: "binary" }, localFileSystem: { getTemporaryFolder: async () => folder } },
	});
	const r = await io.capture({ sequence }, "pair", async () => {});
	assert.equal(r.gap, 3);
	assert.equal(r.assets.length, 2);
	await io.importMedia({ project }, "clip.mp4");
	assert.deepEqual(calls, [
		[4.96, "/test/"],
		[8, "/test/"],
		[["clip.mp4"], true, "bin", false],
	]);
});
test("按工程授权后 Function 只取请求帧，回填后另发一次带图消息；撤权终止读取", async () => {
	const sent = [],
		ctx = { name: "剪辑", path: "/fixture", guid: "p", sequenceId: "seq" };
	const io = {
		current: async () => ctx,
		put: async () => {},
		get: async () => null,
		outputFolder: async () => null,
		capture: async () => ({
			assets: [{ id: "a", label: "播放头", kind: "image", read: async () => new Uint8Array(1) }],
		}),
	};
	let need = true;
	const cloud = {
		ma: async (path, body) => {
			if (body) {
				sent.push(body.input);
				need = false;
				return { data: [] };
			}
			if (path.includes("/events?"))
				return {
					data: [
						{
							type: "function_call",
							content: [{ data: { name: "capture_frame", call_id: "c1", arguments: '{"source":"playhead"}' } }],
						},
					],
				};
			return {
				status: "idle",
				stop_reason: need ? { type: "requires_action", pending_function_call_ids: ["c1"] } : {},
			};
		},
		file: async (_, guard) => {
			await guard();
			return "file-id";
		},
	};
	const app = new Studio(io, { base: "https://ws-unit.cn-beijing.maas.aliyuncs.com" }, cloud);
	await app.init();
	app.binding = { ready: true };
	await app.run("grant", { allow: true });
	app.state.session = "sid";
	await app.run("poll");
	await app.run("poll");
	await app.run("poll");
	assert.equal(sent.length, 2);
	assert.equal(sent[0][0].type, "function_call_output");
	assert.deepEqual(sent[1][0].content[1], { type: "image", file_id: "file-id" });
	await app.run("grant", { allow: false });
	await assert.rejects(app.run("poll"));
});
