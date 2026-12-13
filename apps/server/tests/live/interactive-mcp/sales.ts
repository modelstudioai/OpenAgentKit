import { readFileSync } from "node:fs";
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";

const regions = ["华东", "华南", "华北"] as const;
const channels = ["官网", "电商平台", "门店"] as const;
const regionWeights = { 华东: 1.24, 华南: 0.9, 华北: 0.73 };
const channelWeights = { 官网: 0.79, 电商平台: 1.16, 门店: 0.67 };
const monthlyOrders = [218, 242, 269, 251, 310, 364];
const sampleRows = monthlyOrders.flatMap((base, index) =>
	regions.flatMap((region, r) =>
		channels.map((channel, c) => {
			const orders = Math.round(base * regionWeights[region] * channelWeights[channel]);
			return { month: `2026-0${index + 1}`, region, channel, orders, revenue: orders * (248 + c * 35 + r * 9) };
		}),
	),
);

const month = z.string().regex(/^\d{4}-(0[1-9]|1[0-2])$/);
const query = z.object({
	metric: z.enum(["revenue", "orders"]).describe("revenue=销售额（元），orders=订单量（单）"),
	groupBy: z.enum(["month", "region", "channel"]).describe("month=按月，region=按地区，channel=按渠道"),
	from: month.optional().describe("起始月份 YYYY-MM，含当月，缺省为 2026-01"),
	to: month.optional().describe("结束月份 YYYY-MM，含当月，缺省为 2026-06"),
	region: z.enum(regions).optional().describe("可选地区筛选"),
	channel: z.enum(channels).optional().describe("可选渠道筛选"),
});
const metrics = { revenue: { label: "销售额", unit: "元" }, orders: { label: "订单量", unit: "单" } };
const dimensions = { month: "月份", region: "地区", channel: "渠道" };

function runQuery({ metric, groupBy, from = "2026-01", to = "2026-06", region, channel }: z.infer<typeof query>) {
	if (from > to) return { isError: true, content: [{ type: "text" as const, text: "起始月份不能晚于结束月份。" }] };
	const sums = new Map<string, number>();
	for (const row of sampleRows) {
		if (row.month < from || row.month > to || (region && row.region !== region) || (channel && row.channel !== channel))
			continue;
		const label = row[groupBy];
		sums.set(label, (sums.get(label) ?? 0) + row[metric]);
	}
	const points = Array.from(sums, ([label, value]) => ({ label, value }));
	if (groupBy !== "month") points.sort((a, b) => b.value - a.value);
	const structuredContent = {
		query: { metric, groupBy, from, to, ...(region && { region }), ...(channel && { channel }) },
		metric: metrics[metric],
		dimension: dimensions[groupBy],
		points,
		total: points.reduce((sum, point) => sum + point.value, 0),
		dataSource: "合成销售数据 · 2026 年 1–6 月",
	};
	return { structuredContent, content: [{ type: "text" as const, text: JSON.stringify(structuredContent) }] };
}

export function registerSalesApp(server: McpServer, host: boolean) {
	const uri = "ui://openagentkit-demo/sales.html";
	server.registerResource("经营数据分析", uri, { mimeType: "text/html;profile=mcp-app" }, async () => ({
		contents: [
			{
				uri,
				mimeType: "text/html;profile=mcp-app",
				text: readFileSync(new URL("sales.html", import.meta.url), "utf8"),
			},
		],
	}));
	server.registerTool(
		"sales_chart",
		{
			description: "查合成销售数据并在对话中绘图。数据覆盖 2026 年 1–6 月，支持销售额和订单量。",
			inputSchema: query.shape,
			annotations: { readOnlyHint: true },
			_meta: { ui: { resourceUri: uri } },
		},
		async (input) => runQuery(input),
	);
	if (host) {
		server.registerTool(
			"sales_refine",
			{
				description: "从数据图表调整筛选并重新聚合。",
				inputSchema: query.shape,
				annotations: { readOnlyHint: true },
				_meta: { ui: { visibility: ["app"] } },
			},
			async (input) => runQuery(input),
		);
	}
}
