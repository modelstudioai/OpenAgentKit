import { type FileIntent, fileIntent } from "./file-intent.ts";
import { type WriteTarget, WriteTargetSchema } from "./write-target.ts";

const confirm = { location: "confirm", source: "inferred" } as const;
const local = /本机|本地|我(?:的)?电脑|电脑上|当前授权(?:项目|目录)|本台电脑/u;
const cloud = /云端|沙箱|云上|上传(?:的)?附件|\/mnt\/session\//u;

function side(text: string) {
	if (local.test(text)) return cloud.test(text) ? "confirm" : "local";
	if (cloud.test(text)) return "cloud";
}

function location({ object, lead, origin }: FileIntent) {
	// “在云端生成本机环境报告”中的本机是主题。紧邻动作的明确位置优先于正文。
	const prefix = /(?:在|往|向)(本机|本地|我(?:的)?电脑|电脑上|云端|沙箱|云上)(?:项目|根目录|目录|上|里|中)*$/u.exec(
		lead,
	);
	const where = prefix && side(prefix[0]);
	const explicit = side(object);
	if (explicit === "confirm" || /同目录|旁边|原目录|各自|分别|两份|两边|两端/u.test(object)) return "confirm";
	if (where) {
		if (
			explicit &&
			explicit !== where &&
			/\/mnt\/session\/|^(?:到|至|在|往|向)|^(?:本机|云端|本地|沙箱)\s/u.test(object)
		)
			return "confirm";
		return where;
	}
	if (explicit) return explicit;
	// 仅明确引用当前项目时沿用本机。来源文件本身不决定另存位置。
	if (
		side(origin) === "local" &&
		!/附件|上传/u.test(origin) &&
		/这里|这儿|该项目|当前项目|项目(?:的)?根目录|工作区根目录|本机工具/u.test(lead + object)
	)
		return "local";
}

function targetPath(text: string) {
	// 文件名带空格时只接受完整引号。不能从“本周 TODO.md”截出另一个文件 TODO.md。
	const names = [...text.matchAll(/(?<![\p{L}\p{N}_./-])[\p{L}\p{N}_./-]+\.[a-z][\w-]{0,15}(?![\w.-])/giu)];
	const [name] = names;
	if (names.length > 1 || /[\\:*?~$%]|\p{Cc}/u.test(text)) return false;
	if (!name) return /\.[a-z][\w-]*\b/iu.test(text) ? false : undefined;
	const quoted = /(?:“([^”]+)”|‘([^’]+)’|「([^」]+)」|"([^"]+)"|'([^']+)'|`([^`]+)`)/gu;
	for (const match of text.matchAll(quoted)) {
		const path = match.slice(1).find(Boolean);
		if (path?.endsWith(name[0])) return path.replace(/^\.\//u, "");
	}
	const before = text.slice(0, name.index).trim();
	const after = text.slice(name.index + name[0].length);
	if (
		before &&
		!/(?:的|到|至|在|为|目录|文件|这里|这儿|本机|本地|云端|沙箱|项目|电脑|说明|报告|清单|：)$/u.test(before)
	)
		return false;
	if (after && !/^(?:\s|的|中|里|内|上|并|按|即可|仅|内容)/u.test(after)) return false;
	// 文件名中的“本机”“云端”“文件”等都是名称的一部分。边界不明时不猜前缀。
	return name[0].replace(/^\.\//u, "");
}

/** 只根据本条用户消息收紧范围。MA 仍须提交实际工具和文件路径，由审批、派发和回填独立核对。 */
export function inferWriteTarget(text: string): WriteTarget | undefined {
	const intent = fileIntent(text);
	if (!intent) return;
	if (typeof intent === "string") return { location: intent, source: "inferred" };
	const path = targetPath(intent.object);
	if (path === false) return confirm;
	// 方位只取文件名以外的文字。保留云端绝对路径的目录作为位置依据。
	const object = path
		? intent.object.replace(path, path.startsWith("/mnt/session/") ? "/mnt/session/" : "")
		: intent.object;
	const end = location({ ...intent, object });
	if (!end || end === "confirm") return confirm;
	// 云端相对名称不能决定交付目录，留待实际审批路径核对。
	const selected = end === "cloud" && !path?.startsWith("/") ? undefined : path;
	const result = WriteTargetSchema.safeParse({
		location: end,
		...(selected && { path: selected }),
		source: "inferred",
	});
	return result.success ? result.data : confirm;
}
