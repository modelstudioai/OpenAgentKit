import { App } from "@modelcontextprotocol/ext-apps";
import { z } from "zod";

const todos = z.object({
	todos: z.array(z.object({ id: z.string(), title: z.string(), completed: z.boolean() })),
});
const app = new App({ name: "TODO 面板", version: "1.0.0" });
const controls = document.querySelector("#controls");
const title = document.querySelector("#title");
const add = document.querySelector("#add");
const list = document.querySelector("ul");
const status = document.querySelector('[role="status"]');
let busy = false;
let startedAction = false;

function draw(result) {
	if (result.isError) throw new Error("远程待办操作失败");
	const state = todos.parse(
		result.structuredContent ?? JSON.parse(result.content[0]?.type === "text" ? result.content[0].text : "{}"),
	);
	list.replaceChildren();
	for (const todo of state.todos) {
		const row = document.createElement("li");
		const text = document.createElement("span");
		text.textContent = todo.title;
		const complete = document.createElement("button");
		complete.type = "button";
		complete.textContent = todo.completed ? "已完成" : "完成";
		complete.disabled = todo.completed;
		if (todo.completed) complete.dataset.completed = "true";
		complete.addEventListener("click", () => void run("todo_complete", { id: todo.id }));
		row.append(text, complete);
		list.append(row);
	}
	status.textContent = state.todos.length === 0 ? "暂无待办" : "";
}

async function run(name, args = {}) {
	if (busy) return false;
	busy = true;
	startedAction = true;
	controls.setAttribute("aria-busy", "true");
	try {
		draw(await app.callServerTool({ name, arguments: args }));
		return true;
	} catch {
		status.textContent = "操作未确认，请重新打开面板查看当前状态。";
		return false;
	} finally {
		controls.removeAttribute("aria-busy");
		busy = false;
	}
}

async function createTodo() {
	const text = title.value.trim();
	if (text && (await run("todo_create", { title: text }))) title.value = "";
}

add.addEventListener("click", () => void createTodo());
title.addEventListener("keydown", (event) => {
	if (event.key === "Enter" && !event.isComposing) {
		event.preventDefault();
		void createTodo();
	}
});
app.ontoolresult = (result) => {
	if (startedAction) return;
	try {
		draw(result);
	} catch {
		status.textContent = "正在读取远程待办…";
	}
};
void app.connect().then(
	() => run("todo_list"),
	() => {
		status.textContent = "无法连接对话宿主。";
	},
);
