import { basicCatalog } from "@a2ui/lit/v0_9";
import { renderMarkdown } from "@a2ui/markdown-it";
import { MessageProcessor, setMarkdownRenderer } from "@a2ui/web_core/v0_9";
import { App } from "@modelcontextprotocol/ext-apps";
import { html, render } from "lit";

setMarkdownRenderer(renderMarkdown);

const root = document.querySelector("#restaurant-surface");
const status = document.querySelector("#restaurant-status");
const app = new App(
	{ name: "restaurant-finder", version: "1.0.0" },
	{
		availableDisplayModes: ["inline", "fullscreen"],
	},
	{ autoResize: true },
);

const processor = new MessageProcessor([basicCatalog], performAction);
let currentSurface;
let pending = false;

processor.onSurfaceCreated((surface) => {
	render(html`<a2ui-surface .surface=${surface}></a2ui-surface>`, root);
});

function replacePhoto(_key, value) {
	return typeof value === "string" && Object.hasOwn(RESTAURANT_PHOTOS, value) ? RESTAURANT_PHOTOS[value] : value;
}

function showResult(result) {
	if (result.isError) {
		throw new Error(result.content?.find((item) => item.type === "text")?.text ?? "面板操作失败。");
	}
	const embedded = result.content?.find(
		(item) => item.type === "resource" && item.resource.mimeType === "application/a2ui+json",
	);
	const payload = embedded?.resource.text ?? JSON.stringify(result.structuredContent?.a2ui ?? []);
	const messages = JSON.parse(payload, replacePhoto);
	const nextSurface = messages.find((message) => message.createSurface)?.createSurface.surfaceId;
	if (!nextSurface) throw new Error("服务未返回可渲染的 A2UI 界面。");
	if (currentSurface) processor.processMessages([{ version: "v0.9", deleteSurface: { surfaceId: currentSurface } }]);
	processor.processMessages(messages);
	currentSurface = nextSurface;
	status.textContent = "";
}

async function performAction(action) {
	if (pending) return;
	pending = true;
	root.inert = true;
	status.textContent = "正在更新…";
	try {
		showResult(
			await app.callServerTool({
				name: "restaurant_ui_action",
				arguments: { action: action.name, input: action.context },
			}),
		);
	} catch (error) {
		status.textContent = error.message;
	} finally {
		pending = false;
		root.inert = false;
	}
}

app.ontoolresult = (result) => {
	try {
		showResult(result);
	} catch (error) {
		status.textContent = error.message;
	}
};

app.onhostcontextchanged = ({ theme }) => {
	if (theme) document.documentElement.dataset.theme = theme;
};

app
	.connect()
	.then(() => {
		const { theme } = app.getHostContext() ?? {};
		if (theme) document.documentElement.dataset.theme = theme;
	})
	.catch(() => {
		status.textContent = "暂时无法连接 MCP Apps 宿主。";
	});
