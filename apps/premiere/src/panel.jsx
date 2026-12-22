import { ConfirmDialog, MessageList } from "@openagentpack/kit-chat-ui";
import { useCallback, useEffect, useRef, useState } from "react";
import { createRoot } from "react-dom/client";
import "@openagentpack/kit-chat-ui/index.css";
import "@openagentpack/kit-chat-ui/theme.css";
import { defaults, id, isExtend, modes, rates, ratios, tools } from "./domain.js";
import "./panel.css";

const tabs = { video: "视频", image: "图片", ma: "MA 助手", jobs: "作品" };

import { Jobs } from "./results.jsx";

const statuses = {
	take: "提取序列画面",
	choose: "选择文件夹",
	confirm: "提交本批任务",
	refresh: "同步生成进度",
	setup: "检查 MA 配置",
	provision: "准备 MA 资源",
	pick: "读取素材",
	send: "发送消息",
	poll: "查看会话",
	test: "检查权限",
	preview: "载入作品",
};
const newDraft = (mode) => ({ ...defaults, mode, media: [], size: "1328*1328" });
function Mark() {
	return (
		<svg
			aria-hidden="true"
			width="27"
			height="27"
			viewBox="0 0 32 32"
			fill="none"
			stroke="currentColor"
			strokeWidth="3.5"
			strokeLinecap="round"
		>
			<path d="M3 18v-4M9 23V8M15 28V4M21 23V10M27 19v-5" />
		</svg>
	);
}
function Select({ label, value, onChange, options }) {
	return (
		<label className="form">
			{label}
			<select value={value} onChange={(e) => onChange(e.target.value)}>
				{Object.entries(options).map(([k, v]) => (
					<option key={k} value={k}>
						{v}
					</option>
				))}
			</select>
		</label>
	);
}
const options = (array) => Object.fromEntries(array.map((v) => [v, v]));
function Check({ value, label, set }) {
	return (
		<label className="check">
			<input type="checkbox" checked={value} onChange={(e) => set(e.target.checked)} />
			{label}
		</label>
	);
}
function Media({ draft, update, run, take, pick, ma = false }) {
	const [url, U] = useState("");
	const list = draft.media;
	const change = (media) => update({ media });
	return (
		<section className="stack">
			<div className="line">
				<b>参考素材 {list.length || ""}</b>
				<button type="button" className="link" onClick={() => pick("files")}>
					＋ 本地文件
				</button>
			</div>
			<div className="row">
				<button type="button" onClick={() => take("playhead")}>
					播放头取帧
				</button>
				<button type="button" onClick={() => take("pair")}>
					两镜之间
				</button>
				<button type="button" onClick={() => pick("bin")}>
					素材箱
				</button>
				<details>
					<summary>更多取材</summary>
					<div className="stack well">
						<div className="row">
							<button type="button" onClick={() => take("in")}>
								选中片头
							</button>
							<button type="button" onClick={() => take("out")}>
								选中片尾
							</button>
						</div>
						<button type="button" onClick={() => pick("clip")}>
							截取选中片段 · 选择 MP4 预设
						</button>
						<small>
							仅取源素材入出点，需要 Media Encoder 和 H.264 .epr 预设。如需叠轨或字幕，请选择已导出的本地文件。
						</small>
						{!ma && (
							<div className="line">
								<input
									aria-label="HTTPS 图片地址"
									value={url}
									placeholder="https:// 图片地址"
									onChange={(e) => U(e.target.value)}
								/>
								<button
									type="button"
									onClick={() =>
										run("addUrl", { url }, (a) => {
											change([...list, ...a]);
											U("");
										})
									}
								>
									添加
								</button>
							</div>
						)}
					</div>
				</details>
			</div>
			{list.map((a, i) => (
				<div className="asset" key={a.id}>
					{a.thumb ? <img src={a.thumb} alt={a.label} /> : <span className="kind">{a.kind}</span>}
					<div className="stretch">
						<b>{draft.mode === "pair" ? (i === 0 ? "首帧" : "尾帧") : a.label}</b>
						<small>{a.label !== a.name ? a.label : a.name}</small>
						{a.kind !== "image" && (
							<label>
								秒数{" "}
								<input
									type="number"
									className="seconds"
									min="2"
									max="45"
									step="any"
									disabled={!!a.detected}
									value={a.seconds || ""}
									onChange={(e) => change(list.map((x) => (x.id === a.id ? { ...x, seconds: e.target.value } : x)))}
								/>
							</label>
						)}
					</div>
					{i > 0 && (
						<button
							type="button"
							aria-label="向上移动"
							onClick={() => {
								const copy = [...list];
								copy.splice(i, 1);
								copy.splice(i - 1, 0, a);
								change(copy);
							}}
						>
							↑
						</button>
					)}
					<button type="button" aria-label="移除此素材" onClick={() => change(list.filter((x) => x.id !== a.id))}>
						×
					</button>
				</div>
			))}
		</section>
	);
}
function Editor({ draft, update, image, review, mediaProps }) {
	const d = draft;
	const special = d.mode === "edit" || isExtend(d.mode);
	return (
		<>
			<div className="choices">
				{Object.entries(modes)
					.filter(([k]) => !!tools[k] === image)
					.map(([mode, name]) => (
						<button type="button" key={mode} aria-pressed={d.mode === mode} onClick={() => update({ mode })}>
							{name}
						</button>
					))}
			</div>
			<Media {...mediaProps} />
			<label className="form">
				<span className="line">
					<b>提示词</b>
					<small>独立一行 --- 可分组</small>
				</span>
				<textarea
					rows="4"
					placeholder={image ? "描述主体、背景和画面风格…" : "描述镜头运动、光线和希望发生的变化…"}
					value={d.prompt}
					onChange={(e) => update({ prompt: e.target.value })}
				/>
			</label>
			{!image ? (
				<div className="grid">
					<Select
						label="分辨率"
						value={d.resolution}
						options={options(Object.keys(rates))}
						onChange={(resolution) => update({ resolution })}
					/>
					<Select
						label="时长"
						value={d.mode === "edit" ? -1 : d.duration}
						options={
							d.mode === "edit"
								? { "-1": "跟随输入" }
								: { "-1": "智能", ...Object.fromEntries(Array.from({ length: 44 }, (_, i) => [i + 2, i + 2 + " 秒"])) }
						}
						onChange={(v) => update({ duration: Number(v) })}
					/>
					<Select
						label="画幅"
						value={special ? "adaptive" : d.ratio}
						options={special ? { adaptive: "跟随输入" } : { ...options(ratios), adaptive: "自适应" }}
						onChange={(ratio) => update({ ratio })}
					/>
					<Select
						label="每组数量"
						value={d.count}
						options={options([1, 2, 3, 4, 5, 6, 8, 10, 12, 16, 20])}
						onChange={(v) => update({ count: Number(v) })}
					/>
				</div>
			) : (
				<div className="grid">
					{d.mode === "gen" && (
						<Select
							label="图像尺寸"
							value={d.size}
							options={options(["1328*1328", "1664*928", "928*1664", "1472*1104", "1104*1472"])}
							onChange={(size) => update({ size })}
						/>
					)}
					<Select
						label="每组数量"
						value={d.count}
						options={options([1, 2, 3, 4, 5, 6])}
						onChange={(v) => update({ count: Number(v) })}
					/>
					<label className="form">
						单价（元 / 次，可选）
						<input
							type="number"
							min="0"
							step="any"
							value={d.unit}
							onChange={(e) => update({ unit: e.target.value })}
							placeholder="按账单结算"
						/>
					</label>
				</div>
			)}
			{!image && (
				<details>
					<summary>
						输出设置 · {d.format.toUpperCase()} · {d.audio ? "有声" : "静音"}
					</summary>
					<div className="row well">
						<Check value={d.audio} label="声音" set={(audio) => update({ audio })} />
						<Check value={d.lastFrame} label="返回尾帧" set={(lastFrame) => update({ lastFrame })} />
						<Check value={d.watermark} label="水印" set={(watermark) => update({ watermark })} />
						<Select
							label="格式"
							value={d.format}
							options={{ mp4: "MP4", mov: "MOV" }}
							onChange={(format) => update({ format })}
						/>
					</div>
				</details>
			)}
			<button type="button" className="main" onClick={review}>
				核对本批任务 <span>→</span>
			</button>
		</>
	);
}
function Review({ batch: b, back, confirm, folder }) {
	return (
		<section className="stack">
			<div className="line">
				<h2>整批确认</h2>
				<button type="button" onClick={back}>
					返回修改
				</button>
			</div>
			<div className="well stack">
				<div className="line">
					<b>
						{modes[b.mode]} · {b.items.length} {b.image ? "张" : "条"}
					</b>
					<b className="price">{b.price ? "约 ¥" + b.price : "费用待核实"}</b>
				</div>
				{b.image ? (
					<p>
						{tools[b.mode]} · {b.mode === "gen" ? b.params.size : "使用参考图"}
					</p>
				) : (
					<>
						<p>
							{b.params.resolution} · {b.params.ratio} · {b.params.output_format} · {b.params.audio ? "有声" : "静音"}
							{b.params.watermark ? " · 水印" : ""}
							{b.params.return_last_frame ? " · 返回尾帧" : ""}
						</p>
						<p>
							视频输入 {b.input.toFixed(2)} 秒　输出 {b.approx ? "预计至多" : ""} {b.output.toFixed(2)} 秒
						</p>
					</>
				)}
				<small>
					{b.image ? "图片按工具实际调用计费，估价使用填写的单价。" : "按北京原价估算，优惠和实际时长以账单为准。"}{" "}
					本批完成后保存到 {folder}。
				</small>
			</div>
			{b.media.map((a, i) => (
				<div className="asset" key={a.id}>
					{a.thumb && <img src={a.thumb} alt={a.label} />}
					<span>
						{b.mode === "pair" ? (i === 0 ? "首帧 · " : "尾帧 · ") : ""}
						{a.label || a.name} {a.seconds > 0 ? a.seconds + " 秒" : ""}
					</span>
				</div>
			))}
			{b.prompts.map((p, i) => (
				<div className="well" key={b.items[i].id}>
					<small>
						第 {i + 1} 组 · {b.items.length / b.prompts.length} 次
					</small>
					<p>{p}</p>
				</div>
			))}
			<small>确认后会将上述素材发送至百炼并产生费用。结果未知时不会自动重发。高清重生需要另行确认。</small>
			<button type="button" className="main" onClick={confirm}>
				确认付费生成 {b.items.length} {b.image ? "张" : "条"}
			</button>
		</section>
	);
}
function Header({ s, run, err, E, info, busy }) {
	return (
		<>
			<header className="line">
				<div className="row brand">
					<Mark />
					<div>
						<h1>HappyWan</h1>
						<small>
							{s.project || "Premiere Pro"}
							{s.sequence ? " / " + s.sequence : ""}
						</small>
					</div>
				</div>
				<div className="row">
					<button type="button" className="link" title="刷新工程" onClick={() => run("state")}>
						刷新
					</button>
					<button type="button" onClick={() => run("settings")}>
						{s.connected ? "连接设置" : "配置百炼"}
					</button>
				</div>
			</header>
			{err && (
				<button type="button" className="alert" onClick={() => E("")}>
					{err} ×
				</button>
			)}
			{info && (
				<p role="status" className="note">
					{info}
				</p>
			)}
			{busy && (
				<small className="progress" role="status">
					{busy}…
				</small>
			)}
		</>
	);
}
function Chat({ s, run, a, decide, setup, grant, mediaProps, adopt, vision, V, text, X, send }) {
	return (
		<>
			{!s.hasMA && (
				<button type="button" className="main" onClick={setup}>
					自动准备 MA 剪辑助手
				</button>
			)}
			{s.hasMA && !s.grant && (
				<button type="button" className="main" onClick={grant}>
					授权 MA 使用当前工程
				</button>
			)}
			{s.grant && (
				<div className="row">
					<button type="button" onClick={() => run("grant", { allow: false })}>
						撤销工程授权
					</button>
					{s.session && (
						<>
							<button type="button" onClick={() => run("poll")}>
								同步会话
							</button>
							<button type="button" disabled={!!a.length || s.ma.busy} onClick={() => run("newChat")}>
								新对话
							</button>
						</>
					)}
				</div>
			)}
			<div className="history">
				<MessageList
					messages={s.ma.messages}
					pending={s.ma.busy}
					empty={<p>选中前后两个镜头，让 MA 帮你写一个转场。你可以修改建议，再决定是否生成。</p>}
				/>
			</div>
			{s.action && (
				<small>
					最近的本地操作 ·{" "}
					{
						{
							read_sequence_context: "读取序列",
							list_project_media: "查看素材",
							capture_frame: "提取参考帧",
							prepare_generation_draft: "准备草稿",
							get_generation_status: "查询任务",
						}[s.action]
					}
				</small>
			)}
			{s.draft && (
				<div className="well stack">
					<b>建议草稿 · {modes[s.draft.mode]}</b>
					<p>{s.draft.prompt}</p>
					<button type="button" className="strong" onClick={() => adopt(s.draft)}>
						采用草稿 · 不提交
					</button>
				</div>
			)}
			{!!a.length && (
				<div className="well stack">
					<b>图片 MCP 请求 · {a.length} 次</b>
					{a.map((x) => (
						<p key={x.call_id}>
							{x.name} · {x.arguments}
						</p>
					))}
					<small>费用按百炼工具账单结算。无法核价时可拒绝，返回图片面板。</small>
					<div className="row">
						<button type="button" onClick={() => decide(false)}>
							拒绝
						</button>
						<button type="button" className="strong" disabled={!s.folder} onClick={() => decide(true)}>
							整批同意并付费生成
						</button>
					</div>
				</div>
			)}
			<Media {...mediaProps} />
			<Check label="将上方本地图片发给 MA 看图分析" value={vision} set={V} />
			<textarea
				aria-label="发给 MA"
				rows="3"
				value={text}
				onChange={(e) => X(e.target.value)}
				placeholder="帮我补中间这 3 秒，镜头翻过山脊，露出湖面…"
			/>
			<button
				type="button"
				className="main"
				disabled={!s.grant || !s.hasMA || !text.trim() || !!a.length || s.ma.busy}
				onClick={send}
			>
				发送给 MA
			</button>
		</>
	);
}
function appended(d, assets) {
	const media = [...d.media, ...assets];
	let mode = d.mode;
	if (mode === "text") mode = assets[0].kind === "image" && media.length === 1 ? "first" : "reference";
	if (mode === "gen") mode = media.length > 1 ? "fusion" : "retouch";
	return { media, mode };
}
function readMessage(e) {
	try {
		const r = typeof e.data === "string" ? JSON.parse(e.data) : e.data;
		return r?.source === "happywan-host" ? r : null;
	} catch {
		return null;
	}
}
function App() {
	const [s, S] = useState({ jobs: [], ma: { messages: [], approvals: [] } });
	const [tab, T] = useState("video"),
		[drafts, D] = useState({ image: newDraft("gen"), video: newDraft("text") });
	const [text, X] = useState(""),
		[vision, V] = useState(false),
		[source, A] = useState("video");
	const [modal, M] = useState(null),
		[batch, B] = useState(null),
		[err, E] = useState(""),
		[busy, L] = useState(""),
		[info, I] = useState("");
	const [redo, R] = useState({});
	const state = useRef({}),
		request = useRef(null),
		afterSend = useRef(0);
	const active = tab === "ma" ? source : tab;
	const d = drafts[active] || drafts.video;
	const update = (delta) => D((prev) => ({ ...prev, [active]: { ...prev[active], ...delta } }));
	const run = useCallback((op, data = {}, done, quiet = false) => {
		if (request.current) {
			if (!quiet) I("正在同步，请稍后重试。");
			return;
		}
		if (!window.uxpHost) {
			E("请在 Premiere Pro 中打开插件。");
			return;
		}
		if (!quiet) {
			E("");
			I("");
			L(statuses[op] || "正在处理");
		}
		const rid = id();
		const timeout = setTimeout(
			() => {
				if (request.current?.rid !== rid) return;
				request.current = null;
				L("");
				E("等待超时。请刷新核对状态，切勿重复提交。");
			},
			op === "state" ? 5000 : 240000,
		);
		request.current = { rid, done, timeout, quiet };
		window.uxpHost.postMessage(JSON.stringify({ source: "happywan-panel", epoch: state.current.epoch, rid, op, data }));
	}, []);
	const applySnapshot = useCallback((r) => {
		if (r.state) {
			if (state.current.epoch !== r.state.epoch) {
				B(null);
				M(null);
				R({});
				V(false);
				X("");
				T("video");
				D({ image: newDraft("gen"), video: newDraft("text") });
				I("");
				E("");
				A("video");
			}
			state.current = r.state;
			S(r.state);
		}
	}, []);
	const receive = useCallback(
		(e) => {
			const r = readMessage(e);
			if (!r) return;
			if (r.op === "wake") {
				run("state");
				return;
			}
			if (!r.op && r.rid !== request.current?.rid) return;
			const task = request.current;
			request.current = null;
			clearTimeout(task?.timeout);
			L("");
			applySnapshot(r);
			if (r.error) E(r.error);
			else task?.done?.(r.result);
			if (r.op === "reset") {
				E("");
				I(r.state.connected ? "连接配置已保存，可测试连接。" : "本机密钥已清除。");
			}
		},
		[run, applySnapshot],
	);
	useEffect(() => {
		window.addEventListener("message", receive);
		run("state");
		const timer = setInterval(() => {
			if (request.current) return;
			const x = state.current;
			if (!x.epoch) {
				run("state", {}, null, true);
				return;
			}
			if (x.connected && x.jobs.some((j) => ["queued", "running", "download"].includes(j.state)))
				run("refresh", {}, null, true);
			else run("state", {}, null, true);
		}, 6500);
		const chat = setInterval(() => {
			const x = state.current;
			if (x.grant && x.session && (x.ma?.busy || Date.now() < afterSend.current) && !x.ma.approvals.length)
				run("poll", {}, null, true);
		}, 2200);
		return () => {
			clearInterval(timer);
			clearInterval(chat);
			window.removeEventListener("message", receive);
		};
	}, [run, receive]);
	const choose = () => run("choose");
	function switchTab(t) {
		window.scrollTo(0, 0);
		E("");
		I("");
		if (t === "image" || t === "video") A(t);
		T(t);
	}
	function adopt(draft) {
		const key = tools[draft.mode] ? "image" : "video";
		D((prev) => ({ ...prev, [key]: { ...newDraft(draft.mode), ...draft } }));
		switchTab(key);
	}
	const mediaProps = {
		draft: d,
		update,
		run,
		ma: tab === "ma",
		pick: (method) =>
			run("pick", { method }, (assets) => {
				if (assets.length) update(appended(d, assets));
			}),
		take: (mode) =>
			run("take", { mode }, (r) => {
				if (mode !== "pair") {
					update(appended(d, r.assets));
					return;
				}
				update({
					media: r.assets,
					mode: active === "image" ? "fusion" : "pair",
					duration: Math.max(2, Math.min(45, Math.round(r.gap) || 3)),
				});
				I("已提取前镜尾帧和后镜首帧。间隔 " + r.gap + " 秒。");
			}),
	};
	const setup = () =>
		run("setup", {}, (p) =>
			M({
				title: "自动准备 MA",
				body:
					"在当前工作空间" +
					(p.env ? "复用" : "创建") +
					"运行环境，" +
					(p.agent ? "复用" : "创建") +
					"专用 Agent（" +
					p.model +
					"）。启用本地剪辑工具" +
					(p.server ? "和审批后执行的图片 MCP。" : "。图片暂经草稿面板提交。") +
					"账号按百炼实际用量计费。",
				confirmLabel: "确认准备",
				ok: () => run("provision", { token: p.token }, () => I("MA 已就绪。")),
			}),
		);
	const grant = () =>
		M({
			title: "允许 MA 读取这个工程？",
			body:
				"仅限 " +
				s.project +
				"。MA 可按需读取选区并将请求的序列帧发送至百炼分析，文件可能留存 30 天。面板中其他图片仅在勾选后发送。付费生成另行确认。",
			confirmLabel: "授权本工程",
			ok: () => run("grant", { allow: true }),
		});
	const send = () =>
		run("send", { text, vision, ids: d.media.map((a) => a.id) }, () => {
			X("");
			V(false);
			afterSend.current = Date.now() + 16000;
		});
	const a = s.ma.approvals;
	const decide = (allow) =>
		run("approve", { batch: a[0].batch_id, allow }, () => {
			afterSend.current = Date.now() + 16000;
		});
	const count = s.jobs.filter((j) => ["queued", "running", "download"].includes(j.state)).length;
	return (
		<main className="hw">
			<Header {...{ s, run, err, E, info, busy }} />
			<fieldset disabled={!!busy} className="stack">
				{batch ? (
					<Review
						batch={batch}
						back={() => {
							B(null);
							run("cancel");
						}}
						folder={s.folder}
						confirm={() => {
							const token = batch.token;
							R({ ...redo, [token]: () => adopt({ ...d, resolution: "1080P", count: 1 }) });
							B(null);
							T("jobs");
							run("confirm", { token });
						}}
					/>
				) : (
					<>
						<nav>
							{Object.entries(tabs).map(([k, v]) => (
								<button type="button" key={k} aria-pressed={tab === k} onClick={() => switchTab(k)}>
									{v}
									{k === "jobs" && count ? " · " + count : ""}
								</button>
							))}
						</nav>
						{!s.connected && (
							<div className="well stack">
								<b>连接你的百炼工作空间</b>
								<p>填写北京工作空间 Base URL 和 API Key。密钥只保存在本机。</p>
								<button type="button" className="strong" onClick={() => run("settings")}>
									配置连接
								</button>
							</div>
						)}
						{s.epoch && !s.ready && <p className="note">请打开并保存一个工程，面板会自动刷新。</p>}
						{s.connected && (
							<div className="line context">
								<button type="button" className="link" onClick={choose}>
									▤ {s.folder || "选择作品目录"}
								</button>
								<button type="button" className="link" onClick={() => run("test", {}, I)}>
									测试连接
								</button>
							</div>
						)}
						{(tab === "image" || tab === "video") && (
							<Editor
								draft={d}
								update={update}
								image={tab === "image"}
								mediaProps={mediaProps}
								review={() =>
									run("review", d, (result) => {
										window.scrollTo(0, 0);
										B(result);
									})
								}
							/>
						)}
						{tab === "jobs" && (
							<Jobs
								s={s}
								run={run}
								redo={redo}
								onReuse={(asset, mode) => {
									const old = drafts.video;
									const pair =
										old.media.length === 1 &&
										((mode === "first" && old.mode === "last") || (mode === "last" && old.mode === "first"));
									adopt({
										...old,
										mode: pair ? "pair" : mode,
										media: pair ? (mode === "first" ? [asset, ...old.media] : [...old.media, asset]) : [asset],
									});
								}}
							/>
						)}
						{tab === "ma" && (
							<Chat {...{ s, run, a, decide, setup, grant, mediaProps, adopt, vision, V, text, X, send }} />
						)}
					</>
				)}
			</fieldset>
			{modal && (
				<ConfirmDialog
					{...modal}
					danger={false}
					onCancel={() => M(null)}
					onConfirm={() => {
						M(null);
						modal.ok();
					}}
				/>
			)}
		</main>
	);
}
createRoot(document.getElementById("root")).render(<App />);
