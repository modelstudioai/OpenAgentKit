// 单文件指令的有限语法。先区分请求、提问与禁写，再按动词确定来源与操作对象。
const operations = {
	output: [
		"保存",
		"另存",
		"存成",
		"存为",
		"存到",
		"输出到",
		"写入",
		"写到",
		"写回",
		"写成",
		"写进",
		"生成",
		"创建",
		"新建",
		"导出",
		"落盘",
		"汇总到",
		"汇总成",
		"整理到",
		"整理成",
		"放到",
		"更新到",
		"更新至",
	],
	copy: ["复制", "拷贝"],
	edit: ["修改", "编辑", "更新", "替换", "更改"],
	result: ["改成", "改为", "修改为", "修改成", "更改为", "更改成", "更新为", "更新成", "替换为", "替换成"],
};
type Kind = keyof typeof operations;
const verbs = (Object.keys(operations) as Kind[])
	.flatMap((kind) => operations[kind].map((word) => ({ kind, word })))
	.sort((a, b) => b.word.length - a.word.length);
const byWord = new Map(verbs.map((item) => [item.word, item.kind]));
const verb = new RegExp(`${verbs.map((v) => v.word).join("|")}|写(?=\\s*[\\w./])`, "gu");

const query = /如何|怎么|怎样|是否|有没有|哪(?:里|个|些)|谁|何时|什么时候|为什么|几[点次]|多久/u;
const guidance = /(?:给出|提供|说明|列出|告诉我).*(?:建议|教程|示例|范例|步骤|操作方法)/u;
const meta =
	/^(?:请|帮我|麻烦|只需|仅需|先|你|\s)*(?:润色|翻译|解释|改写这|复述|举例|如何|怎么|假如|假设|如果|分析这段|总结这段)/u;
const statement =
	/^(?:请|帮我|把|将|这|\s)*(?:这句|这段话|这条指令|提示词)|[”’」』"']\s*(?:翻译|译成|是什么意思|怎么说)/u;
const command =
	/命令行|终端|(?:执行|运行)(?:命令|脚本|\s*[`'“"a-z])|\b(?:MCP|Skill)\b(?![./])|(?:用|通过|^|借助)\s*(?:bash|shell)\b/iu;
const deny =
	/不要|不需要|不允许|不必|不得|不用|禁止|勿|无需|(?<![分区差识类级特])别|不(?=修改|写入|写回|编辑|更新|保存|生成|复制|原样|逐字|添加|改写)/u;
const askOnly = /只(?:需|要)?(?:先)?(?:询问|提问)|收到回答前不读写|不要实际执行|禁止执行/u;
const readOnly = /只(?:读(?:取)?(?:$|\s)|回答|告诉我|解释)/u;
const fileHint = /\.[a-z][\w-]{0,15}\b/iu;
const fileTask = /文件|项目|目录|沙箱|本机|电脑|云端/u;
const metadata = /^(?:的)?(?:时间|日期|历史|记录|日志|说明|建议|方法|状态|原因|者|人|了)/u;

export interface FileIntent {
	kind: "edit" | "output" | "copy";
	origin: string;
	object: string;
	lead: string;
	statement: string;
	clauses: string[];
}

function parseVerb(text: string) {
	// 问句只判断指令语境，替换文本和保存后的核验步骤不决定写入意图。
	const instruction = text.replace(/(?:并|再)(?:检查|确认|核对|验证)是否.*$/u, "");
	if (guidance.test(instruction) || /[?？]$/u.test(instruction)) return;
	for (const match of text.matchAll(verb)) {
		const kind = byWord.get(match[0]) ?? "output";
		const lead = text.slice(0, match.index);
		const rest = text.slice(match.index + match[0].length).trimStart();
		if (query.test(kind === "result" ? lead : instruction)) return;
		if (kind === "edit" && metadata.test(rest)) continue;
		if (kind === "edit" && /查询|查看|看看|查阅/u.test(lead) && !fileHint.test(rest)) continue;
		return { kind, lead, rest, verb: match[0] };
	}
}

// “将 A 的标题改成 B”与“用 A 修改 B”恰好相反。前者 B 是内容，后者 B 是文件。
function editObject(lead: string, rest: string, kind: Kind) {
	if (kind === "result" || (!rest && fileHint.test(lead) && /把|将|对(?!照|比)/u.test(lead))) {
		const boundary = Math.max(lead.lastIndexOf("把"), lead.lastIndexOf("将"), lead.lastIndexOf("对"));
		return lead.slice(boundary + 1);
	}
	// 编辑某个标题时，新标题中的“云端”等字样与被编辑文件的位置无关。
	const replacement = /(?:标题|名称|字段|内容)(?:设为|为|成)/u.exec(rest);
	return replacement && fileHint.test(rest.slice(0, replacement.index)) ? rest.slice(0, replacement.index) : rest;
}

function parseClause(statement: string, origin: string, clauses: string[]): FileIntent | undefined {
	const action = parseVerb(statement);
	if (!action) return;
	const { kind, lead, rest } = action;
	const base = { lead, statement, clauses };
	if (kind === "edit" || kind === "result") {
		const object = editObject(lead, rest, kind);
		return { ...base, kind: "edit", object, origin: origin + lead };
	}
	if (kind === "copy") {
		// 同时覆盖“把 A 复制到 B”和“复制 A 到 B”。没有目的地时不把 A 当作目标。
		const marker = /(?:另存为|保存为|保存到|写入|到|至|为)/u.exec(rest);
		const from = marker ? rest.slice(0, marker.index) : rest;
		const object = marker ? rest.slice(marker.index + marker[0].length) : "";
		return { ...base, kind, object, origin: origin + lead + from };
	}
	// “向 B 写入 A”与“把 A 写入 B”具有相反的语序。只接受紧邻写入动作的明确介词宾语。
	const before = action.verb === "写入" && preposedDestination(lead);
	if (before) return { ...base, kind, object: before, origin: origin + rest };
	return { ...base, kind, object: rest, origin: origin + lead };
}

function preposedDestination(lead: string) {
	const prefix = /(?:向|往|在)([^，。；]+)$/u.exec(lead.trim())?.[1];
	if (!prefix || /读|获取|查找|下载|提取|从|把|将/u.test(prefix)) return;
	if (/\.[a-z][\w-]{0,15}[”’」"']?\s*(?:中|里|内)?$/iu.test(prefix)) return prefix;
	if (/^(?:本机|本地|云端|沙箱)(?:项目|目录)?$/u.test(prefix)) return prefix;
}

function negative(part: string) {
	const negation = deny.exec(part);
	if (!negation) return false;
	// “原样复制到 B 不要加行号”中否定只作用于后面的转换。
	const rest = part.slice(negation.index);
	return /写|保存|修改|编辑|更新|执行|创建|新建|生成|改动|操作|处理|导出|复制|拷贝|替换|读取/u.test(rest);
}

export function fileIntent(text: string): FileIntent | "none" | "confirm" | undefined {
	// 显式指定的正文和新标题是数据。仅剥离这一类引文，不剥离带引号的文件名。
	const input = text
		.trim()
		.replace(
			/((?:内容|正文|标题|字段值)(?:为|是|设为|改成|改为)|(?:改成|改为|替换为))\s*(?:“[^”]*”|‘[^’]*’|"[^"]*"|'[^']*')/gu,
			"$1",
		);
	if (!input || input.includes("```") || meta.test(input) || statement.test(input)) return;
	const mentionsFile = fileHint.test(input);
	if (!mentionsFile && !fileTask.test(input)) return;
	if (askOnly.test(input)) return "none";
	const clauses = input
		.split(/[，,。；;！\n]/u)
		.map((part) => part.trim())
		.filter(Boolean);
	const positive = clauses.filter((part) => !negative(part) && !readOnly.test(part));
	if (positive.some((part) => command.test(part))) return;
	let selected: FileIntent | undefined;
	let origin = "";
	for (const part of positive) {
		const op = parseClause(part, origin, clauses);
		if (op && mentionsFileOperation(part, mentionsFile)) {
			if (selected) return "confirm";
			selected = op;
		}
		origin += `${part}，`;
	}
	if (selected) return selected;
	if (positive.length < clauses.length) return "none";
}

function mentionsFileOperation(part: string, mentionsFile: boolean) {
	return mentionsFile || /文件|导出|写入|保存到/u.test(part);
}

// “不要添加行号”是禁止转换，“不要原样复制”是否定原样。两者的极性分别判断。
const exact =
	/原样|原封不动|一字不改|一字不差|逐字|完整(?:保留|的)?原文|原文(?:完整|不变)|(?:字节|内容)(?:完全)?一致/gu;
const transform =
	/摘要|总结|汇总|归类|翻译|改写|润色|提取|合并|拼接|追加|替换|重排|格式化|删去|去掉|(?:加上?|新增|添加|插入|补上|标上|生成)(?:每行的?)?(?:行号|编号)/gu;
export function requestsExactCopy(clauses: string[]) {
	let requested = false;
	for (const clause of clauses) {
		for (const cue of clause.matchAll(exact)) {
			if (deny.test(clause.slice(0, cue.index))) return false;
			requested = true;
		}
		for (const cue of clause.matchAll(transform)) {
			if (!deny.test(clause.slice(0, cue.index))) return false;
		}
	}
	return requested;
}
