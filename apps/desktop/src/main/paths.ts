import { createHash } from "node:crypto";

export function sitePartition(origin: string): string {
	return `persist:kit-${createHash("sha256").update(new URL(origin).origin).digest("hex")}`;
}

export function devWebUrl(portValue?: string): string {
	const configured = portValue?.trim() || "5173";
	const port = Number(configured);
	if (!/^\d+$/.test(configured) || port < 1 || port > 65535)
		throw new Error("KIT_WEB_DEV_PORT 必须是 1 到 65535 之间的端口号");
	return `http://localhost:${port}/`;
}
