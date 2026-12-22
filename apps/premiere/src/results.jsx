import { useState } from "react";
import { modes } from "./domain.js";

const names = {
	queued: "排队中",
	running: "生成中",
	ready: "已保存",
	unknown: "受理未知",
	failed: "失败",
	queryError: "查询失败",
	downloadError: "下载失败",
	download: "待下载",
};

function Actions({ j, run, onReuse, redo, previews, set }) {
	return (
		<div className="row">
			<button
				type="button"
				onClick={() =>
					previews[j.id]
						? set({ ...previews, [j.id]: null })
						: run("preview", { id: j.id }, (url) => set({ ...previews, [j.id]: url }))
				}
			>
				{previews[j.id] ? "收起" : "预览"}
			</button>
			<button type="button" disabled={j.imported} className="strong" onClick={() => run("import", { id: j.id })}>
				{j.imported ? "已导入" : "导入素材箱"}
			</button>
			{j.resolution ? (
				<button type="button" onClick={() => run("reuse", { id: j.id }, (a) => onReuse(a[0], "reference"))}>
					参考视频
				</button>
			) : (
				["first", "last", "reference"].map((k) => (
					<button type="button" key={k} onClick={() => run("reuse", { id: j.id }, (a) => onReuse(a[0], k))}>
						{k === "first" ? "作首帧" : k === "last" ? "作尾帧" : "作参考"}
					</button>
				))
			)}
			{j.resolution === "480P" && redo[j.group] && (
				<button type="button" onClick={() => redo[j.group]()}>
					重生高清
				</button>
			)}
		</div>
	);
}
function Result({ j, run, onReuse, redo, previews, set }) {
	return (
		<section key={j.id} className="well stack">
			<div className="line">
				<b>
					{modes[j.mode]} · {j.resolution || "图片"}　#{j.number}
				</b>
				<small>{j.imported ? "已导入" : names[j.state]}</small>
			</div>
			<small>
				{new Date(j.created).toLocaleString()} {j.task ? " · " + j.task : ""}
			</small>
			{j.error && <p className="alert">{j.error}</p>}
			{j.state === "unknown" && <small>请先在百炼核对受理状态，避免重复计费。</small>}
			{["queryError", "downloadError"].includes(j.state) && (
				<button type="button" onClick={() => run("refresh", { id: j.id })}>
					{j.state === "queryError" ? "只重查状态" : "只重试下载"}
				</button>
			)}
			{previews[j.id] &&
				(j.resolution ? (
					<video controls src={previews[j.id]}>
						<track kind="captions" />
					</video>
				) : (
					<img className="preview" src={previews[j.id]} alt="生成结果" />
				))}
			{j.state === "ready" && <Actions {...{ j, run, onReuse, redo, previews, set }} />}
		</section>
	);
}
export function Jobs({ s, run, onReuse, redo }) {
	const [previews, set] = useState({});
	return (
		<>
			<div className="line">
				<b>当前工程 · {s.jobs.length} 项</b>
				<button type="button" onClick={() => run("refresh")}>
					刷新进度
				</button>
			</div>
			{!s.jobs.length && (
				<div className="well stack">
					<h2>作品会保存在这里</h2>
					<p>先生成 480P 样片，预览满意后可以另行生成高清版本。</p>
				</div>
			)}
			{s.jobs.map((j) => (
				<Result key={j.id} {...{ j, run, onReuse, redo, previews, set }} />
			))}
		</>
	);
}
