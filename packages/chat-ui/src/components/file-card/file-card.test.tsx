import type { ChatMessage } from "@openagentkit/sdk/messages";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { ArtifactCard, Message } from "../message/index.tsx";
import { FileCard, fileIconType } from "./index.tsx";

describe("文件卡片", () => {
	// 下载依赖宿主处理器；只读转写不能伪装成可下载状态。
	it("缺少回调只展示文件，Artifact适配不制造无效下载入口", () => {
		const html = renderToStaticMarkup(<FileCard name="报告.pdf" type="application/pdf" />);
		expect(html).toContain('title="报告.pdf"');
		expect(html).not.toContain("<button");
		expect(renderToStaticMarkup(<ArtifactCard filename="报告.pdf" />)).not.toContain("<button");
		expect(
			renderToStaticMarkup(
				<Message
					message={{
						id: "artifact-only",
						role: "assistant",
						status: "done",
						parts: [{ type: "artifact", artifact: { file_id: "report", filename: "报告.pdf" } }],
					}}
				/>,
			),
		).not.toContain("<button");
	});

	// 已知类型走彩色图标，未知扩展回落 file 灰色空白文件兜底图标。
	it("产物卡按扩展名渲染彩色图标，未知扩展回落 file 兜底图标", () => {
		const html = renderToStaticMarkup(<ArtifactCard filename="报告.pdf" />);
		expect(html).toContain("<img");
		expect(html).toContain("data:image/png;base64,");
		const fallback = renderToStaticMarkup(<ArtifactCard filename="demo.xyz" />);
		expect(fallback).toContain("<img");
		expect(fallback).toContain("data:image/png;base64,");
		expect(fallback).not.toContain("XYZ");
	});

	// 同一文件在消息气泡与输入框附件必须同款：FileCard 已知类型同样走彩色类型图标。
	it("文件卡按扩展名渲染彩色类型图标，与输入框附件同款", () => {
		const html = renderToStaticMarkup(<FileCard name="报告.pdf" />);
		expect(html).toContain("<img");
		expect(html).toContain("data:image/png;base64,");
		expect(html).not.toContain(">PDF<");
	});

	// MIME 优先于扩展名；别名归并到家族图标，未收录扩展回落 undefined 交给调用方。
	it("fileIconType 按 MIME 优先判定并覆盖常见别名", () => {
		expect(fileIconType("任意.bin", "image/png")).toBe("img");
		expect(fileIconType("曲.mpeg", "audio/mpeg")).toBe("audio");
		expect(fileIconType("片.mkv", "video/x-matroska")).toBe("video");
		expect(fileIconType("报告.pdf")).toBe("pdf");
		expect(fileIconType("数据.csv")).toBe("xls");
		expect(fileIconType("脚本.tsx")).toBe("ts");
		expect(fileIconType("配置.yml")).toBe("yaml");
		expect(fileIconType("密钥.pem")).toBe("key");
		expect(fileIconType("demo.xyz")).toBeUndefined();
		expect(fileIconType("无扩展名")).toBeUndefined();
	});

	// 未知 MIME 不编造「文件」占位；类型词只认已知类型，徽标位由 file 兜底图标表达未知。
	it("已知类型展示类型词，未知或缺失类型不展示占位", () => {
		expect(renderToStaticMarkup(<FileCard name="demo" type="application/pdf" />)).toContain("PDF");
		expect(renderToStaticMarkup(<FileCard name="demo" type="audio/mpeg" />)).toContain("音频");
		expect(renderToStaticMarkup(<FileCard name="demo" type="text/csv" />)).toContain("表格");
		expect(renderToStaticMarkup(<FileCard name="demo.xyz" type="application/x-unknown" />)).not.toContain("文件");
		const unknown = renderToStaticMarkup(<FileCard name="demo.xyz" />);
		expect(unknown).toContain("data:image/png;base64,");
		expect(unknown).not.toContain("文件");
	});

	// 预览与下载必须可分别触发，不能嵌套button；加载或禁用时两条入口均不可触发。
	it("预览与下载是并列操作，加载与禁用阻止激活", () => {
		const props = { name: "报告.pdf", onClick: () => {}, onDownload: () => {} };
		const html = renderToStaticMarkup(<FileCard {...props} />);
		expect(html).toContain('aria-label="打开 报告.pdf"');
		expect(html).toContain('aria-label="下载 报告.pdf"');
		expect(html.match(/<button/g)).toHaveLength(2);
		expect(html).not.toMatch(/<button[^>]*>(?:(?!<\/button>).)*<button/s);
		for (const state of [{ disabled: true }, { loading: true }]) {
			const inactive = renderToStaticMarkup(<FileCard {...props} {...state} />);
			expect(inactive.match(/disabled=""/g)).toHaveLength(2);
		}
	});

	// 消息内产物卡的同款合同：宿主同时注入 onArtifactOpen 与 onArtifactDownload 时两条入口并列可达。
	it("消息产物卡在预览与下载回调齐备时渲染并列入口，只给下载时维持单入口", () => {
		const message: ChatMessage = {
			id: "artifact-card",
			role: "assistant",
			status: "done",
			parts: [{ type: "artifact", artifact: { file_id: "report", filename: "报告.pdf" } }],
		};
		const both = renderToStaticMarkup(
			<Message
				message={message}
				onArtifactOpen={(fileId) => {
					void fileId;
				}}
				onArtifactDownload={(fileId) => {
					void fileId;
				}}
			/>,
		);
		expect(both).toContain('aria-label="打开 报告.pdf"');
		expect(both).toContain('aria-label="下载 报告.pdf"');
		// 产物卡：文件名为按钮 + 独立预览图标 + 独立下载图标，三枚按钮平级不嵌套。
		expect(both.match(/<button/g)).toHaveLength(3);
		expect(both).not.toMatch(/<button[^>]*>(?:(?!<\/button>).)*<button/s);
		const downloadOnly = renderToStaticMarkup(<Message message={message} onArtifactDownload={() => undefined} />);
		expect(downloadOnly).toContain('aria-label="下载 报告.pdf"');
		expect(downloadOnly).not.toContain('aria-label="打开');
	});

	// 体积随消息分片进入 ArtifactCard；0 字节仍展示，非法/缺失值不污染类型 meta。
	it("消息产物卡展示文件体积，并与类型组合为 meta", () => {
		const message: ChatMessage = {
			id: "artifact-size",
			role: "assistant",
			status: "done",
			parts: [
				{
					type: "artifact",
					artifact: { file_id: "report", filename: "报告.pdf", content_type: "application/pdf", size: 1536 },
				},
			],
		};
		const html = renderToStaticMarkup(<Message message={message} />);
		expect(html).toContain("PDF · 1.5 KB");
		expect(renderToStaticMarkup(<ArtifactCard filename="空文件.txt" contentType="text/plain" size={0} />)).toContain(
			"文本 · 0 B",
		);
		expect(renderToStaticMarkup(<ArtifactCard filename="报告.pdf" contentType="application/pdf" />)).toContain("PDF");
	});

	// 预览入口按类型门控：不可预览的产物不能只留下点下去变下载的「眼睛」。
	it("不可预览类型隐藏预览入口，PDF/图片/HTML 保留", () => {
		const render = (filename: string) =>
			renderToStaticMarkup(<ArtifactCard filename={filename} onOpen={() => undefined} onDownload={() => undefined} />);

		const pptx = render("简单示例.pptx");
		expect(pptx).toContain('aria-label="下载 简单示例.pptx"');
		expect(pptx).not.toContain('aria-label="打开');
		expect(pptx.match(/<button/g)).toHaveLength(1);

		expect(render("报告.pdf")).toContain('aria-label="打开 报告.pdf"');
		expect(render("截图.png")).toContain('aria-label="打开 截图.png"');
		expect(render("页面.html")).toContain('aria-label="打开 页面.html"');
	});
});
