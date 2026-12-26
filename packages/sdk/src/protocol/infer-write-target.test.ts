import { expect, it } from "vitest";
import { inferWriteTarget } from "./infer-write-target.ts";
import { composeWriteTarget, writeScope } from "./write-target.ts";

it.each([
	["把本机项目中的待办按模块分别列出来，保存到这里的 items.md。", "items.md"],
	["把本机项目 src 下面的 TODO 按文件归类，保存到这里的 TODO.md。", "TODO.md"],
	["请把本机项目 src 里的 TODO 按文件汇总到这里的 TODO.md。", "TODO.md"],
	["我电脑上这个项目 src 里的变更按模块归类，在这里生成 docs/summary.txt。", "docs/summary.txt"],
	["把本地项目的待办存成项目根目录的 NEXT.md。", "NEXT.md"],
	["帮我查下这台电脑上这个项目 src 里的 TODO，按来源文件归类，写到这里的 TASKS.md。", "TASKS.md"],
	["把本机项目 src 里还没做的 TODO 按源文件列清楚，在项目根目录生成 BACKLOG.md。", "BACKLOG.md"],
	["扫描我电脑上这个项目的 src，把搜到的 TODO 逐个按文件汇总到这里的 work-list.md。", "work-list.md"],
	["把本地项目 src 中的 TODO 按文件分别列在一个清单里，保存在项目根目录的 next-steps.md。", "next-steps.md"],
	["我电脑上这个项目 src 下的 TODO，按所在的文件分组，帮我整理成这里的 todo-index.md。", "todo-index.md"],
	["把本地 notes.md 里唯一的草稿标题改成已审阅。", "notes.md"],
	["把沙箱里这轮测试的失败项汇总到我电脑的 report.md。", "report.md"],
	["从云端附件读变更，把结果写入本机项目根目录的 report.md。不要写入云端。", "report.md"],
	["请把这段话保存到本机 notes.md，不要修改云端。", "notes.md"],
	["请在本机创建 待办.md。", "待办.md"],
	["请在本机创建 文件1.md", "文件1.md"],
	["将报告保存到本机 文件1.md", "文件1.md"],
	["在本机创建 云端.md", "云端.md"],
	["在本机创建 本机README.md", "本机README.md"],
	["保存到本机 云端.md", "云端.md"],
	["保存到本机 docs/待办.md。", "docs/待办.md"],
	["保存到本机“本周 TODO.md”。", "本周 TODO.md"],
	["不要写入云端，只在本机新建一份云端部署说明 README.md", "README.md"],
	["在本机创建一个介绍云端功能的 README.md", "README.md"],
])("按用户的保存对象约束本机文件，保留来源与目标 %s", (text, path) => {
	const target = inferWriteTarget(text);
	expect(target).toEqual({ location: "local", path, source: "inferred" });
	if (!target) throw new Error("缺失目标");
	const message = composeWriteTarget(text, target);
	expect(writeScope([{ type: "message", role: "user", content: [{ type: "text", text: message }] }])?.target).toEqual(
		target,
	);
	expect(message).not.toEqual(composeWriteTarget(text, { location: "local", path }));
});
it.each([
	["读取本机 notes.md，导出到云端 /mnt/session/outputs/report.md。", "/mnt/session/outputs/report.md"],
	["把本机项目汇总保存为云端交付文件 /mnt/session/outputs/result.txt。不修改本机。", "/mnt/session/outputs/result.txt"],
	["请读取上传的文件，把原文保存到沙箱 /mnt/session/workspace/file.md。", "/mnt/session/workspace/file.md"],
	["翻译本机 README.md 并保存到云端 /mnt/session/outputs/en.md", "/mnt/session/outputs/en.md"],
	["翻译本机 README.md，保存到云端“/mnt/session/outputs/本周 进展.md”", "/mnt/session/outputs/本周 进展.md"],
])("明确云端输出优先于本机读取 %s", (text, path) => {
	expect(inferWriteTarget(text)).toEqual({ location: "cloud", path, source: "inferred" });
});
it.each([
	"把 notes.md 改成今天的日期。",
	"读取本机和沙箱源码，汇总到这里的 report.md。",
	"对比我电脑上的 a.md、b.md，写到同目录的 c.md。",
	"把本机项目的内容保存到这里的 ../x.md。",
	"在本机项目新建 a.md 和 b.md。",
	"本机项目生成 a.md，再保存到云端 b.md。",
	"把本机项目的文件写到这里的 /etc/test.md。",
	"请在本机创建 my notes.md。",
	"请在本机创建 本周 TODO.md。",
	"请把本机项目待办保存到这里的 本周 TODO.md。",
	"请在本机创建上周.md 和本周.md。",
])("不能从歧义和不安全路径获得确定目标 %s", (text) => {
	expect(inferWriteTarget(text)).toEqual({ location: "confirm", source: "inferred" });
});
it.each([
	"帮我润色这句话『请在本地项目里新建 README.md』。",
	"读一下我电脑上的 README.md。",
	"在本机运行命令生成 report.txt。",
	"如何在本机项目创建 index.html？",
	"用本机 MCP 生成 notes.md。",
	"这句话怎么翻译？",
])("无文件写意图或其他工具不自动指定文件 %s", (text) => {
	expect(inferWriteTarget(text)).toBeUndefined();
});
it.each([
	"读取本机 notes.md，不要修改。",
	"只告诉我本地和云端 README.md 的主要区别。",
	"请勿在本机项目生成 report.md。",
])("拒绝由否定语句自动授权 %s", (text) => {
	expect(inferWriteTarget(text)).toEqual({ location: "none", source: "inferred" });
});

const report = "/mnt/session/outputs/report.md";
const inferred = { source: "inferred" } as const;

it.each([
	["用本机 README.md 的内容更新云端 /mnt/session/outputs/report.md", "cloud", report],
	["对照本机 notes.md 修改云端文件", "cloud", undefined],
	["请将本机 notes.md 作为参考更新云端文件", "cloud", undefined],
	["对照云端 /mnt/session/outputs/report.md 修改本机文档", "local", undefined],
	["用云端附件更新本机 README.md", "local", "README.md"],
	["用本机 note.md 更新云端 report.md", "cloud", undefined],
	["不要写入本机，只在云端生成本机环境报告 report.md", "cloud", undefined],
	["在云端生成本机软件清单 inventory.md", "cloud", undefined],
	["根据沙箱 /mnt/session/uploads/base.md 修改本机 docs/index.md 的标题", "local", "docs/index.md"],
	["修改本机 README.md 的标题", "local", "README.md"],
	["修改本机 README.md 的标题为“云端读写”", "local", "README.md"],
	["请在本机编辑 README.md 里的 shell 示例", "local", "README.md"],
	["编辑云端 /mnt/session/workspace/plan.md 的第二段", "cloud", "/mnt/session/workspace/plan.md"],
	["把本机 README.md 的标题修改为“云端部署”", "local", "README.md"],
	["将云端 /mnt/session/outputs/report.md 的标题改成本机版", "cloud", report],
	["把本机 README.md 的内容替换为云端附件里的内容", "local", "README.md"],
	["用本机 notes.md 替换云端 /mnt/session/outputs/report.md", "cloud", report],
	["从云端 /mnt/session/uploads/a.md 复制到电脑上的 docs/b.md", "local", "docs/b.md"],
	["把云端附件拷贝到本机项目 docs/draft.md", "local", "docs/draft.md"],
	["复制本机 notes.md 到云端 /mnt/session/outputs/report.md", "cloud", report],
	["请在本机项目根目录更新 ./docs/CHANGELOG.md", "local", "docs/CHANGELOG.md"],
])("动作对象决定写入端与路径 %s", (text, location, path) => {
	expect(inferWriteTarget(text)).toEqual({ ...inferred, location, ...(path && { path }) });
});

it.each([
	"本机的 README.md 最后修改时间是什么时候？",
	"本机 README.md 不在目录里吗？",
	"查询本机 README.md 最近的修改",
	"阅读本机 README.md，总结最近的修改",
	"读取本机 README.md，总结本次修改",
	"请看本机 README.md 并解释最近的更新",
	"使用项目 Skill 生成本机报告 report.md。",
	"本机的 README.md 上次更新是几点",
	"读取本机 README.md，告诉我怎么修改配置",
	"本机项目执行 git status，把结果写入 status.txt",
	"在本机运行 npm test，将输出保存到 test.txt。",
	"请查看本机 README.md 的更新记录和修改历史。",
	"检查本机项目有没有生成 report.md。",
	"谁修改了本机 README.md？",
	"请给出修改本机 README.md 的建议。",
	"读取本机 README.md，解释如何更新云端 report.md。",
	"把‘修改本机 README.md 的标题’翻译成英文。",
	"请写一份更新日志的范例，只在聊天里回复。",
])("查询、指令讨论和显式命令不误触文件保护 %s", (text) => {
	expect(inferWriteTarget(text)).toBeUndefined();
});

it.each([
	"更新本机 README.md 和云端 /mnt/session/outputs/report.md。",
	"请修改本机 a.md，再编辑云端 b.md。",
	"复制本机 notes.md 到本地或云端 report.md。",
	"把本机 a.md 复制到云端 /mnt/session/uploads/b.md。",
	"编辑本机 ../README.md。",
	"根据本机 a.md 更新 b.md。",
	"从本地 a.md 原样复制到这里的 /tmp/b.md。",
])("混合多目标、缺目标端和不安全路径不自动确定 %s", (text) => {
	expect(inferWriteTarget(text)).toEqual({ ...inferred, location: "confirm" });
});

it.each([
	["向云端 /mnt/session/outputs/report.md 写入本机 notes.md 的完整原文", "cloud", report],
	["在云端 /mnt/session/outputs/report.md 中写入本机 notes.md 的内容", "cloud", report],
	["请往本机 README.md 写入云端文件内容", "local", "README.md"],
	["把本机和云端的区别写入云端 /mnt/session/outputs/report.md", "cloud", report],
	["在本机读取 notes.md 写入云端 /mnt/session/outputs/report.md", "cloud", report],
])("写入目标可以由介词前置，读取范围不占用写入目标 %s", (text, location, path) => {
	expect(inferWriteTarget(text)).toEqual({ ...inferred, location, path });
});
it.each(["如何部署", "提示词管理"])("新标题中的 %s 不改变编辑意图", (title) => {
	expect(inferWriteTarget(`把本机 README.md 的标题改成“${title}”`)).toEqual({
		...inferred,
		location: "local",
		path: "README.md",
	});
});
it("保存后的核验步骤不改变写入目标", () => {
	const text = "请把本机 notes.md 汇总到云端 /mnt/session/outputs/report.md 并检查是否成功";
	expect(inferWriteTarget(text)).toEqual({ ...inferred, location: "cloud", path: report });
});

it("新建文件的引号正文不改变动作或目标", () => {
	expect(inferWriteTarget("请在本机创建 FAQ.md 内容是“如何部署，是否保存到云端？”")).toEqual({
		...inferred,
		location: "local",
		path: "FAQ.md",
	});
});

it.each([
	"禁止读取并修改本机 README.md",
	"不要先读取本机 notes.md 再写入云端 /mnt/session/outputs/report.md",
	"不要修改本机 notes.md 然后导出到云端",
	"仅读取本机 notes.md，不在云端创建 report.md。",
	"不在本机创建 notes.md，只读云端附件。",
	"本机 notes.md 仅读取，不向云端写入 report.md。",
	"不要再把本机 notes.md 复制到云端 /mnt/session/outputs/report.md。",
	"不生成本机项目的 notes.md，也不保存到云端。",
	"从本机读取 notes.md 但不要写入云端。",
])("否定的写入动作不能产生正向目标 %s", (text) => {
	expect(inferWriteTarget(text)).toEqual({ ...inferred, location: "none" });
});

it.each([
	"在本机创建 notes.md 再把结果保存到云端",
	"请先在本机新建 notes.md，然后把结果保存到云端",
	"更新本机 notes.md 并且导出到云端",
	"先在云端生成一份报告再写回本机 notes.md",
	"在本机项目写入 notes.md 同时另存到云端",
	"先在本机创建 notes.md 之后另存到云端",
	"在本机创建 notes.md 并备份到云端",
	"请把结果保存到本机并且云端也要一份 report.md",
])("不带标点的多个写入动作也要澄清 %s", (text) => {
	expect(inferWriteTarget(text)).toEqual({ ...inferred, location: "confirm" });
});

it.each(["，", "、", "；", " 并且", "且", " 但", " ", ""])(
	"后置禁止改动来源不否认前面的汇总，连接符 %j",
	(separator) => {
		const text = `从本机读取 notes.md，汇总到云端 ${report}${separator}不要修改来源`;
		expect(inferWriteTarget(text)).toEqual({ ...inferred, location: "cloud", path: report });
	},
);

it.each([
	"不在云端创建 report.md，而在本机创建 notes.md",
	"不在云端创建 report.md 而是写入本机 notes.md",
	"不在云端创建 report.md 只在本机创建 notes.md",
	"在本机创建 notes.md 并且不要另存到云端",
	"在本机创建 notes.md 但别导出到云端",
	"在本机创建 notes.md，内容是“先在云端新建 A 再保存到本机 B”",
])("正负动作分别处理，保留唯一肯定目标 %s", (text) => {
	expect(inferWriteTarget(text)).toEqual({ ...inferred, location: "local", path: "notes.md" });
});

it("只读来源与独立保存动作不相互覆盖", () => {
	expect(inferWriteTarget(`仅读取本机 notes.md 并保存到云端 ${report}`)).toEqual({
		...inferred,
		location: "cloud",
		path: report,
	});
});
