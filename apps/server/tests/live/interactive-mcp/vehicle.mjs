import { App } from "@modelcontextprotocol/ext-apps";

const app = new App({ name: "选车助手", version: "1.0.0" });
const get = (id) => document.getElementById(id);
const query = get("query");
const candidates = get("candidates");
const details = get("details");
const output = get("result");
const status = get("status");
let revision = 0;
let selected;
let ready = false;

function clear() {
	revision++;
	selected = undefined;
	candidates.replaceChildren();
	details.disabled = true;
	output.textContent = "选中车型后可以查看详情。";
}

async function find() {
	const text = query.value.trim();
	if (!text || !ready) return;
	clear();
	const current = revision;
	status.textContent = "正在查找…";
	try {
		const response = await app.callServerTool({ name: "vehicle_search", arguments: { query: text } });
		if (current !== revision) return;
		if (response.isError) throw new Error();
		const { vehicles } = response.structuredContent;
		status.textContent = vehicles.length
			? `找到 ${vehicles.length} 款车型，请选择一款。`
			: "没有匹配车型，换个条件再试。";
		for (const car of vehicles) {
			const label = document.createElement("label");
			label.className = "candidate";
			const input = document.createElement("input");
			input.type = "radio";
			input.name = "vehicle";
			input.value = car.id;
			const info = document.createElement("span");
			const name = document.createElement("strong");
			name.textContent = car.name;
			const tags = document.createElement("small");
			tags.textContent = `${car.type} · ${car.energy} · ${car.use}`;
			info.append(name, tags);
			const price = document.createElement("strong");
			price.textContent = `${car.price} 万元`;
			input.addEventListener("change", () => {
				revision++;
				selected = car.id;
				details.disabled = false;
				output.textContent = "点击「查询所选车型」查看详情。";
			});
			label.append(input, info, price);
			candidates.append(label);
		}
	} catch {
		if (current === revision) status.textContent = "查询失败，请重试。";
	}
}

async function readDetails() {
	if (!selected) return;
	const current = ++revision;
	details.disabled = true;
	output.textContent = "正在查询所选车型…";
	try {
		const response = await app.callServerTool({ name: "vehicle_get", arguments: { id: selected } });
		if (current !== revision) return;
		const car = response.structuredContent?.vehicle;
		if (response.isError || !car) throw new Error();
		output.textContent = `${car.name} · ${car.price} 万元 · ${car.seats} 座。 ${car.detail}`;
	} catch {
		if (current === revision) output.textContent = "详情查询失败，请重试。";
	} finally {
		if (current === revision) details.disabled = false;
	}
}

query.addEventListener("input", () => {
	clear();
	status.textContent = "请重新查找车型。";
});
query.addEventListener("keydown", (event) => {
	if (event.key === "Enter" && !event.isComposing) void find();
});
get("search").addEventListener("click", () => void find());
details.addEventListener("click", () => void readDetails());
for (const button of document.querySelectorAll("[data-query]"))
	button.addEventListener("click", () => {
		query.value = button.dataset.query;
		void find();
	});
app.ontoolinput = ({ arguments: args }) => {
	if (!query.value && typeof args?.query === "string") query.value = args.query;
};
void app.connect().then(
	() => {
		ready = true;
	},
	() => {
		status.textContent = "无法连接对话宿主。";
	},
);
