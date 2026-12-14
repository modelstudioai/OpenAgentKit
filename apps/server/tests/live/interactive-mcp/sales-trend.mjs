const numbers = new Intl.NumberFormat("zh-CN", { maximumFractionDigits: 2 });

export function drawSalesTrend(canvas, points, metric) {
	const { width, height } = canvas.getBoundingClientRect();
	const context = canvas.getContext("2d");
	if (!context || width < 100 || height === 0) return;
	const ratio = window.devicePixelRatio || 1;
	canvas.width = Math.round(width * ratio);
	canvas.height = Math.round(height * ratio);
	context.scale(ratio, ratio);

	const styles = getComputedStyle(canvas);
	const accent = styles.getPropertyValue("--sales-chart-accent").trim();
	const maximum = Math.max(1, ...points.map(({ value }) => value));
	const magnitude = 10 ** Math.floor(Math.log10(maximum / 4));
	const step = Math.max(1, Math.ceil(maximum / 4 / magnitude) * magnitude);
	const topValue = step * 4;
	const tick = (value) =>
		metric.unit === "元" && topValue >= 10000 ? `${numbers.format(value / 10000)} 万` : numbers.format(value);
	context.font = `12px ${styles.fontFamily}`;
	const left = context.measureText(tick(topValue)).width + 12;
	const right = width - 14;
	const top = 12;
	const bottom = height - 26;
	const y = (value) => bottom - (value / topValue) * (bottom - top);
	const columns = points.map(({ value }, index) => ({
		x: points.length === 1 ? (left + right) / 2 : left + (index / (points.length - 1)) * (right - left),
		y: y(value),
	}));

	context.strokeStyle = styles.borderTopColor;
	context.fillStyle = styles.color;
	context.textAlign = "right";
	context.textBaseline = "middle";
	for (let index = 0; index <= 4; index++) {
		const level = y(index * step);
		context.beginPath();
		context.moveTo(left, level);
		context.lineTo(right, level);
		context.stroke();
		context.fillText(tick(index * step), left - 8, level);
	}
	context.textAlign = "center";
	for (const [index, { label }] of points.entries()) {
		context.fillText(`${Number(label.slice(5))} 月`, columns[index].x, height - 9);
	}

	if (columns.length > 1) {
		context.beginPath();
		context.moveTo(columns[0].x, bottom);
		for (const point of columns) context.lineTo(point.x, point.y);
		context.lineTo(columns.at(-1).x, bottom);
		context.closePath();
		context.fillStyle = accent;
		context.globalAlpha = 0.1;
		context.fill();
		context.globalAlpha = 1;
	}
	context.beginPath();
	context.moveTo(columns[0].x, columns[0].y);
	for (const point of columns.slice(1)) context.lineTo(point.x, point.y);
	context.strokeStyle = accent;
	context.lineWidth = 2.5;
	context.lineJoin = "round";
	context.stroke();
	for (const point of columns) {
		context.beginPath();
		context.arc(point.x, point.y, 3.5, 0, Math.PI * 2);
		context.fillStyle = styles.backgroundColor;
		context.fill();
		context.stroke();
	}
}
