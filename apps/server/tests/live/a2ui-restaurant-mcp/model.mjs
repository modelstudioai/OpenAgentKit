import { createHash } from "node:crypto";
import bookingForm from "./fixtures/booking_form.json" with { type: "json" };
import confirmation from "./fixtures/confirmation.json" with { type: "json" };
import singleColumn from "./fixtures/single_column_list.json" with { type: "json" };
import twoColumn from "./fixtures/two_column_list.json" with { type: "json" };

const mockRestaurants = [
	["灶边小馆", "上海", "川菜", "静安区 · 南京西路", "4.9", "¥128", "麻婆豆腐 · 包间 · 适合聚餐", "mapotofu"],
	["椒响川味", "上海", "川菜", "徐汇区 · 衡山路", "4.7", "¥106", "宫保鸡丁 · 开放厨房", "kungpao"],
	["春禾粤馆", "上海", "粤菜", "黄浦区 · 新天地", "4.8", "¥146", "手工春卷 · 窗边座位", "springrolls"],
	["青叶食堂", "上海", "素食", "长宁区 · 愚园路", "4.6", "¥89", "时蔬炒饭 · 植物料理", "vegfriedrice"],
	["蜀香邻里", "深圳", "川菜", "南山区 · 科技园", "4.8", "¥110", "宫保鸡丁 · 大桌", "kungpao"],
	["春笼小厨", "深圳", "粤菜", "福田区 · 购物公园", "4.7", "¥138", "手工春卷 · 可选包间", "springrolls"],
].map(([name, city, cuisine, address, rating, price, specialty, photo]) => ({
	name,
	city,
	cuisine,
	address,
	rating: `★ ${rating}　${price}/人`,
	detail: `${cuisine} · ${address}\n\n${specialty}`,
	imageUrl: `mock-photo:${photo}`,
}));

function fromFixture(fixture, value, customize) {
	const [create, update, data] = structuredClone(fixture);
	create.createSurface.theme = { primaryColor: "#146453", font: "system-ui" };
	const components = update.updateComponents.components;
	customize(components, Object.fromEntries(components.map((component) => [component.id, component])));
	data.updateDataModel.value = value;
	return [create, update, data];
}

const text = (id, label) => ({ id, component: "Text", text: label });

function actionButton(id, label, name, context = {}) {
	const child = `${id}-label`;
	return [{ id, component: "Button", child, action: { event: { name, context } } }, text(child, label)];
}

const searchContext = { city: { path: "/city" }, cuisine: { path: "/cuisine" } };

function results(city, cuisine) {
	const matches = mockRestaurants
		.filter((item) => !city || item.city.includes(city))
		.filter((item) => !cuisine || item.cuisine.includes(cuisine));
	const columns = matches.length > 1 && matches.length % 2 === 0 ? 2 : 1;
	const items =
		columns === 1
			? matches
			: Array.from({ length: matches.length / 2 }, (_, index) => matches.slice(index * 2, index * 2 + 2));
	const messages = fromFixture(
		columns === 1 ? singleColumn : twoColumn,
		{
			title: "找餐厅",
			city,
			cuisine,
			items,
		},
		(components, byId) => {
			const [title, list] = byId.root.children;
			byId.root.children = [title, "search-city", "search-cuisine", "search-actions", "result-summary"];
			if (matches.length) byId.root.children.push(list);
			for (const component of components) {
				if (typeof component.text === "string" && component.text === "Book Now") component.text = "选择餐厅";
				if (component.component === "Image") component.variant = "mediumFeature";
			}
			components.push(
				{ id: "search-city", component: "TextField", label: "城市", value: searchContext.city },
				{ id: "search-cuisine", component: "TextField", label: "菜系（可留空）", value: searchContext.cuisine },
				{ id: "search-actions", component: "Row", children: ["search-submit", "search-sichuan", "search-clear"] },
				...actionButton("search-submit", "搜索餐厅", "search_restaurants", searchContext),
				...actionButton("search-sichuan", "仅看川菜", "search_restaurants", {
					city: searchContext.city,
					cuisine: "川菜",
				}),
				...actionButton("search-clear", "全部菜系", "search_restaurants", { city: searchContext.city, cuisine: "" }),
				text(
					"result-summary",
					matches.length
						? `${city || "全部城市"} · ${matches.length} 家餐厅 · 模拟数据`
						: "没有符合条件的餐厅。试试上海、深圳，或清空菜系。",
				),
			);
		},
	);
	return { stage: "results", count: matches.length, messages };
}

function restaurantByName(name) {
	const restaurant = mockRestaurants.find((item) => item.name === name);
	if (!restaurant) throw new Error("没有找到这家餐厅，请返回搜索结果重新选择。");
	return restaurant;
}

function booking(restaurant) {
	const tomorrow = new Date(Date.now() + 86_400_000).toISOString().slice(0, 10);
	const messages = fromFixture(
		bookingForm,
		{
			title: `预订 ${restaurant.name}`,
			address: `${restaurant.city} · ${restaurant.address}`,
			restaurantName: restaurant.name,
			partySize: "2",
			reservationTime: `${tomorrow}T19:00`,
			dietary: "",
			imageUrl: restaurant.imageUrl,
		},
		(components, byId) => {
			byId["party-size-field"].label = "用餐人数";
			byId["datetime-field"].label = "用餐日期与时间";
			byId["dietary-field"].label = "饮食备注（选填）";
			byId["restaurant-image"].variant = "mediumFeature";
			byId["submit-reservation-text"].text = "确认模拟预订";
			byId.root.children.push("return-to-search");
			components.push(
				...actionButton("return-to-search", "返回餐厅列表", "search_restaurants", {
					city: restaurant.city,
					cuisine: "",
				}),
			);
		},
	);
	return { stage: "booking", restaurant: restaurant.name, messages };
}

function confirm(restaurant, form) {
	const partySize = Number(form.partySize);
	const time = form.reservationTime ?? "";
	if (!Number.isInteger(partySize) || partySize < 1 || partySize > 12) throw new Error("用餐人数须在 1 至 12 人之间。");
	if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(?::\d{2})?$/.test(time) || !Number.isFinite(Date.parse(time))) {
		throw new Error("请选择有效的用餐日期与时间。");
	}
	const dateTime = time.slice(0, 16).replace("T", " ");
	const reference = `DEMO-${createHash("sha256").update(`${restaurant.name}|${partySize}|${dateTime}`).digest("hex").slice(0, 6).toUpperCase()}`;
	const messages = fromFixture(
		confirmation,
		{
			title: "模拟预订已确认",
			bookingDetails: `**${restaurant.name}**\n\n${restaurant.city} · ${restaurant.address}\n\n${dateTime} · ${partySize} 位`,
			dietaryRequirements: `饮食备注 · ${form.dietary?.trim() || "无"}`,
			imageUrl: restaurant.imageUrl,
		},
		(components, byId) => {
			byId["confirm-image"].variant = "mediumFeature";
			byId["confirm-text"].text = `模拟预订编号 ${reference}`;
			byId["confirmation-column"].children.push("new-search");
			components.push(
				...actionButton("new-search", "再找一家", "search_restaurants", { city: restaurant.city, cuisine: "" }),
			);
		},
	);
	return { stage: "confirmed", restaurant: restaurant.name, partySize, dateTime, reference, messages };
}

export function searchRestaurants({ city = "上海", cuisine = "" } = {}) {
	return results(city.trim(), cuisine.trim());
}

export function restaurantAction(action, input) {
	switch (action) {
		case "search_restaurants":
			return searchRestaurants(input);
		case "book_restaurant":
			return booking(restaurantByName(input.restaurantName));
		case "submit_booking":
			return confirm(restaurantByName(input.restaurantName), input);
		default:
			throw new Error("未知的餐厅面板操作。");
	}
}
