import { randomUUID } from "node:crypto";
import { BrowserWindow, screen, session } from "electron";

const directory = "https://www.weather.com.cn/zhejiang/hangzhou/index.shtml";
const forecast = "https://www.weather.com.cn/weather/101210101.shtml";

export interface HangzhouWeather {
	message: string;
	dateLabel: string;
	close(): void;
}

export async function readHangzhouWeather(display: string, parentSignal: AbortSignal): Promise<HangzhouWeather> {
	const signal = AbortSignal.any([parentSignal, AbortSignal.timeout(35_000)]);
	signal.throwIfAborted();
	const selected = screen.getAllDisplays().find(({ id }) => String(id >>> 0) === display);
	if (!selected) throw new Error("所选显示器不可用");
	const area = selected.workArea;
	const width = Math.min(area.width, 960);
	const height = Math.min(area.height, 720);
	const browserSession = session.fromPartition(`kit-weather-${randomUUID()}`, { cache: false });
	browserSession.setPermissionCheckHandler(() => false);
	browserSession.setPermissionRequestHandler((_webContents, _permission, callback) => callback(false));
	browserSession.webRequest.onBeforeRequest(({ url, resourceType }, callback) =>
		callback({ cancel: resourceType !== "mainFrame" || (url !== directory && url !== forecast) }),
	);
	browserSession.webRequest.onHeadersReceived(({ responseHeaders }, callback) => {
		callback({ responseHeaders: { ...responseHeaders, "Content-Security-Policy": ["default-src 'none'"] } });
	});
	const window = new BrowserWindow({
		x: area.x + Math.floor((area.width - width) / 2),
		y: area.y + Math.floor((area.height - height) / 2),
		width,
		height,
		show: false,
		movable: false,
		resizable: false,
		fullscreenable: false,
		skipTaskbar: true,
		title: "中国天气网 · 杭州天气查询",
		webPreferences: { session: browserSession, sandbox: true, contextIsolation: true, nodeIntegration: false },
	});
	const close = () => {
		signal.removeEventListener("abort", close);
		if (!window.isDestroyed()) window.destroy();
	};
	signal.addEventListener("abort", close, { once: true });
	window.webContents.setWindowOpenHandler(() => ({ action: "deny" }));
	window.webContents.on("will-frame-navigate", (event) => event.preventDefault());
	window.webContents.on("will-redirect", (event) => event.preventDefault());
	const verifyDisplay = () => {
		signal.throwIfAborted();
		if (window.isDestroyed()) throw new Error("天气浏览器已关闭");
		const bounds = window.getBounds();
		const current = screen.getAllDisplays().find(({ id }) => id === selected.id)?.bounds;
		if (
			!current ||
			bounds.x < current.x ||
			bounds.y < current.y ||
			bounds.x + bounds.width > current.x + current.width ||
			bounds.y + bounds.height > current.y + current.height
		)
			throw new Error("天气浏览器离开了获准显示器");
	};
	try {
		verifyDisplay();
		window.show();
		await window.loadURL(directory);
		verifyDisplay();
		const link: unknown = await window.webContents.executeJavaScript(`(() => {
			const matches = [...document.querySelectorAll('#forecastID a[title="杭州天气预报"]')]
				.filter(link => link.textContent.trim() === "杭州");
			return matches.length === 1 ? matches[0].href : null;
		})()`);
		if (
			window.webContents.getURL() !== directory ||
			(link !== forecast && link !== forecast.replace("https:", "http:"))
		)
			throw new Error("未在城市查询页核实杭州预报链接");
		await window.loadURL(forecast);
		verifyDisplay();
		const details = (await window.webContents.executeJavaScript(`(() => {
			const today = [...document.querySelectorAll('[id="7d"] ul.t > li')]
				.filter(row => row.querySelector("h1")?.textContent.includes("（今天）"));
			const row = today.length === 1 ? today[0] : null;
			return {
				title: document.title,
				published: document.querySelector("#fc_24h_internal_update_time")?.value,
				day: row?.querySelector("h1")?.textContent.trim(),
				conditions: row?.querySelector(".wea")?.textContent.trim(),
				high: row?.querySelector(".tem > span")?.textContent.trim(),
				low: row?.querySelector(".tem > i")?.textContent.trim(),
			};
		})()`)) as Record<string, string | undefined>;
		verifyDisplay();
		const date = new Intl.DateTimeFormat("sv-SE", { timeZone: "Asia/Shanghai" }).format(new Date());
		const [, month, day] = date.split("-");
		const high = details.high;
		const low = details.low?.replace(/℃$/, "");
		const conditions = details.conditions;
		if (
			window.webContents.getURL() !== forecast ||
			!details.title?.startsWith("杭州天气预报") ||
			!month ||
			!day ||
			!details.published?.startsWith(date.replaceAll("-", "")) ||
			details.day !== `${Number(day)}日（今天）` ||
			!conditions ||
			!/^[\p{Script=Han}]{1,16}$/u.test(conditions) ||
			!high ||
			!low ||
			!/^[-]?\d{1,2}$/.test(high) ||
			!/^[-]?\d{1,2}$/.test(low) ||
			Number(low) > Number(high)
		)
			throw new Error("无法核实杭州当天预报的日期、天气和气温");
		const dateLabel = `${Number(month)}月${Number(day)}日`;
		return { dateLabel, message: `${dateLabel}杭州天气：${conditions}，${low}–${high}℃。来源：中国天气网。`, close };
	} catch (error) {
		close();
		throw error;
	}
}
