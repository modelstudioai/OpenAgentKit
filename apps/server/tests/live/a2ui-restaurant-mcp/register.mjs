import { appendFileSync } from "node:fs";
import { z } from "zod";
import { restaurantAction, searchRestaurants } from "./model.mjs";

const panelUri = "ui://a2ui-restaurant-finder/panel.html";
const panelType = "text/html;profile=mcp-app";
export const restaurantServerInfo = { name: "a2ui-restaurant-finder", version: "1.0.0" };

function trace(method, properties) {
	const destination = process.env.A2UI_RESTAURANT_TRACE;
	if (destination) {
		appendFileSync(destination, `${JSON.stringify({ time: new Date().toISOString(), method, ...properties })}\n`);
	}
}

function result(view) {
	const { messages, ...status } = view;
	return {
		content: [
			{ type: "text", text: JSON.stringify(status) },
			{
				type: "resource",
				resource: {
					uri: `a2ui://restaurant-finder/${status.stage}`,
					mimeType: "application/a2ui+json",
					text: JSON.stringify(messages),
				},
			},
		],
		structuredContent: { ...status, a2ui: messages },
	};
}

const optionalText = (length) => z.string().max(length).optional();
const searchFields = { city: optionalText(32), cuisine: optionalText(32) };

export function registerRestaurantApp(server, panel, allowActions) {
	server.registerResource("restaurant-finder", panelUri, { mimeType: panelType }, async () => {
		trace("resources/read", { uri: panelUri });
		return { contents: [{ uri: panelUri, mimeType: panelType, text: panel }] };
	});

	server.registerTool(
		"find_restaurants",
		{
			title: "打开 A2UI 找餐厅",
			description:
				"在 Codex 对话中打开官方 A2UI Restaurant Finder 演示。按城市和菜系查询模拟餐厅，并在面板中操作模拟订位。",
			inputSchema: searchFields,
			annotations: { readOnlyHint: true },
			_meta: { ui: { resourceUri: panelUri }, "openai/ui": { preferredModelDisplayMode: "fullscreen" } },
		},
		async (input) => {
			const view = searchRestaurants(input);
			trace("tools/call", { tool: "find_restaurants", count: view.count });
			return result(view);
		},
	);

	if (!allowActions) return;
	server.registerTool(
		"restaurant_ui_action",
		{
			title: "Restaurant Finder 面板操作",
			description: "只接收 A2UI 面板发送的模拟搜索、选餐厅和确认预订操作。",
			inputSchema: {
				action: z.enum(["search_restaurants", "book_restaurant", "submit_booking"]),
				input: z.object({
					...searchFields,
					restaurantName: optionalText(64),
					partySize: z.union([z.string().max(8), z.number()]).optional(),
					reservationTime: optionalText(32),
					dietary: optionalText(160),
				}),
			},
			annotations: { readOnlyHint: true },
			_meta: { ui: { visibility: ["app"] } },
		},
		async ({ action, input }) => {
			try {
				const view = restaurantAction(action, input);
				const { messages, ...status } = view;
				trace("tools/call", { tool: "restaurant_ui_action", action, ...status });
				return result(view);
			} catch (error) {
				trace("tools/call", { tool: "restaurant_ui_action", action, stage: "error" });
				return { isError: true, content: [{ type: "text", text: error.message }] };
			}
		},
	);
}
