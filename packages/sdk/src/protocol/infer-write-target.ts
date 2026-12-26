import { type FileIntent, fileIntent, requestsExactCopy } from "./file-intent.ts";
import { type WriteTarget, WriteTargetSchema } from "./write-target.ts";

const local = /本机|本地|我(?:的)?电脑|电脑上|当前授权(?:项目|目录)|本台电脑/u;
const cloud = /云端|沙箱|云上|上传(?:的)?附件|\/mnt\/session\//u;
const relative = /这里|这儿|该项目|当前项目|项目(?:的)?根目录|工作区根目录/u;
const multiple = /同目录|旁边|原目录|各自|分别|两份|两边|两端/u;
const file = /(?<![\w./\\:~-])[\w./\\:~-]+\.[a-zA-Z][\w-]{0,15}(?![\w.-])/g;
const unsafe = /(?:\.\.[/\\]|[\\:*?~$%]|(?:^|\s)\/(?!mnt\/session\/)|\p{Cc})/u;
const confirm = { location: "confirm", source: "inferred" } as const;
const readOnly = { location: "none", source: "inferred" } as const;

function side(text: string) {
	const here = local.test(text);
	const remote = cloud.test(text);
	if (here && remote) return "confirm";
	if (here) return "local";
	if (remote) return "cloud";
}

function targetPath(text: string) {
	// 不从中文、带空格的文件名或 URL 截取一个貌似正常的后缀。
	const matches = [...text.matchAll(file)];
	const [match] = matches;
	if (matches.length > 1 || unsafe.test(text)) return false;
	if (!match) return /\.[a-z][\w-]*\b/iu.test(text) ? false : undefined;
	const before = text.slice(0, match.index);
	const after = text.slice(match.index + match[0].length);
	if (before && !/(?:\s|[的为到入成写在至：“「"'\x60]|目录|文件|这里|这儿|本机|本地|云端|沙箱|项目)$/u.test(before))
		return false;
	if (after && !/^(?:\s|[。，“”」"'\x60,；;]|的|中|里|内|上|并|按|即可|仅|原样|逐字|内容)/u.test(after)) return false;
	if (/[\w./-]\s+$/.test(before) || /[/\\]\s*[^/]*\s+$/.test(before)) return false;
	return match[0].replace(/^\.\//, "");
}

function location({ object, lead, kind, origin }: FileIntent) {
	const explicit = side(object);
	if (explicit) return explicit;
	// “在本机创建 A”中的介词短语指定目的地；“用本机 A 更新 B”中的 A 只提供来源。
	const prefix = lead.match(/(?:在|往|向|至)([^，。；]{1,48})$/u)?.[1];
	if (prefix && !prefix.match(file)) {
		const where = side(prefix);
		if (where) return where;
	}
	if (side(origin) !== "local" || /附件|上传/u.test(origin)) return;
	if (relative.test(object)) return "local";
	if (kind !== "output") return;
	if (/本机|本地项目|电脑|授权目录/u.test(origin)) return "local";
}

function destination(intent: FileIntent): WriteTarget {
	const { object, statement } = intent;
	if (multiple.test(statement)) return confirm;
	const end = location(intent);
	if (!end || end === "confirm") return confirm;
	const path = targetPath(object);
	if (path === false) return confirm;
	// 云端相对文件名不足以锁定交付路径，保留原有审批。
	const selected = end === "cloud" && !path?.startsWith("/") ? undefined : path;
	const result = WriteTargetSchema.safeParse({
		location: end,
		...(selected && { path: selected }),
		source: "inferred",
	});
	return result.success ? result.data : confirm;
}

/** 只根据本条用户消息收紧单文件写入范围。解析出的目标不授予执行权限。 */
export function inferWriteTarget(text: string): WriteTarget | undefined {
	const intent = fileIntent(text);
	if (!intent) return;
	if (intent === "none") return readOnly;
	if (intent === "confirm") return confirm;
	return destination(intent);
}

function cloudCopyPath(intent: FileIntent, selectedCloudPath?: string) {
	const target = destination(intent);
	if (target.location !== "cloud") {
		if (
			!selectedCloudPath ||
			side(intent.object) ||
			relative.test(intent.object) ||
			targetPath(intent.object) === false
		)
			return;
		if (multiple.test(intent.statement)) return;
	}
	const path = selectedCloudPath ?? target.path;
	if (path && WriteTargetSchema.safeParse({ location: "cloud", path }).success) return path;
}

/** 可由用户已确认的云端路径补全交付位置。逐字要求和本机源始终取自原消息。 */
export function inferExactCopy(text: string, selectedCloudPath?: string) {
	const intent = fileIntent(text);
	if (!intent || typeof intent === "string") return;
	if (intent.kind === "edit" && !/更新/u.test(intent.statement)) return;
	if (!requestsExactCopy(intent.clauses) || side(intent.origin) !== "local") return;
	const sourcePath = targetPath(intent.origin);
	if (!sourcePath || !WriteTargetSchema.safeParse({ location: "local", path: sourcePath }).success) return;
	const path = cloudCopyPath(intent, selectedCloudPath);
	if (path) return { sourcePath, targetPath: path };
}
