import { type WriteTarget, WriteTargetSchema } from "./write-target.ts";

const local = /本机|本地|我(?:的)?电脑|电脑上|当前授权(?:项目|目录)|本台电脑/;
const cloud = /云端|沙箱|云上|\/mnt\/session\//;
const relative = /这里|这儿|该项目|当前项目|项目(?:的)?根目录|工作区根目录/;
const output =
	/保存|另存|存成|存为|存到|(?:复制|拷贝)(?:到|为|至)|输出到|写入|写到|写回|写成|写进|生成|创建|新建|导出|落盘|汇总到|整理(?:到|成)|放到|写(?=\s*[\w./])/;
const edit = /修改|编辑|更新|改成|改为|替换/;
const noWrite =
	/(?:不(?:要|允许|需要|得|必|做任何)?|禁止|勿|(?<!分)别)(?:实际|再|在.{1,24}?)?(?:读写|写|保存|修改|编辑|执行|创建|生成|改动|操作|处理|导出)|只读(?:取)?[，。,\s]|只(?:回答|告诉我|解释|询问|提问)/;
const meta =
	/^(?:请|帮我|麻烦|只需|仅需|先|你|\s)*(?:润色|翻译|解释|改写这|复述|举例|如何|怎么|假如|假设|如果|分析这段|总结这段)/;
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
	// 只接受可单独辨认的完整文件名。不能从中文文件、带空格路径或 URL 截下一个后缀。
	const matches = [...text.matchAll(file)];
	const [match] = matches;
	if (matches.length > 1 || unsafe.test(text)) return false;
	if (!match) return;
	const before = text.slice(0, match.index);
	const after = text.slice(match.index + match[0].length);
	if (before && !/(?:\s|[的为到入成写在：“「"'`]|目录|文件|这里|这儿)$/u.test(before)) return false;
	if (after && !/^(?:\s|[。，“”」"'`,；;]|中|里|内|上|并|按|即可|仅)/u.test(after)) return false;
	if (/[\w./-]\s+$/.test(before) || /[/\\]\s*[^/]*\s+$/.test(before)) return false;
	return match[0].replace(/^\.\//, "");
}

function destination(scope: string, clause: string, action: RegExpExecArray) {
	const lead = clause.slice(0, action.index);
	const tail = clause.slice(action.index + action[0].length);
	const editing = edit.test(action[0]);
	const fragment = editing ? lead : tail;
	const location = side(fragment) ?? side(lead.match(/(?:在|往|向|至)([^，。；]{1,48})$/)?.[1] ?? "");
	const origin = side(scope);
	const fromProject = relative.test(clause) || /本机|本地项目|电脑|授权目录/.test(scope);
	if (!location && (!fromProject || origin !== "local" || /附件|上传|导出/.test(scope))) return confirm;
	const end = location ?? origin;
	// “分别列出”可描述输入的分组方式。只有落在保存动作上的多个目的地才需要澄清。
	if (!end || end === "confirm" || /同目录|旁边|原目录|各自|分别|两份|两边|两端/.test(clause)) return confirm;
	const path = targetPath(fragment);
	if (path === false) return confirm;
	// 云端相对名称不足以确定交付目录，保留云端审批卡核对完整路径。
	const selected = end === "cloud" && !path?.startsWith("/") ? undefined : path;
	const parsed = WriteTargetSchema.safeParse({
		location: end,
		...(selected ? { path: selected } : {}),
		source: "inferred",
	});
	return parsed.success ? parsed.data : confirm;
}

/** 识别当前用户明确提出的单文件任务。只缩小本轮范围，永远不能生成允许决定。 */
export function inferWriteTarget(text: string): WriteTarget | undefined {
	const input = text.trim();
	if (!input || meta.test(input) || input.includes("```")) return;
	const clauses = input
		.split(/[，。；;！\n]/)
		.map((v) => v.trim())
		.filter(Boolean);
	const positive = clauses.filter((part) => !noWrite.test(part));
	const scope = positive.join("，");
	const mentionsFile = input.match(file) !== null;
	if (!mentionsFile && !/文件|项目|目录|沙箱|本机|电脑|云端/.test(input)) return;
	if (/只(?:需|要)?(?:先)?(?:询问|提问)|收到回答前不读写|不要实际执行|禁止执行/.test(input)) return readOnly;
	if (/执行命令|运行命令|脚本|命令行|\b(?:MCP|Skill|bash|shell)\b/i.test(scope)) return;
	return fromClauses(positive, mentionsFile, input);
}

function fromClauses(positive: string[], mentionsFile: boolean, input: string) {
	const writes = positive.filter((part) => output.test(part));
	if (writes.length > 1) return confirm;
	const clause = writes[0] ?? (mentionsFile ? positive.find((part) => edit.test(part)) : undefined);
	const action = clause && (output.exec(clause) ?? edit.exec(clause));
	if (!clause || !action) return noWrite.test(input) ? readOnly : undefined;
	if (!mentionsFile && !/文件|导出|写入|保存到/.test(clause)) return;
	return destination(positive.join("，"), clause, action);
}

/** 在已识别的单文件云端交付内进一步收紧。手选位置本身不能声明原样复制。 */
export function inferExactCopy(text: string) {
	const target = inferWriteTarget(text);
	if (target?.location !== "cloud" || !target.path || !local.test(text)) return;
	if (!/原样|原封不动|一字不改|逐字|完整(?:的)?原文|原文(?:完整|不变)|字节一致/.test(text)) return;
	const requested = text
		.split(/[，。；;！\n]/)
		.filter((part) => !noWrite.test(part) && !/^\s*(?:请)?(?:不要|禁止|勿|无需|不得|不必|不需要)/.test(part))
		.join("，");
	if (/(?:不要|禁止|勿|无需|不得|不必|不需要)(?:将|把)?(?:原样|逐字|原封不动)/.test(text)) return;
	if (
		/摘要|总结|汇总|归类|翻译|改写|润色|提取|合并|拼接|追加|替换|重排|格式化|删去|去掉|(?:加上?|新增|添加|插入|补上|标上|生成)(?:每行的?)?(?:行号|编号)/.test(
			requested,
		)
	)
		return;
	const paths = [...text.matchAll(file)];
	const [source, destination] = paths;
	if (!source || !destination || paths.length !== 2 || destination[0] !== target.path) return;
	const before = text.slice(0, source.index);
	if (!local.test(before) || cloud.test(before)) return;
	const start = Math.max(before.lastIndexOf("，"), before.lastIndexOf("。"), before.lastIndexOf("；"));
	const path = targetPath(text.slice(start + 1, source.index + source[0].length));
	if (!path || path.startsWith("/")) return;
	const parsed = WriteTargetSchema.safeParse({ location: "local", path });
	if (parsed.success) return { sourcePath: path, targetPath: target.path };
}
