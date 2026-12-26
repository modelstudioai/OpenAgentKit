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
