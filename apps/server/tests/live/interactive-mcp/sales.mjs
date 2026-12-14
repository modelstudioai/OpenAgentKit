import { App } from "@modelcontextprotocol/ext-apps";
import { drawSalesTrend } from "./sales-trend.mjs";

const app = new App({ name: "经营数据分析", version: "1.0.0" });
const get = (id) => document.getElementById(id);
const form = get("query");
const button = get("refresh");
const status = get("status");
const numbers = new Intl.NumberFormat("zh-CN");
const trend = get("trend");
const chartTypes = get("chart-types");
const lineButton = get("line-chart");
const barButton = get("bar-chart");
let latest;
let chartType = "line";

function element(tag, value) {
	const node = document.createElement(tag);
	node.textContent = value;
	return node;
}

function showStatus(message) {
	status.textContent = message;
	status.hidden = !message;
}

function paintTrend() {
	if (latest && !trend.hidden) drawSalesTrend(trend, latest.points, latest.metric);
}

function showChart(type) {
	chartType = type;
	const hasPoints = Boolean(latest.points.length);
	const hasTrend = latest.query.groupBy === "month";
	const showLine = hasTrend && type === "line";
	chartTypes.hidden = !hasPoints || !hasTrend;
	lineButton.setAttribute("aria-pressed", String(showLine));
	barButton.setAttribute("aria-pressed", String(!showLine));
	trend.hidden = !hasPoints || !showLine;
	get("chart").hidden = !hasPoints || showLine;
	paintTrend();
}

lineButton.addEventListener("click", () => showChart("line"));
barButton.addEventListener("click", () => showChart("bar"));
new ResizeObserver(paintTrend).observe(trend);

function render(response) {
	const result = response.structuredContent;
	if (response.isError || !result) {
		showStatus(response.content?.find((item) => item.type === "text")?.text ?? "查询失败，请重试。");
		get("filters").open = true;
		return;
	}
	const { query, metric, dimension, points, total, dataSource } = result;
	const nextType = latest?.query.groupBy === query.groupBy ? chartType : "line";
	latest = result;
	for (const field of form.elements) {
		if (field.name) field.value = query[field.name] ?? "";
	}
	const format = (value) => `${numbers.format(value)} ${metric.unit}`;
	get("source").textContent = dataSource;
	get("chart-title").textContent = `${metric.label} · 按${dimension}`;
	get("scope").textContent = [
		`${query.from} 至 ${query.to}`,
		query.region ?? "全部地区",
		query.channel ?? "全部渠道",
	].join(" · ");
	get("total").textContent = points.length ? format(total) : "—";
	trend.setAttribute(
		"aria-label",
		`${metric.label}月度折线图。${points.map(({ label, value }) => `${label} ${format(value)}`).join("，")}`,
	);
	get("dimension").textContent = dimension;
	get("metric").textContent = `${metric.label}（${metric.unit}）`;
	const maximum = Math.max(1, ...points.map(({ value }) => value));
	get("chart").replaceChildren(
		...points.map(({ label, value }) => {
			const row = document.createElement("li");
			const bar = document.createElement("span");
			bar.className = "sales-bar";
			bar.setAttribute("aria-hidden", "true");
			bar.style.setProperty("--fill", `${(value / maximum) * 100}%`);
			row.append(element("span", label), bar, element("strong", format(value)));
			return row;
		}),
	);
	get("rows").replaceChildren(
		...points.map(({ label, value }) => {
			const row = document.createElement("tr");
			const header = element("th", label);
			header.scope = "row";
			row.append(header, element("td", numbers.format(value)));
			return row;
		}),
	);
	get("values").hidden = !points.length;
	get("empty").hidden = Boolean(points.length);
	get("result").hidden = false;
	showChart(nextType);
	if (!points.length) get("filters").open = true;
	showStatus("");
}

button.addEventListener("click", async () => {
	if (button.disabled || !form.reportValidity()) return;
	const fields = new FormData(form);
	if (fields.get("from") > fields.get("to")) {
		showStatus("起始月份不能晚于结束月份。");
		return;
	}
	const args = Object.fromEntries([...fields].filter(([, value]) => value !== ""));
	button.disabled = true;
	get("result").setAttribute("aria-busy", "true");
	showStatus("正在查询…");
	try {
		render(await app.callServerTool({ name: "sales_refine", arguments: args }));
	} catch {
		showStatus("查询失败，请重试。");
	} finally {
		button.disabled = false;
		get("result").removeAttribute("aria-busy");
	}
});

app.ontoolresult = render;
void app.connect().then(
	() => {
		button.disabled = false;
	},
	() => showStatus("无法连接对话宿主。"),
);
