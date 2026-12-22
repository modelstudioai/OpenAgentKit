import { Assistant, provision, setupPlan } from "./assistant.js";
import { b64, Cloud } from "./cloud.js";
import { ensure, grantable, id, modes, safe, scopedKey, selectionFrames } from "./domain.js";
import { exposeJob, Queue } from "./jobs.js";

const viewAsset = ({ id: aid, kind, label, name, seconds, thumb, detected }) => ({
	id: aid,
	kind,
	label,
	name,
	seconds,
	thumb,
	detected,
});
const newStore = () => ({ grant: false, jobs: [], session: null });
export class Studio {
	constructor(io, config, cloud) {
		this.io = io;
		this.config = config;
		this.cloud = cloud || (config.key ? new Cloud(config) : null);
		this.visionQueue = [];
		this.assets = new Map();
		this.state = newStore();
		this.ma = { messages: [], approvals: [] };
		this.epoch = id();
	}
	async init() {
		const ctx = await this.io.current().catch(() => null);
		this.ctx = ctx;
		this.binding = this.config.base ? (await this.io.get("binding")) || null : null;
		if (
			this.binding?.base !== this.config.base ||
			this.binding?.model !== this.config.model ||
			this.binding?.identity !== this.config.identity
		)
			this.binding = null;
		if (!ctx || !grantable(ctx)) return;
		this.scope = scopedKey(ctx, this.config.base);
		this.key = "project-" + ctx.guid + "-" + (this.config.identity || "local");
		const stored = await this.io.get(this.key);
		if (stored?.scope === this.scope) this.state = stored;
		if (this.state.identity !== this.config.identity) {
			this.state.grant = false;
			this.state.session = null;
			this.state.identity = this.config.identity;
		}
		const guard = async () => {
			const now = await this.io.current();
			ensure(
				this.live !== false && scopedKey(now, this.config.base) === this.scope && now.sequenceId === ctx.sequenceId,
				"工程或序列已变更，请刷新面板。",
			);
			return now;
		};
		this.guard = guard;
		this.queue = new Queue({
			io: this.io,
			cloud: this.cloud,
			guard,
			assets: this.assets,
			folder: () => this.io.outputFolder(ctx),
			jobs: this.state.jobs,
			save: () => this.save(),
		});
		this.folder = (await this.io.outputFolder(ctx).catch(() => null))?.name;
	}
	async save() {
		await this.io.put(this.key, { ...this.state, scope: this.scope });
	}
	async changed() {
		const ctx = await this.io.current().catch(() => null);
		return ctx?.path !== this.ctx?.path || ctx?.guid !== this.ctx?.guid || ctx?.sequenceId !== this.ctx?.sequenceId;
	}
	view() {
		const { ctx, config, state } = this;
		return {
			epoch: this.epoch,
			project: ctx?.name,
			sequence: ctx?.seq,
			ready: !!this.queue,
			folder: this.folder,
			base: config.base,
			connected: !!this.cloud,
			model: config.model,
			grant: state.grant,
			hasMA: !!this.binding?.ready,
			session: !!state.session,
			jobs: state.jobs.map(exposeJob),
			ma: this.ma,
			draft: this.draft,
			action: this.action,
		};
	}
	add(list) {
		for (const a of list) this.assets.set(a.id, a);
		return list.map(viewAsset);
	}
	async take(mode) {
		ensure(["playhead", "in", "out", "pair"].includes(mode), "未知取材方式。");
		const result = await this.io.capture(this.ctx, mode, this.guard);
		await this.guard();
		return { assets: this.add(result.assets), gap: result.gap };
	}
	async local(name, args) {
		await this.guard();
		ensure(this.state.grant, "工程未授权。");
		this.action = name;
		switch (name) {
			case "read_sequence_context": {
				const x = await this.io.selection(this.ctx);
				let gap = null;
				try {
					gap = selectionFrames(x.clips, x.frame).gap;
				} catch {}
				return {
					fps: 1 / x.frame,
					playhead: x.playhead,
					gap,
					clips: x.clips.map(({ start, end, track, video }) => ({ start, end, track, video })),
				};
			}
			case "capture_frame": {
				ensure(this.captures < 4, "本轮已提取足够画面。");
				this.captures++;
				const r = await this.take(args.source);
				this.currentMedia.push(...r.assets.map((a) => a.id));
				if (!this.seenSources.has(args.source) && !this.autoSent) {
					this.seenSources.add(args.source);
					this.visionQueue.push(...r.assets.map((a) => a.id));
				}
				return { gap: r.gap, assets: r.assets.map((a) => ({ id: a.id, label: a.label })) };
			}
			case "get_generation_status":
				return this.state.jobs.slice(0, 10).map(({ mode, state }) => ({ mode, state }));
			case "list_project_media":
				return this.currentMedia.map((k) => ({ id: k, type: this.assets.get(k)?.kind }));
			case "prepare_generation_draft": {
				ensure(
					Object.hasOwn(modes, args.mode) &&
						typeof args.prompt === "string" &&
						args.prompt.trim() &&
						args.prompt.length <= 5000 &&
						Array.isArray(args.asset_ids) &&
						args.asset_ids.every((k) => this.currentMedia.includes(k) && this.assets.has(k)),
					"草稿包含未知的素材或模式。",
				);
				this.draft = {
					mode: args.mode,
					prompt: args.prompt,
					media: args.asset_ids.map((k) => viewAsset(this.assets.get(k))),
					duration: args.duration || 5,
				};
				return { prepared: true, submitted: false };
			}
			default:
				throw new Error("未授权的工具。");
		}
	}
	async assistant() {
		ensure(this.state.grant && this.binding?.ready, "先准备 MA 并授权当前工程。");
		const guard = async () => {
			await this.guard();
			ensure(this.state.grant, "此工程授权已撤销。");
		};
		if (!this.agent) {
			const agent = new Assistant(
				this.cloud,
				(name, args) => this.local(name, args),
				guard,
				async (session) => {
					this.state.session = session;
					await this.save();
				},
				(url, event) => this.queue.mcpImage(url, event),
			);
			await agent.open(this.binding, this.state.session);
			this.agent = agent;
			this.currentMedia = [];
			this.captures = 0;
			this.seenSources = new Set();
		}
		return this.agent;
	}
	async run(op, data = {}) {
		if (op === "test") {
			ensure(this.cloud, "请先设置百炼连接。");
			const status = [];
			try {
				await this.cloud.ma("/agents?limit=1");
				status.push("MA 已连接");
			} catch (e) {
				status.push("MA · " + safe(e.message));
			}
			try {
				const names = await this.cloud.listTools();
				status.push("可用图片工具 " + names.length + "/3 " + names.join("、"));
			} catch (e) {
				status.push("MCP · " + safe(e.message));
			}
			return status.join("。");
		}
		ensure(this.queue, "请打开并保存工程，再刷新面板。");
		await this.guard();
		if (
			![
				"grant",
				"newChat",
				"choose",
				"take",
				"pick",
				"addUrl",
				"preview",
				"reuse",
				"import",
				"forget",
				"cancel",
			].includes(op)
		)
			ensure(this.cloud, "请先设置百炼连接。");
		const q = this.queue;
		const job = this.state.jobs.find((j) => j.id === data.id);
		switch (op) {
			case "choose":
				this.folder = (await this.io.outputFolder(this.ctx, true))?.name;
				return;
			case "pick":
				return this.add(await this.io.pick(this.ctx, data.method, this.guard));
			case "take":
				return this.take(data.mode);
			case "addUrl": {
				ensure(/^https:\/\/[a-z0-9.-]+\.[a-z]+\/[^\s]+$/i.test(data.url), "请输入以 HTTPS 开头的图片链接。");
				return this.add([
					{ id: id(), kind: "image", name: "远程图片", label: data.url.split("?")[0].slice(8, 86), url: data.url },
				]);
			}
			case "forget": {
				const a = this.assets.get(data.id);
				this.assets.delete(data.id);
				q.drafts.clear();
				if (a?.temporary) await a.file.delete().catch(() => {});
				return;
			}
			case "review":
				ensure(this.folder, "请先选择作品保存文件夹。");
				return q.review(data);
			case "confirm":
				return q.confirm(data.token);
			case "cancel":
				q.drafts.clear();
				this.setup = null;
				return;
			case "refresh":
				return q.refresh(data.id);
			case "import":
				return q.importJob(job);
			case "reuse":
				ensure(job?.path, "作品不可用。");
				return this.add([await this.io.asset(await this.io.pathEntry(job.path))]);
			case "preview": {
				ensure(job?.path, "作品不可用。");
				const file = await this.io.pathEntry(job.path);
				ensure((await file.getMetadata()).size <= 48 * 1024 * 1024, "超过 48 MB，请导入素材箱查看。");
				const mime = {
					jpg: "image/jpeg",
					png: "image/png",
					webp: "image/webp",
					mp4: "video/mp4",
					mov: "video/quicktime",
				}[job.format];
				return "data:" + mime + ";base64," + b64(await this.io.read(file));
			}
			case "grant": {
				this.state.grant = !!data.allow;
				this.agent = null;
				this.visionQueue = [];
				this.draft = null;
				this.ma = { messages: [], approvals: [] };
				if (!data.allow) {
					this.state.session = null;
					this.currentMedia = [];
				}
				await this.save();
				return;
			}
			case "newChat": {
				this.agent = null;
				this.visionQueue = [];
				this.state.session = null;
				this.ma = { messages: [], approvals: [] };
				this.draft = null;
				await this.save();
				return;
			}
			case "setup": {
				this.setup = { ...(await setupPlan(this.cloud, this.config.model)), token: id() };
				return this.setup;
			}
			case "provision": {
				const s = this.setup;
				this.setup = null;
				ensure(s?.token && s.token === data.token, "初始化计划已失效。");
				const record = async (binding, ready = false) => {
					this.binding = { ...binding, ready, base: this.config.base, identity: this.config.identity };
					await this.io.put("binding", this.binding);
				};
				const created = await provision(this.cloud, s, this.guard, record);
				await record(created, true);
				return;
			}
			default:
				return this.chat(op, data);
		}
	}
	async chat(op, data) {
		switch (op) {
			case "send": {
				ensure(data.text?.trim() && !this.ma.approvals.length, "请先处理待审批任务并输入消息。");
				const a = await this.assistant();
				this.draft = null;
				this.action = null;
				this.captures = 0;
				this.seenSources = new Set();
				this.autoSent = false;
				this.visionQueue = [];
				this.currentMedia = data.ids.filter((k) => this.assets.has(k));
				const images = data.vision
					? this.currentMedia.map((k) => this.assets.get(k)).filter((x) => x.kind === "image" && x.read)
					: [];
				ensure(!data.vision || images.length > 0, "先从播放头或本地添加要分析的图片。");
				await a.send(data.text, images);
				this.ma.busy = true;
				return;
			}
			case "poll": {
				ensure(this.state.session, "尚未创建对话。");
				const a = await this.assistant();
				const state = await a.poll();
				if (this.visionQueue.length && state.canAttach && !this.autoSent) {
					const ids = this.visionQueue.splice(0);
					this.autoSent = true;
					const frames = ids.map((k) => this.assets.get(k)).filter(Boolean);
					if (frames.length) {
						await a.send(
							"以下为刚才请求的序列参考画面，顺序为 " +
								ids.join("、") +
								"。结合画面完成先前要求并准备最终草稿，无需再次取帧。",
							frames,
						);
						state.busy = true;
					}
				}
				this.ma = {
					...state,
					approvals: state.approvals.map((c) => ({
						name: c.name,
						batch_id: c.batch_id,
						call_id: c.call_id,
						arguments: safe(c.arguments && typeof c.arguments === "string" ? c.arguments : JSON.stringify(c.arguments)),
					})),
				};
				this.approvals = state.approvals;
				return;
			}
			case "approve": {
				const batch = this.approvals;
				ensure(batch?.length && data.batch === batch[0].batch_id, "审批发生了变化，请刷新。");
				if (data.allow)
					ensure(
						this.ma.approvals.every(
							(c, i) =>
								c.arguments ===
								(typeof batch[i].arguments === "string" ? batch[i].arguments : JSON.stringify(batch[i].arguments)),
						),
						"参数过长或包含敏感内容，请拒绝后改为手动生成。",
					);
				const a = await this.assistant();
				await a.approve(batch, data.allow);
				this.approvals = null;
				this.ma.approvals = [];
				this.ma.busy = true;
				return;
			}
			default:
				throw new Error("不支持的操作。");
		}
	}
}
