import { App } from "@modelcontextprotocol/ext-apps";

const app = new App({ name: "百炼训练任务", version: "1.0.0" });
const get = (id) => document.getElementById(id);
const model = get("model");
const trainFile = get("train-file");
const validationMode = get("validation-mode");
const validationFile = get("validation-file");
const preview = get("preview");
const status = get("status");
const job = get("job");
const basic = get("basic-fields");
const advanced = get("advanced-fields");
const buttons = ["review", "create", "test"].map(get);
const fields = new Map();
let revision = 0;
let busy = false;
let ready = false;
let hasRun = false;
let timer;

const fieldLabels = {
	n_epochs: "训练轮数",
	batch_size: "批大小",
	learning_rate: "学习率",
	max_length: "最大序列长度",
	lora_rank: "LoRA 秩",
	lora_alpha: "LoRA 缩放系数",
	lora_dropout: "LoRA Dropout",
};

function actionState() {
	for (const button of buttons) button.disabled = !ready || busy || hasRun || !trainFile.value;
}

async function tool(name, args = {}) {
	const response = await app.callServerTool(
		{ name, arguments: args },
		{ timeout: name === "training_submit" ? 300_000 : 15_000 },
	);
	if (response.isError) throw new Error(response.content?.[0]?.text ?? "请求未完成。");
	return response.structuredContent ?? {};
}

function option(value, label) {
	const element = document.createElement("option");
	element.value = value;
	element.textContent = label;
	return element;
}

function renderField(value) {
	const wrapper = document.createElement("label");
	wrapper.textContent = fieldLabels[value.name] ?? value.name;
	const input = document.createElement(value.values?.length ? "select" : "input");
	if (input instanceof HTMLSelectElement) {
		for (const item of value.values) input.append(option(item, item));
	} else {
		input.type = value.name === "learning_rate" ? "text" : "number";
		if (value.min !== undefined) input.min = value.min;
		if (value.max !== undefined) input.max = value.max;
		if (value.step !== undefined) input.step = value.step;
	}
	input.value = value.defaultValue;
	input.disabled = !value.editable;
	input.addEventListener("input", hidePreview);
	wrapper.append(input);
	(value.advanced ? advanced : basic).append(wrapper);
	fields.set(value.name, input);
}

function hidePreview() {
	preview.hidden = true;
}

async function loadOptions() {
	const current = ++revision;
	ready = false;
	actionState();
	hidePreview();
	basic.replaceChildren();
	advanced.replaceChildren();
	fields.clear();
	try {
		const data = await tool("training_options", { model: model.value });
		if (current !== revision) return;
		get("workspace").textContent = `北京 · 业务空间 ${data.workspaceId} · 按训练 Token 计费`;
		const trainSelection = trainFile.value;
		const validationSelection = validationFile.value;
		const list = [];
		for (const file of data.files) list.push([file.id, file.name]);
		trainFile.replaceChildren(...list.map(([id, name]) => option(id, name)));
		validationFile.replaceChildren(option("", "请选择"), ...list.map(([id, name]) => option(id, name)));
		if (list.some(([id]) => id === trainSelection)) trainFile.value = trainSelection;
		if (list.some(([id]) => id === validationSelection)) validationFile.value = validationSelection;
		for (const item of data.fields) renderField(item);
		ready = true;
		status.textContent = list.length ? "填写完成后可预览实际请求。" : "当前没有配置可用的调优文件。";
	} catch (error) {
		if (current === revision) status.textContent = error.message;
	} finally {
		if (current === revision) {
			model.disabled = hasRun;
			actionState();
		}
	}
}

function request(demo) {
	const hyper = Object.fromEntries(
		[...fields].filter(([, field]) => !field.disabled).map(([name, field]) => [name, field.value]),
	);
	return {
		model: model.value,
		trainingFile: trainFile.value,
		...(validationMode.value === "file" ? { validationFile: validationFile.value } : {}),
		hyper,
		demo,
	};
}

function renderOperation(operation) {
	if (!operation) return;
	hasRun = true;
	actionState();
	const receipt = operation.receipt ?? {};
	job.dataset.phase = operation.phase ?? "";
	job.textContent = [
		operation.label,
		receipt.jobId && `任务 ID ${receipt.jobId}`,
		receipt.status && `百炼状态 ${receipt.status}`,
		receipt.createRequestId && `创建请求 ${receipt.createRequestId}`,
		receipt.cancelRequestId && `取消请求 ${receipt.cancelRequestId}`,
		receipt.usage !== undefined && `训练用量 ${receipt.usage} Token`,
	]
		.filter(Boolean)
		.join(" · ");
}

async function monitor() {
	try {
		const { operation } = await tool("training_status");
		renderOperation(operation);
		if (!operation || operation.terminal) return;
	} catch (error) {
		job.textContent = error.message;
		if (!hasRun) return;
	}
	timer = setTimeout(() => void monitor(), 1500);
}

async function act(action, demo = false) {
	if (busy || hasRun) return;
	busy = true;
	actionState();
	try {
		const data = await tool(action, request(demo));
		if (action === "training_preview") {
			preview.textContent = JSON.stringify(data.payload, null, 2);
			preview.hidden = false;
		} else if (data.operation) {
			renderOperation(data.operation);
			void monitor();
		}
		status.textContent = data.cancelled ? "提交已放弃。" : "";
	} catch (error) {
		status.textContent = error.message;
	} finally {
		busy = false;
		actionState();
	}
}

model.addEventListener("change", () => void loadOptions());
validationMode.addEventListener("change", () => {
	get("validation-field").hidden = validationMode.value !== "file";
	hidePreview();
});
trainFile.addEventListener("change", hidePreview);
validationFile.addEventListener("change", hidePreview);
get("review").addEventListener("click", () => void act("training_preview"));
get("create").addEventListener("click", () => void act("training_submit"));
get("test").addEventListener("click", () => void act("training_submit", true));
addEventListener("pagehide", () => clearTimeout(timer));
void app.connect().then(
	async () => {
		await loadOptions();
		await monitor();
	},
	() => {
		status.textContent = "无法连接对话宿主。";
	},
);
