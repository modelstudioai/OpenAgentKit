import { imageSource } from "./cloud.js";
import { checkSize, ensure, grantable, id, mediaKind, selectionFrames, wait } from "./domain.js";

const time = (t) => Number(t.seconds);
const fileTypes = ["jpg", "jpeg", "png", "webp", "bmp", "mp4", "mov", "wav", "mp3"];
const binary = (file, format) => file.read({ format });
const bytesToText = (bytes) => {
	if (typeof bytes === "string") return bytes;
	if (typeof TextDecoder !== "undefined") return new TextDecoder().decode(bytes);
	return decodeURIComponent(Array.from(new Uint8Array(bytes), (b) => "%" + b.toString(16).padStart(2, "0")).join(""));
};
export function premiere(pp, uxp) {
	const { localFileSystem: fs, secureStorage, formats } = uxp.storage;
	const get = async (key) => {
		const bytes = await secureStorage.getItem(key);
		return bytes?.length ? JSON.parse(bytesToText(bytes)) : null;
	};
	const put = (key, data) => secureStorage.setItem(key, JSON.stringify(data));
	const pathEntry = (path) => fs.getEntryWithUrl("file:" + path);
	const read = (file) => binary(file, formats.binary);
	async function current() {
		const project = await pp.Project.getActiveProject();
		ensure(project, "请打开并保存 Premiere 工程。");
		const sequence = await project.getActiveSequence();
		return {
			project,
			sequence,
			guid: project.guid?.toString(),
			path: project.path,
			name: project.name,
			seq: sequence?.name || "",
			sequenceId: sequence?.guid?.toString() || "",
		};
	}
	async function selection(ctx) {
		const seq = ctx.sequence;
		ensure(seq, "请先打开一个序列。");
		const group = await seq.getSelection();
		const list = group ? await group.getTrackItems() : [];
		const clips = [];
		for (const item of list) {
			const video =
				typeof item.createAddVideoTransitionAction === "function" || /VideoClip/i.test(item.constructor?.name || "");
			clips.push({
				video,
				item,
				start: time(await item.getStartTime()),
				end: time(await item.getEndTime()),
				track: await item.getTrackIndex(),
			});
		}
		const frame = Number(await seq.getTimebase()) / 254016000000;
		ensure(frame > 0 && frame < 1, "无法识别序列帧率。");
		return { clips, frame, playhead: time(await seq.getPlayerPosition()) };
	}
	async function asset(file, label, seconds = 0) {
		ensure(file?.isFile, "素材不可用。");
		const kind = mediaKind(file.name);
		checkSize(kind, (await file.getMetadata()).size);
		const bytes = kind === "image" ? await read(file) : null;
		return {
			id: id(),
			file,
			name: file.name,
			kind,
			label: label || file.name,
			seconds,
			thumb: bytes && bytes.byteLength < 5 * 1024 * 1024 ? imageSource(file, bytes) : null,
			read: async () => {
				const data = bytes || (await read(file));
				checkSize(kind, data.byteLength);
				return data;
			},
		};
	}
	async function produced(folder, name, timeout, guard) {
		const until = Date.now() + timeout;
		let previous = 0;
		while (Date.now() < until) {
			await wait(300);
			await guard();
			const entries = await folder.getEntries();
			const found = entries.find(
				(x) => x.name.toLowerCase() === name.toLowerCase() || x.name.toLowerCase() === name.toLowerCase() + ".jpg",
			);
			if (!found) continue;
			const size = (await found.getMetadata()).size;
			if (size > 0 && previous === size) return found;
			previous = size;
		}
		throw new Error("Premiere 未返回导出文件，请检查序列和导出权限。");
	}
	async function frame(ctx, seconds, label, guard) {
		await guard();
		const seq = ctx.sequence;
		ensure(seq, "请先打开一个序列。");
		const rect = await seq.getFrameSize();
		const scale = Math.min(1, 1280 / Math.max(rect.width, rect.height));
		const folder = await fs.getTemporaryFolder();
		const name = "frame-" + id() + ".jpg";
		// Some Premiere builds expect only the basename, others document a full path.
		let file;
		for (const filename of [name, folder.nativePath + "/" + name]) {
			await guard();
			try {
				const ok = await pp.Exporter.exportSequenceFrame(
					seq,
					pp.TickTime.createWithSeconds(seconds),
					filename,
					folder.nativePath + "/",
					Math.round(rect.width * scale),
					Math.round(rect.height * scale),
				);
				if (ok !== false) {
					file = await produced(folder, name, 5500, guard);
					break;
				}
			} catch {
				await guard();
			}
		}
		ensure(file, "未取得序列画面，请先导出一帧再选择本地文件。");
		const copy = await asset(file, label + " · " + seconds.toFixed(2) + "s");
		copy.temporary = true;
		return copy;
	}
	async function capture(ctx, mode, guard) {
		if (mode === "playhead") {
			ensure(ctx.sequence, "请先打开一个序列。");
			const seconds = time(await ctx.sequence.getPlayerPosition());
			return { assets: [await frame(ctx, seconds, "播放头", guard)] };
		}
		const { clips, frame: step } = await selection(ctx);
		if (mode === "pair") {
			const s = selectionFrames(clips, step);
			const a = await frame(ctx, s.left, "前镜尾帧", guard);
			const b = await frame(ctx, s.right, "后镜首帧", guard);
			return { assets: [a, b], gap: s.gap };
		}
		const video = clips.filter((c) => c.video);
		ensure(video.length === 1, "请只选择一个视频片段。");
		const seconds = mode === "in" ? video[0].start : Math.max(video[0].start, video[0].end - step);
		return {
			assets: [await frame(ctx, seconds, mode === "in" ? "片头" : "片尾", guard)],
		};
	}
	async function exportClip(ctx, guard) {
		const { clips } = await selection(ctx);
		const videos = clips.filter((c) => c.video);
		ensure(videos.length === 1, "请选择一个视频片段，或手动选择已导出的文件。");
		const item = videos[0].item;
		const manager = pp.EncoderManager.getManager();
		ensure(
			manager.isAMEInstalled && pp.EncoderManager.EXPORT_AREA_IN_TO_OUT != null,
			"当前版本无法可靠截取。请在 Premiere 导出所选范围后添加本地文件。",
		);
		const input = pp.ClipProjectItem.cast(await item.getProjectItem());
		const start = await item.getInPoint(),
			end = await item.getOutPoint();
		const seconds = time(end) - time(start);
		ensure(
			!(await item.isSpeedReversed()) &&
				Math.abs(seconds - (videos[0].end - videos[0].start)) < 0.001 &&
				seconds >= 2 &&
				seconds <= 45,
			"变速、倒放或时长不符，请手动导出 2 至 45 秒的片段。",
		);
		ensure(!(await input.isSequence()), "嵌套序列请手动导出。");
		const source = await input.getMediaFilePath();
		ensure(source, "嵌套序列请手动导出。");
		const preset = await fs.getFileForOpening({ types: ["epr"] });
		if (!preset) return [];
		await guard();
		const folder = await fs.getTemporaryFolder();
		const name = "clip-" + id() + ".mp4";
		const ok = await manager.encodeFile(
			source,
			folder.nativePath + "/" + name,
			preset.nativePath,
			start,
			end,
			pp.EncoderManager.EXPORT_AREA_IN_TO_OUT,
			true,
			true,
		);
		ensure(ok, "请打开 Media Encoder 或手动导出片段。");
		const file = await produced(folder, name, 90000, guard);
		const data = await read(file);
		const duration = mp4Duration(data);
		ensure(
			duration && Math.abs(duration - seconds) < 0.08,
			"导出时长与选区不符，已阻止上传。请手动导出后选择本地文件。",
		);
		const result = await asset(file, "选区源画面 · " + seconds.toFixed(2) + "s", duration);
		result.temporary = true;
		return [result];
	}
	async function pick(ctx, method, guard) {
		if (method === "clip") return exportClip(ctx, guard);
		let files = [];
		if (method === "bin") {
			const list = await (await pp.ProjectUtils.getSelection(ctx.project)).getItems();
			ensure(list.length, "请先在工程素材箱选中媒体文件。");
			for (const item of list) {
				const path = await pp.ClipProjectItem.cast(item).getMediaFilePath();
				ensure(path, "素材离线或不是普通媒体文件。");
				files.push(await pathEntry(path));
			}
		} else {
			const selected = await fs.getFileForOpening({ types: fileTypes, allowMultiple: true });
			files = selected || [];
		}
		await guard();
		const result = [];
		for (const file of files) {
			const a = await asset(file);
			if (a.kind === "video") {
				a.seconds = mp4Duration(await a.read()) || 0;
				a.detected = !!a.seconds;
			}
			result.push(a);
		}
		return result;
	}
	async function outputFolder(ctx, choose = false) {
		ensure(grantable(ctx), "保存工程后再选择输出目录。");
		const key = "folder-" + ctx.guid;
		if (choose) {
			const folder = await fs.getFolder();
			if (folder) await put(key, { path: ctx.path, dir: folder.nativePath });
		}
		const ref = await get(key);
		if (ref?.path === ctx.path) return pathEntry(ref.dir);
		return null;
	}
	const write = async (folder, name, bytes) => {
		const file = await folder.createFile(name, { overwrite: false });
		await file.write(bytes, { format: formats.binary });
		ensure((await file.getMetadata()).size === bytes.byteLength, "文件保存不完整。");
		return file;
	};
	const importMedia = async (ctx, path) => {
		const folder = (await ctx.project.getInsertionBin()) || (await ctx.project.getRootItem());
		ensure(await ctx.project.importFiles([path], true, folder, false), "Premiere 导入失败，文件已保存在输出目录。");
	};
	return { get, put, current, selection, capture, pick, asset, outputFolder, write, importMedia, pathEntry, read };
}
// Read only the movie header. A partial/fragmented export must not be treated as a confirmed range.
export function mp4Duration(data) {
	try {
		const v = new DataView(data);
		let p = 0;
		while (p + 8 <= v.byteLength) {
			let size = v.getUint32(p),
				header = 8;
			const type = v.getUint32(p + 4);
			if (size === 1) {
				size = v.getUint32(p + 8) * 4294967296 + v.getUint32(p + 12);
				header = 16;
			}
			if (size < header || p + size > v.byteLength) return null;
			if (type === 0x6d6f6f76) {
				p += header;
				continue;
			}
			if (type === 0x6d766864) {
				return readMovieHeader(v, p, header);
			}
			p += size;
		}
	} catch {
		return null;
	}
	return null;
}

function readMovieHeader(v, p, header) {
	const big = v.getUint8(p + header) === 1;
	const offset = p + header + (big ? 20 : 12);
	const length = big ? v.getUint32(offset + 4) * 4294967296 + v.getUint32(offset + 8) : v.getUint32(offset + 4);
	const seconds = length / v.getUint32(offset);
	return Number.isFinite(seconds) && seconds > 0 ? seconds : null;
}
