import { Application, Ticker } from "pixi.js";

export const baseMotions = {
	listen: { label: "认真倾听", index: 3 },
	comfort: { label: "轻轻歪头", index: 1 },
	encourage: { label: "点头鼓励", index: 0 },
	reflect: { label: "沉思", index: 2 },
};

export const extraMotions = {
	surprised: { label: "挑眉惊讶", file: "haru_g_m05.motion3.json" },
	happy: { label: "开心庆祝", file: "haru_g_m21.motion3.json" },
	downcast: { label: "低头片刻", file: "haru_g_m08.motion3.json" },
	relax: { label: "轻轻摇摆", file: "haru_g_m19.motion3.json" },
};

export const motions = { ...baseMotions, ...extraMotions };
const modelUrl = "/live2d/model/Haru.model3.json";

async function loadSettings(signal) {
	const response = await fetch(modelUrl, { signal });
	if (!response.ok) throw new Error("找不到 Haru 模型，请按 README 准备角色素材");
	const json = await response.json();
	json.FileReferences.Motions.DemoReactions = Object.values(extraMotions).map(({ file }) => ({
		File: `motions/${file}`,
		FadeInTime: 0.5,
		FadeOutTime: 0.5,
	}));
	return { ...json, url: modelUrl };
}

function motionLocation(name) {
	if (Object.hasOwn(baseMotions, name)) return ["TapBody", baseMotions[name].index];
	return ["DemoReactions", Object.keys(extraMotions).indexOf(name)];
}

let coreReady;

function loadCore() {
	coreReady ??= new Promise((resolve, reject) => {
		const script = document.createElement("script");
		script.src = "/live2d/core.js";
		script.onload = () => {
			if (window.Live2DCubismCore) resolve();
			else reject(new Error("Cubism Core 初始化失败"));
		};
		script.onerror = () => reject(new Error("缺少 Cubism Core，请按 README 准备官方 SDK 素材"));
		document.head.append(script);
	});
	return coreReady;
}

export async function mountAvatar(canvas, readMouth, signal, onMotionFinish) {
	await loadCore();
	const { Live2DModel, MotionPriority, config } = await import("pixi-live2d-display/cubism4");
	signal.throwIfAborted();
	Live2DModel.registerTicker(Ticker);
	config.sound = false;

	const app = new Application({
		view: canvas,
		autoDensity: true,
		resolution: Math.min(devicePixelRatio, 2),
		antialias: true,
		backgroundAlpha: 0,
	});
	let observer;
	const dispose = () => {
		observer?.disconnect();
		app.destroy(false, { children: true, texture: true, baseTexture: true });
	};
	try {
		const model = await Live2DModel.from(await loadSettings(signal), {
			autoInteract: false,
			autoUpdate: false,
		});
		app.stage.addChild(model);
		signal.throwIfAborted();

		const internal = model.internalModel;
		if (!internal.coreModel.getDrawableRenderOrders()) {
			throw new Error("当前 Cubism Core 不兼容，请使用 Cubism 5 SDK for Web R4 的 Core");
		}
		await Promise.all(
			Object.keys(motions).map(async (name) => {
				if (!(await internal.motionManager.loadMotion(...motionLocation(name)))) {
					throw new Error(`Haru 缺少动作 ${name}`);
				}
			}),
		);
		signal.throwIfAborted();

		model.anchor.set(0.5);
		const { width: originalWidth, height: originalHeight } = model.getLocalBounds();
		const resize = () => {
			const { clientWidth: width, clientHeight: height } = canvas.parentElement;
			if (!width || !height) return;
			app.renderer.resize(width, height);
			model.position.set(width / 2, height * 0.54);
			model.scale.set(Math.min((width * 1.32) / originalWidth, (height * 1.03) / originalHeight));
		};
		observer = new ResizeObserver(resize);
		observer.observe(canvas.parentElement);
		resize();
		internal.on("beforeModelUpdate", () => {
			internal.coreModel.setParameterValueById("ParamMouthOpenY", readMouth());
		});
		internal.motionManager.on("motionFinish", onMotionFinish);
		app.ticker.add(() => model.update(app.ticker.deltaMS));
		signal.addEventListener("abort", dispose, { once: true });
		return {
			async play(name) {
				signal.throwIfAborted();
				if (!Object.hasOwn(motions, name)) throw new Error("Unknown Live2D motion");
				if (!(await model.motion(...motionLocation(name), MotionPriority.FORCE))) {
					throw new Error("Live2D motion did not start");
				}
			},
		};
	} catch (error) {
		dispose();
		throw error;
	}
}
