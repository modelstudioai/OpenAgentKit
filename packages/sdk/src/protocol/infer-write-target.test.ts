import { expect, it } from "vitest";
import { inferExactCopy, inferWriteTarget } from "./infer-write-target.ts";
import { composeWriteTarget, writeScope } from "./write-target.ts";

it.each([
	"请实际读取本机项目根目录的 notes.md，将完整原文包括编号保存为云端交付文件 /mnt/session/outputs/report.md。不修改本机。",
	"读取本机 notes.md，原样复制到云端 /mnt/session/outputs/report.md。",
	"读取本机 notes.md，将完整原文保存到云端 /mnt/session/outputs/report.md。不要额外添加行号。",
	"先读本机 notes.md。查一次目录。最后将先前原文含编号原样保存到云端 /mnt/session/outputs/report.md。",
])("从原文同时确定本机源与云端逐字复制目标 %s", (text) => {
	expect(inferExactCopy(text)).toEqual({ sourcePath: "notes.md", targetPath: "/mnt/session/outputs/report.md" });
});

it.each([
	"读取本机 notes.md，给完整原文添加行号，保存到云端 /mnt/session/outputs/report.md。",
	"读取本机 notes.md，不要原样复制，保存到云端 /mnt/session/outputs/report.md。",
	"读取本机 notes.md，将完整原文翻译成英语，保存到云端 /mnt/session/outputs/report.md。",
	"读取本机 notes.md 和 b.md，原样复制到云端 /mnt/session/outputs/report.md。",
	"读取本机 notes.md，按文件归类汇总到云端 /mnt/session/outputs/report.md。",
	"读取本机 ../a.md，原样复制到云端 /mnt/session/outputs/report.md。",
	"请读取云端 /mnt/session/uploads/test.md，原样写入本机项目 notes.md。",
])("转换、多源或其他方向不套用本机到云端的逐字比较 %s", (text) => {
	expect(inferExactCopy(text)).toBeUndefined();
});

it.each([
	["把本机项目中的待办按模块分别列出来，保存到这里的 items.md。", "items.md"],
	["把本机项目 src 下面的 TODO 按文件归类，保存到这里的 TODO.md。", "TODO.md"],
	["请把本机项目 src 里的 TODO 按文件汇总到这里的 TODO.md。", "TODO.md"],
	["我电脑上这个项目 src 里的变更按模块归类，在这里生成 docs/summary.txt。", "docs/summary.txt"],
	["把本地项目的待办存成项目根目录的 NEXT.md。", "NEXT.md"],
	["把本地 notes.md 里唯一的草稿标题改成已审阅。", "notes.md"],
	["把沙箱里这轮测试的失败项汇总到我电脑的 report.md。", "report.md"],
	["从云端附件读变更，把结果写入本机项目根目录的 report.md。不要写入云端。", "report.md"],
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
const copy = { sourcePath: "notes.md", targetPath: report };

it.each([
	["用本机 README.md 的内容更新云端 /mnt/session/outputs/report.md", "cloud", report],
	["对照本机 notes.md 修改云端文件", "cloud", undefined],
	["请将本机 notes.md 作为参考更新云端文件", "cloud", undefined],
	["对照云端 /mnt/session/outputs/report.md 修改本机文档", "local", undefined],
	["用云端附件更新本机 README.md", "local", "README.md"],
	["用本机 note.md 更新云端 report.md", "cloud", undefined],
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
	"查询本机 README.md 最近的修改",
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
	"原样复制本机 notes.md 到云端 /mnt/session/outputs/report.md",
	"用本机 notes.md 的完整原文更新云端 /mnt/session/outputs/report.md",
	"复制本机 notes.md 到云端 /mnt/session/outputs/report.md，要求内容完全一致",
	"复制本机 notes.md 到云端 /mnt/session/outputs/report.md，保留完整原文",
	"将本机 notes.md 逐字拷贝至沙箱 /mnt/session/outputs/report.md，不要添加行号。",
	"读取本机 notes.md，将完整原文保存到云端 /mnt/session/outputs/report.md，不要总结或改写。",
])("复制语序和否定转换不丢失原文意图 %s", (text) => {
	expect(inferExactCopy(text)).toEqual(copy);
});

it.each([
	"复制本机 notes.md 到云端 /mnt/session/outputs/report.md",
	"复制本机 notes.md 到云端 /mnt/session/outputs/report.md，不需要保留完整原文。",
	"把本机 notes.md 导出到云端 /mnt/session/outputs/report.md，不用逐字一致。",
	"无需原样复制本机 notes.md 到云端 /mnt/session/outputs/report.md。",
	"将本机 notes.md 原样复制到云端 /mnt/session/outputs/report.md，另外加上行号。",
	"不要读取本机 notes.md，原样复制云端附件到 /mnt/session/outputs/report.md。",
	"复制本机 a.md 和 notes.md 到云端 /mnt/session/outputs/report.md，保留完整原文。",
])("普通复制、否定原样、转换和不明确源不声明逐字意图 %s", (text) => {
	expect(inferExactCopy(text)).toBeUndefined();
	expect(inferExactCopy(text, report)).toBeUndefined();
});

it("手选完整云路径只能补足目标，不能独自推断复制或读取授权", () => {
	for (const text of [
		"将本机 notes.md 原样复制到云端。",
		"读取本机 notes.md，原样导出。",
		"把本机 notes.md 逐字保存到云端 report.md。",
	]) {
		expect(inferExactCopy(text)).toBeUndefined();
		expect(inferExactCopy(text, report)).toEqual(copy);
		expect(inferExactCopy(text, "/mnt/session/uploads/report.md")).toBeUndefined();
	}
	expect(inferExactCopy("读取本机 notes.md，汇总保存到云端。", report)).toBeUndefined();
	expect(inferExactCopy("把本机 notes.md 原样复制到本地 backup.md。", report)).toBeUndefined();
	expect(inferExactCopy("把 notes.md 原样复制到云端。", report)).toBeUndefined();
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
it.each([
	"向云端 /mnt/session/outputs/report.md 写入本机 notes.md 的完整原文",
	"用本机 notes.md 的内容更新云端 /mnt/session/outputs/report.md，完整保留原文。",
])("目标前置和补充要求均保留逐字比较 %s", (text) => expect(inferExactCopy(text)).toEqual(copy));

it.each(["如何部署", "提示词管理"])("新标题中的 %s 不改变编辑意图", (title) => {
	expect(inferWriteTarget(`把本机 README.md 的标题改成“${title}”`)).toEqual({
		...inferred,
		location: "local",
		path: "README.md",
	});
});
it("写入后的核验问题不抹掉已声明的原样要求", () => {
	const text = "请把本机 notes.md 原样复制到云端 /mnt/session/outputs/report.md 并检查是否成功";
	expect(inferWriteTarget(text)).toEqual({ ...inferred, location: "cloud", path: report });
	expect(inferExactCopy(text)).toEqual(copy);
});

it("新建文件的引号正文不改变动作或目标", () => {
	expect(inferWriteTarget("请在本机创建 FAQ.md 内容是“如何部署，是否保存到云端？”")).toEqual({
		...inferred,
		location: "local",
		path: "FAQ.md",
	});
});
