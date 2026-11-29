function historyMessage(item) {
	if (item.type !== "message" || !["user", "assistant"].includes(item.role) || !item.id) return undefined;
	const parts = (Array.isArray(item.content) ? item.content : [])
		.filter((part) => typeof part?.text === "string")
		.map((part) => ({ type: "text", text: part.text }));
	if (!parts.length) return undefined;
	const status = item.role === "assistant" && item.status === "in_progress" ? "streaming" : "done";
	return { id: item.id, role: item.role, status, parts };
}

export function asMessages(view) {
	const messages = new Map();
	for (const item of view?.items ?? []) {
		const message = historyMessage(item);
		if (message) messages.set(message.id, message);
	}
	const liveText = new Map();
	for (const event of view?.liveEvents ?? []) {
		const id = event.event_id;
		const delta = event.delta?.content?.text;
		if (!id || typeof delta !== "string" || messages.get(id)?.status === "done") continue;
		const current = liveText.get(id) ?? "";
		liveText.set(id, current + delta);
		messages.set(id, { id, role: "assistant", status: "streaming", parts: [{ type: "text", text: current + delta }] });
	}
	return [...messages.values()];
}
