// 单文件指令的有限语法。先区分请求、提问与禁写，再按动词确定来源与操作对象。
// 按动作维护词表；最长词优先，避免把“更新到”当成“更新”。
const operations = {
	output:
		"保存 另存 存成 存为 存到 备份到 输出到 写入 写到 写回 写成 写进 生成 创建 新建 导出 落盘 汇总到 汇总成 整理到 整理成 放到 更新到 更新至",
	copy: "复制 拷贝",
	edit: "修改 编辑 更新 替换 更改",
	result: "改成 改为 修改为 修改成 更改为 更改成 更新为 更新成 替换为 替换成",
};
type Kind = keyof typeof operations;
const byWord = new Map(
	(Object.keys(operations) as Kind[]).flatMap((kind) =>
		operations[kind].split(" ").map((word) => [word, kind] as const),
	),
);
const words = [...byWord.keys()].sort((a, b) => b.length - a.length);
const verb = new RegExp(`${words.join("|")}|写(?=\\s*[\\w./])`, "gu");
const negators = "不要 不需要 不允许 不必 不得 不用 禁止 勿 无需 不在 不向 不往 不对 不把 不将 不再".split(" ");
const contrast = ["而是", "但是", "只在", "仅在", "但"];
const connectors = [...contrast, ..."并且 然后 之后 接着 同时 随后 另外 再 且".split(" ")];
const negative = `${negators.join("|")}|(?<![分区差识类级特])别|不(?=${verb.source}|读|写|执行|改动)`;
const tokens = new RegExp(
	`(${negative})|(${connectors.join("|")}|(?<!合)并)|${verb.source}|读取|读写|执行|改动|写`,
	"gu",
);

const query = /如何|怎么|怎样|是否|有没有|哪(?:里|个|些)|谁|何时|什么时候|为什么|几[点次]|多久/u;
const guidance = /(?:给出|提供|说明|列出|告诉我).*(?:建议|教程|示例|范例|步骤|操作方法)/u;
const meta =
	/^(?:请|帮我|麻烦|只需|仅需|先|你|\s)*(?:润色|翻译|解释|改写这|复述|举例|如何|怎么|假如|假设|如果|分析这段|总结这段)/u;
const statement =
	/^(?:请|帮我|把|将|这|\s)*(?:这句|这段话|这条指令|提示词)|[”’」』"']\s*(?:翻译|译成|是什么意思|怎么说)/u;
const command =
	/命令行|终端|(?:执行|运行)(?:命令|脚本|\s*[`'“"a-z])|\b(?:MCP|Skill)\b(?![./])|(?:用|通过|^|借助)\s*(?:bash|shell)\b/iu;
const askOnly = /只(?:需|要)?(?:先)?(?:询问|提问)|收到回答前不读写|不要实际执行|禁止执行/u;
const readOnly = /(?:只|仅)(?:读|回答|告诉我|解释)/u;
const fileHint = /\.[a-z][\w-]{0,15}\b/iu;
const fileTask = /文件|项目|目录|沙箱|本机|电脑|云端/u;
const metadata = /^(?:的)?(?:时间|日期|历史|记录|日志|说明|建议|方法|状态|原因|者|人|了)/u;

export interface FileIntent {
	kind: "edit" | "output" | "copy";
	origin: string;
	object: string;
	lead: string;
	statement: string;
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

function parseClause(statement: string): FileIntent | undefined {
	const action = parseVerb(statement);
	if (!action) return;
	const { kind, lead, rest } = action;
	const base = { lead, statement };
	if (kind === "edit" || kind === "result") {
		const object = editObject(lead, rest, kind);
		return { ...base, kind: "edit", object, origin: lead };
	}
	if (kind === "copy") {
		// 同时覆盖“把 A 复制到 B”和“复制 A 到 B”。没有目的地时不把 A 当作目标。
		const marker = /(?:另存为|保存为|保存到|写入|到|至|为)/u.exec(rest);
		const from = marker ? rest.slice(0, marker.index) : rest;
		const object = marker ? rest.slice(marker.index + marker[0].length) : "";
		return { ...base, kind, object, origin: lead + from };
	}
	// “向 B 写入 A”与“把 A 写入 B”具有相反的语序。只接受紧邻写入动作的明确介词宾语。
	const before = action.verb === "写入" && preposedDestination(lead);
	if (before) return { ...base, kind, object: before, origin: rest };
	return { ...base, kind, object: rest, origin: lead };
}

function preposedDestination(lead: string) {
	const prefix = /(?:向|往|在)([^，。；]+)$/u.exec(lead.trim())?.[1];
	if (!prefix || /读|获取|查找|下载|提取|从|把|将/u.test(prefix)) return;
	if (/\.[a-z][\w-]{0,15}[”’」"']?\s*(?:中|里|内)?$/iu.test(prefix)) return prefix;
	if (/^(?:本机|本地|云端|沙箱)(?:项目|目录)?$/u.test(prefix)) return prefix;
}

// 仅切分已出现操作的短句。“不要再保存”的“再”不会脱离否定范围；
// “复制到 B 并且不要修改 A”则保留前面的复制动作。
function splitActions(part: string) {
	const result: { text: string; denied: boolean }[] = [];
	let boundary: number | undefined;
	let start = 0,
		acted = false,
		denied = false;
	for (const token of part.matchAll(tokens)) {
		const [, negate, link] = token;
		if (link) {
			// 连接词只有在后面出现新动作时才切分，避免截掉并列目的地。
			// “禁止读取并修改”共用否定范围，只有明确转折才恢复肯定。
			if (acted && (!denied || contrast.includes(link))) boundary ??= token.index;
			continue;
		}
		if (acted && (negate || boundary !== undefined)) {
			const end = boundary ?? token.index;
			result.push({ text: part.slice(start, end).trim().replace(/、$/u, ""), denied });
			start = end;
			boundary = undefined;
			acted = false;
			denied = false;
		}
		denied ||= Boolean(negate);
		acted ||= !negate;
	}
	result.push({ text: part.slice(start).trim(), denied: denied && acted });
	return result;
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
		.flatMap(splitActions)
		.filter(({ text }) => text);
	const positive = clauses.filter(({ text, denied }) => !denied && !readOnly.test(text)).map(({ text }) => text);
	if (positive.some((part) => command.test(part))) return;
	return singleFileAction(positive, mentionsFile) ?? (positive.length < clauses.length ? "none" : undefined);
}

function singleFileAction(positive: string[], mentionsFile: boolean) {
	let selected: FileIntent | undefined;
	for (const [index, part] of positive.entries()) {
		if (!mentionsFile && !/文件|导出|写入|保存到/u.test(part)) continue;
		const intent = parseClause(part);
		if (!intent) continue;
		if (selected) return "confirm";
		// 只拼接唯一命中操作之前的上下文，保留读取来源。
		if (index) intent.origin = `${positive.slice(0, index).join("，")}，${intent.origin}`;
		selected = intent;
	}
	return selected;
}
