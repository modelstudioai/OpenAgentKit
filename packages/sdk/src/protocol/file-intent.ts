// 只识别有明确文件对象的写入动作。动作决定从哪一侧取目标，不用整句中的位置词投票。
const output = [
	..."保存 另存 存成 存为 存到 导出 备份到 输出到 放到 落盘".split(" "),
	..."写入 写到 写回 写成 写进 生成 创建 新建".split(" "),
	..."汇总到 汇总成 整理到 整理成 更新到 更新至".split(" "),
];
const edit = new Set(["修改", "编辑", "更新", "替换", "更改"]);
const replacement = new Set(["改", "修改", "更新", "替换", "更改"].flatMap((v) => [`${v}成`, `${v}为`]));
const verbs = [...replacement, ...edit, ...output, "复制", "拷贝"].sort((a, b) => b.length - a.length);
const action = new RegExp(`${verbs.join("|")}|写(?=\\s*[\\w./])`, "gu");

const operation = new RegExp(`读|写|执行|改动|${verbs.join("|")}`, "u");
const prohibitions = ["不要", "不需要", "不允许", "不必", "不得", "不用", "禁止", "勿", "无需"];
const negative = new RegExp(
	[...prohibitions, "不[在向往对把将再]", "(?<![分区差识类级特])别", `不(?=${operation.source})`].join("|"),
	"u",
);
const query = /如何|怎么|怎样|是否|有没有|哪(?:里|个|些)|谁|何时|什么时候|为什么|几[点次]|多久|[?？]$/u;
const command =
	/命令行|终端|(?:执行|运行)(?:命令|脚本|\s*[`'“"a-z])|\b(?:MCP|Skill)\b(?![./])|(?:用|通过|^|借助)\s*(?:bash|shell)\b/iu;
const file = /\.[a-z][\w-]{0,15}\b/iu;
const fileContext = /文件|项目|目录|沙箱|本机|本地|电脑|云端/u;

export interface FileIntent {
	lead: string;
	object: string;
	origin: string;
}

function target(lead: string, verb: string, rest: string) {
	// “将 A 改成 B”改的是 A，“用 A 更新 B”改的是 B。
	if (replacement.has(verb)) return lead;
	if (verb === "复制" || verb === "拷贝") return /(?:到|至|为)(.*)$/u.exec(rest)?.[1] ?? "";
	if (verb === "写入") {
		// “向 B 写入 A”与“把 A 写入 B”方向相反。
		const before = /(?:向|往|在)([^，。；]+)$/u.exec(lead)?.[1]?.trim();
		if (before && !/读|获取|查找|下载|提取|从|把|将/u.test(before) && file.test(before)) return before;
	}
	return rest;
}

function* writes(part: string, hasFile: boolean) {
	if (!hasFile && !/文件|导出|写入|保存到/u.test(part)) return;
	if (query.test(part.replace(/(?:并|再)(?:检查|确认|核对|验证)是否.*$/u, ""))) return;
	if (/(?:给出|提供|说明|列出|告诉我).*(?:建议|教程|示例|范例|步骤|操作方法)/u.test(part)) return;
	for (const match of part.matchAll(action)) {
		const rest = part.slice(match.index + match[0].length).trim();
		// “总结本次修改”和“查看更新时间”没有编辑对象。
		if (edit.has(match[0]) && !file.test(rest) && !fileContext.test(rest)) continue;
		const lead = part.slice(0, match.index).trim();
		yield { lead, object: target(lead, match[0], rest) };
	}
}

function clause(text: string) {
	// 否定保留到句末或明确转折。“禁止读取并修改”不会拆成一条肯定写入。
	const cut = negative.exec(text)?.index;
	const part = text
		.slice(0, cut)
		.trim()
		.replace(/(?:、|并且?|且)$/u, "")
		.trim();
	const denied = cut !== undefined && operation.test(text.slice(cut));
	return { part, restricted: denied || /(?:只|仅)(?:读|回答|告诉我|解释|询问|提问)/u.test(part) };
}

export function fileIntent(text: string): FileIntent | "none" | "confirm" | undefined {
	// 只移除明确标记的正文，不碰引号内的文件名。翻译、润色等前置处理不排除后续保存。
	const input = text
		.trim()
		.replace(
			/((?:内容|正文|标题|字段值)(?:为|是|设为|改成|改为)|(?:改成|改为|替换为))\s*(?:“[^”]*”|‘[^’]*’|"[^"]*"|'[^']*')/gu,
			"$1",
		);
	const hasFile = file.test(input);
	if (!hasFile && !fileContext.test(input)) return;
	if (input.includes("```") || /[”’」』"']\s*(?:翻译|译成|是什么意思|怎么说)|(?:润色|翻译|解释|复述)这句/u.test(input))
		return;
	let selected: FileIntent | undefined;
	let restricted = false;
	const context: string[] = [];
	for (const segment of input.split(/[，,。；;！\n]|而是|但是?|(?=(?:只|仅)在)/u)) {
		const item = clause(segment);
		restricted ||= item.restricted;
		if (command.test(item.part)) return;
		for (const write of writes(item.part, hasFile)) {
			if (selected) return "confirm";
			selected = { ...write, origin: [...context, write.lead].join("，") };
		}
		context.push(item.part);
	}
	return selected ?? (restricted ? "none" : undefined);
}
