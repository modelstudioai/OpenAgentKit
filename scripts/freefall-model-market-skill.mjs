import assert from "node:assert/strict";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";

const skillName = "inspect-bailian-model-market";
const modelPattern = /^[a-z0-9][a-z0-9._-]{0,127}$/;
const protocols = ["OpenAI兼容", "DashScope", "Anthropic"];

function validateTrace(value) {
	assert.ok(value && modelPattern.test(value.model_id), "演示记录缺少有效模型 ID");
	assert.ok(protocols.includes(value.api_protocol), "演示记录缺少已选协议");
	assert.ok(value.title?.trim(), "演示记录缺少模型标题");
	const path = `/cn-beijing/model/market/detail/${value.model_id}`;
	assert.equal(value.path, path, "详情路径与演示模型不一致");
	assert.deepEqual(
		value.trace,
		[
			{ operation: "search", query: value.model_id, matched: value.model_id },
			{ operation: "open", path },
			{ operation: "select_api_protocol", selected: value.api_protocol },
		],
		"演示必须实际搜索、打开详情并回读已选标签",
	);
	return { model: value.model_id, protocol: value.api_protocol };
}

async function main() {
	const [tracePath, narrationPath, destination] = process.argv.slice(2);
	if (!tracePath || !narrationPath || !destination || process.argv.length !== 5) {
		throw new Error("用法：node scripts/freefall-model-market-skill.mjs 轨迹.json 口述转写.txt 输出目录");
	}
	const [trace, narration] = await Promise.all([readFile(tracePath, "utf8"), readFile(narrationPath, "utf8")]);
	if (!/(?:搜索|查找|搜到)[\s\S]*(?:打开|进入)[\s\S]*(?:切换|切到|选中)/.test(narration)) {
		throw new Error("口述转写应依次说明搜索、打开详情、切换标签三个动作");
	}
	const { model, protocol } = validateTrace(JSON.parse(trace));
	const dir = join(resolve(destination), skillName);
	const markdown = `---
name: ${skillName}
description: 在百炼北京模型广场搜索指定模型，打开详情并选择指定 API 代码示例协议，核对实际页面结果。
---

# 查看百炼模型详情和 API 协议

- 需要两个参数，\`model_id\` 是要从真实搜索结果精确匹配的模型 ID，\`api_protocol\` 是 OpenAI兼容、DashScope 或 Anthropic。
- 参数缺失时先向用户确认。使用当前会话的 Kit 工具清单查找已授权的 \`inspect_bailian_model\`，通过本机工具调用入口传入这两个参数。
- 只允许浏览模型广场、模型详情和 API 代码示例选项卡。工具返回失败时如实说明，避免尝试其他带写入或付费动作的入口。
- 完成条件是返回的模型 ID 与请求一致、详情路径以该模型 ID 结尾，而且返回的 API 协议为用户指定值。
- 反馈模型 ID、页面标题与已选协议。这次演示使用 ${model} 和 ${protocol}，实际执行使用本轮用户参数。
`;
	await mkdir(dir, { recursive: true });
	await writeFile(join(dir, "SKILL.md"), markdown, { flag: "wx" });
	console.log(join(dir, "SKILL.md"));
}

await main().catch((error) => {
	console.error(error.message);
	process.exitCode = 1;
});
