import { imageArguments, imageSource } from "./cloud.js";
import { ensure, id, plan, safe } from "./domain.js";
export const active = (j) => ["queued", "running", "download"].includes(j.state);
export function exposeJob(j) {
	const { id: jobId, mode, number, state, error, format, imported, created, task, resolution, group } = j;
	return { id: jobId, mode, number, state, error, format, imported, created, task, resolution, group };
}
export class Queue {
	constructor({ io, cloud, guard, folder, save, assets, jobs }) {
		Object.assign(this, { io, cloud, guard, folder, save, assets, jobs });
		this.drafts = new Map();
	}
	async review(draft) {
		await this.guard();
		this.drafts.clear();
		const batch = plan(draft, (k) => this.assets.get(k));
		const token = id();
		this.drafts.set(token, { batch, expires: Date.now() + 10 * 60 * 1000 });
		return { ...batch, token };
	}
	async prepareMedia(batch) {
		if (batch.image) {
			const available = await this.cloud.listTools();
			const tool = this.cloud.catalog.find(
				(t) =>
					available.includes(t.name) &&
					t.name ===
						{ gen: "bailian_image_gen", retouch: "bailian_image_edit", fusion: "bailian_image_fusion" }[batch.mode],
			);
			ensure(tool, "当前工作空间未开放此图片工具。");
			imageArguments(
				batch,
				"",
				batch.media.map(() => ""),
				tool.inputSchema,
			);
		}
		const urls = [];
		for (const item of batch.media) {
			await this.guard();
			const asset = this.assets.get(item.id);
			if (asset.url) {
				urls.push(asset.url);
				continue;
			}
			const data = await asset.read();
			if (batch.image) {
				ensure(data.byteLength < 5 * 1024 * 1024, "本地图片过大，请使用小于 5 MB 的图片或提供 HTTPS 地址。");
				urls.push(imageSource(asset, data));
			} else if (item.kind === "image" && data.byteLength < 4 * 1024 * 1024) urls.push(imageSource(asset, data));
			else urls.push(await this.cloud.upload(asset, data, this.guard));
		}
		return urls;
	}
	async confirm(token) {
		const entry = this.drafts.get(token);
		this.drafts.delete(token);
		ensure(entry && Date.now() < entry.expires, "本批确认已失效，请重新核对。");
		const { batch } = entry;
		await this.guard();
		ensure(await this.folder(), "请先选择保存作品的文件夹。");
		const urls = await this.prepareMedia(batch);
		const created = Date.now();
		for (const [offset, item] of batch.items.entries()) {
			await this.guard();
			const job = {
				id: item.id,
				mode: batch.mode,
				group: token,
				number: offset + 1,
				created,
				state: "unknown",
				format: batch.image ? "png" : batch.params.output_format,
				resolution: batch.params.resolution,
			};
			this.jobs.unshift(job);
			await this.save();
			try {
				await this.guard();
				if (batch.image) {
					job.url = await this.cloud.image(batch, item.prompt, urls);
					job.state = "download";
				} else {
					job.task = await this.cloud.submit(batch, item.prompt, urls);
					job.state = "queued";
				}
			} catch (e) {
				job.error = safe(e.message);
				if (e.http >= 400 && e.http < 500 && e.http !== 408) job.state = "failed";
				await this.save();
				throw new Error(
					"第 " +
						job.number +
						" 项" +
						(job.state === "failed" ? "被拒绝" : "受理情况未知") +
						"，本批剩余项已暂停。" +
						job.error,
				);
			}
			await this.save();
		}
	}
	async mcpImage(url, event) {
		if (this.jobs.some((j) => j.event === event)) return;
		this.jobs.unshift({
			id: id(),
			event,
			mode: "gen",
			created: Date.now(),
			state: "download",
			url,
			format: "png",
			number: 1,
		});
		await this.save();
	}
	async updateStatus(j) {
		if (!j.task || j.url) return;

		const result = await this.cloud.status(j.task);
		if (result.task_status === "SUCCEEDED") {
			ensure(result.video_url, "结果链接不可用，请在百炼查看任务。");
			j.url = result.video_url;
			j.state = "download";
			if (result.last_frame_url) await this.mcpImage(result.last_frame_url, "last-" + j.task);
		} else if (["FAILED", "CANCELED", "UNKNOWN", "CANCELLED"].includes(result.task_status)) {
			j.state = result.task_status === "UNKNOWN" ? "unknown" : "failed";
			j.error = safe(result.code || result.task_status);
		} else j.state = result.task_status === "RUNNING" ? "running" : "queued";
	}
	checkImage(j, bytes) {
		if (j.format === "png") {
			const b = new Uint8Array(bytes);
			if (b[0] === 255 && b[1] === 216) j.format = "jpg";
			else if (b[0] === 82 && b[1] === 73) j.format = "webp";
			else ensure(b[0] === 137 && b[1] === 80, "未取得有效图片，停止保存。");
		}
	}
	async check(j) {
		await this.updateStatus(j);
		if (j.url) {
			const folder = await this.folder();
			ensure(folder, "请选择输出文件夹。");
			const bytes = await this.cloud.download(j.url);
			await this.guard();
			this.checkImage(j, bytes);
			const file = await this.io.write(folder, "HappyWan-" + j.id + "-" + id() + "." + j.format, bytes);
			j.path = file.nativePath;
			j.state = "ready";
			delete j.url;
		}
	}
	async refresh(single) {
		for (const j of [...this.jobs]) {
			if (single ? j.id !== single || j.path || (!j.task && !j.url) : !active(j)) continue;
			await this.guard();
			try {
				j.error = undefined;
				await this.check(j);
			} catch (e) {
				j.error = safe(e.message);
				j.state = j.url ? "downloadError" : "queryError";
			}
			await this.save();
		}
	}
	async importJob(job) {
		ensure(
			job?.path && job.state === "ready" && !job.imported && !job.importPending,
			"此作品已导入或不可用，请核对工程。",
		);
		job.importPending = true;
		await this.save();
		try {
			const ctx = await this.guard();
			await this.io.importMedia(ctx, job.path);
			job.imported = true;
		} finally {
			job.importPending = false;
			await this.save();
		}
	}
}
