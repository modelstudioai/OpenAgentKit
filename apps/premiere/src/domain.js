export const modes = {
	text: "文生视频",
	first: "首帧",
	last: "尾帧",
	pair: "首尾帧",
	reference: "多模态参考",
	edit: "视频编辑",
	before: "向前延长",
	after: "向后延长",
	gen: "文生图",
	retouch: "单图编辑",
	fusion: "多图融合",
};
export const tools = { gen: "bailian_image_gen", retouch: "bailian_image_edit", fusion: "bailian_image_fusion" };
export const rates = { "480P": 0.3, "720P": 0.6, "1080P": 1.2 };
export const ratios = ["adaptive", "16:9", "9:16", "1:1", "4:3", "3:4", "21:9"];
export const defaults = {
	mode: "text",
	prompt: "",
	duration: 5,
	ratio: "adaptive",
	resolution: "480P",
	count: 1,
	audio: true,
	format: "mp4",
	watermark: false,
	lastFrame: false,
	media: [],
	size: "1328*1328",
	unit: "",
};
export const id = () => Date.now().toString(36) + "-" + Math.random().toString(36).slice(2, 11);
export const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
export function ensure(value, message) {
	if (!value) throw new Error(message);
}
export function origin(raw) {
	const domain = String(raw)
		.trim()
		.toLowerCase()
		.replace(/^https:\/\//, "")
		.replace(/\/+$/, "");
	ensure(
		/^ws-[a-z0-9-]+\.cn-beijing\.maas\.aliyuncs\.com$/.test(domain),
		"请填写北京工作空间域名，不含 API 路径、查询参数或端口。",
	);
	return "https://" + domain;
}
export const safe = (text) =>
	String(text || "操作失败，请核对连接和权限。")
		.replace(/sk-[\w-]+|bearer\s+\S+|https?:\/\/[^\s"<>]+[?][^\s"<>]+|(?:\/Users\/|\/Volumes\/)[^\n]+/gi, "[已隐藏]")
		.slice(0, 400);
export function mediaKind(name) {
	const ext = name.toLowerCase().split(".").pop();
	if (["jpg", "png", "jpeg", "webp", "bmp"].includes(ext)) return "image";
	if (["mp4", "mov"].includes(ext)) return "video";
	if (["wav", "mp3"].includes(ext)) return "audio";
	throw new Error("请使用 JPG、PNG、WebP、BMP、MP4、MOV、WAV 或 MP3。");
}
export function checkSize(kind, length) {
	const mb = { image: 30, video: 200, audio: 15 }[kind];
	ensure(length > 0 && length <= mb * 1024 * 1024, "文件为空或超过 " + mb + " MB。");
}
export const visualRole = (m, i, k) =>
	m === "first" || (m === "pair" && i === 0)
		? "first_frame"
		: m === "last" || m === "pair"
			? "last_frame"
			: "reference_" + k;
export const isExtend = (m) => ["before", "after"].includes(m);
function validateMedia(m, media) {
	const n = media.length;
	const of = (kind) => media.filter((a) => a.kind === kind);
	const duration = (kind) => of(kind).reduce((acc, a) => acc + a.seconds, 0);
	const pics = of("image").length,
		clips = of("video").length;
	const audio = of("audio").length;
	if (["text", "gen"].includes(m)) ensure(!n, "纯文字生成请先移除素材。");
	if (["first", "last", "retouch"].includes(m)) ensure(pics === 1 && n === 1, "请添加一张图片。");
	if (m === "pair") ensure(pics === 2 && n === 2, "按顺序添加首帧、尾帧两张图片。");
	if (m === "fusion") ensure(pics >= 2 && pics === n, "融合至少需要两张图片。");
	if (["reference", "edit"].includes(m))
		ensure(n > 0 && pics <= 50 && clips <= 10 && audio <= 10, "请添加素材，最多 50 张图、10 段视频和 10 段音频。");
	if (m === "edit") ensure(clips >= 1, "编辑模式至少需要一段视频。");
	if (isExtend(m)) ensure(clips === 1 && n === 1, "请选择一段待延长视频。");
	ensure(duration("audio") <= 45 && duration("video") <= 45, "视频和音频各自总时长不能超过 45 秒。");
	return duration("video");
}
function secondsFor(m, d, image) {
	const seconds = m === "edit" ? -1 : Number(d.duration);
	ensure(
		image || seconds === -1 || (Number.isInteger(seconds) && seconds >= 2 && seconds <= 45),
		"时长可选智能或 2 至 45 整秒。",
	);
	ensure(
		image || (Object.hasOwn(rates, d.resolution) && ratios.includes(d.ratio) && ["mp4", "mov"].includes(d.format)),
		"视频参数有误。",
	);
	return seconds;
}
function promptsFor(d) {
	const prompts = d.prompt
		.split(/\n\s*---\s*\n/)
		.map((t) => t.trim())
		.filter(Boolean);
	ensure(
		prompts.length && prompts.every((p) => p.length <= 5000),
		"每组输入 1 至 5000 字提示词，用单独一行 --- 分组。",
	);
	ensure(
		Number.isInteger(d.count) && d.count >= 1 && d.count <= 20 && prompts.length * d.count <= 60,
		"每组 1 至 20 条，每批最多 60 条。",
	);
	return prompts;
}
export function plan(d, lookup) {
	const m = d.mode;
	ensure(Object.hasOwn(modes, m), "请选择创作模式。");
	const image = Object.hasOwn(tools, m);
	const media = d.media.map((item) => {
		const a = lookup(item.id);
		ensure(a, "素材已失效，请重新选择。");
		const seconds = a.kind === "image" ? 0 : Number(a.seconds || item.seconds);
		ensure(a.kind === "image" || (seconds >= 2 && seconds <= 45), "请核对每条视频或音频的时长（2 至 45 秒）。");
		return { id: a.id, name: a.name, kind: a.kind, seconds, label: a.label, thumb: a.thumb };
	});
	const videoSeconds = validateMedia(m, media);
	const seconds = secondsFor(m, d, image);
	const prompts = promptsFor(d);
	const items = prompts.flatMap((prompt) => Array.from({ length: d.count }, () => ({ prompt, id: id() })));
	const input = videoSeconds * items.length;
	const output = seconds === -1 ? (m === "edit" ? input : items.length * 45) : seconds * items.length;
	const unit = image ? Number(d.unit) : rates[d.resolution];
	const price = unit > 0 && Number.isFinite(unit) ? (unit * (image ? items.length : input + output)).toFixed(2) : null;
	return {
		image,
		items,
		media,
		prompts,
		input,
		output: image ? 0 : output,
		approx: seconds === -1,
		price,
		params: parameters(image, d, m, seconds),
		mode: m,
	};
}
export function videoBody(batch, prompt, urls) {
	const m = batch.mode;
	const prefix = isExtend(m) ? "将视频1向" + (m === "before" ? "前" : "后") + "延长，" : "";
	const media = batch.media.map((a, i) => ({ type: visualRole(m, i, a.kind), url: urls[i] }));
	return {
		model: "happywan",
		input: { prompt: prefix + prompt, ...(media.length ? { media } : {}) },
		parameters: batch.params,
	};
}
export function selectionFrames(list, frame) {
	const clips = list.filter((x) => x.video).sort((a, b) => a.start - b.start);
	ensure(clips.length === 2 && clips[0].end <= clips[1].start, "请选中前后两个不重叠的视频镜头。");
	const [a, b] = clips;
	return { left: Math.max(a.start, a.end - frame), right: b.start, gap: Number((b.start - a.end).toFixed(4)) };
}
export function scopedKey(project, endpoint) {
	return JSON.stringify([project.guid, project.path, endpoint]);
}
export function grantable(project) {
	return Boolean(project.path && project.guid && project.guid !== "[object Object]");
}

function parameters(image, d, m, seconds) {
	return image
		? { size: d.size }
		: {
				resolution: d.resolution,
				ratio: m === "edit" || isExtend(m) ? "adaptive" : d.ratio,
				duration: seconds,
				reference_task_type: m === "edit" ? "edit" : isExtend(m) ? "extend" : "auto",
				audio: !!d.audio,
				output_format: d.format,
				watermark: !!d.watermark,
				return_last_frame: !!d.lastFrame,
			};
}
