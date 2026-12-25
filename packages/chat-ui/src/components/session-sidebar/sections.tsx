import { type ReactNode, useEffect, useMemo, useRef, useState } from "react";

interface DirectoryGroup {
	id: string;
	sessions: { session_id: string }[];
}

/** 折叠时立即移出键盘导航，等待栅格过渡结束后释放行和菜单。无动画时直接卸载。 */
export function CollapsibleRows({ open, children }: { open: boolean; children: ReactNode }) {
	const box = useRef<HTMLDivElement>(null);
	const [mounted, setMounted] = useState(open);
	useEffect(() => {
		if (open) {
			setMounted(true);
			return;
		}
		if (!mounted) return;
		const animations = box.current?.getAnimations?.() ?? [];
		if (!animations.length) {
			setMounted(false);
			return;
		}
		let cancelled = false;
		void Promise.allSettled(animations.map((animation) => animation.finished)).then(() => {
			if (!cancelled) setMounted(false);
		});
		return () => {
			cancelled = true;
		};
	}, [open, mounted]);
	return (
		<div
			ref={box}
			className={`mt-0.5 grid transition-[grid-template-rows] duration-[var(--kit-duration-base)] ease-[var(--kit-ease-out)] motion-reduce:transition-none ${open ? "grid-rows-[1fr]" : "grid-rows-[0fr]"}`}
		>
			<div inert={!open || undefined} className="min-h-0 overflow-hidden">
				{open || mounted ? children : null}
			</div>
		</div>
	);
}

export function DisclosureIcon({ open }: { open: boolean }) {
	return (
		<svg
			aria-hidden="true"
			viewBox="0 0 24 24"
			fill="none"
			stroke="currentColor"
			strokeWidth="2"
			strokeLinecap="round"
			strokeLinejoin="round"
			className={`size-3.5 shrink-0 text-[var(--kit-fg-muted)] transition-transform duration-[var(--kit-duration-fast)] ease-[var(--kit-ease-out)] motion-reduce:transition-none ${open ? "rotate-90" : ""}`}
		>
			<path d="m9 18 6-6-6-6" />
		</svg>
	);
}

/** 展开状态只跟随新的导航目标。轮询刷新同一行时，不重开用户手动折叠的分组。 */
export function useDirectoryGroups(groups: DirectoryGroup[], groupId: string | null, sessionId: string | null) {
	const [expanded, setExpanded] = useState(true);
	const [opened, setOpened] = useState(() => new Set(groupId ? [groupId] : []));
	const [previous, setPrevious] = useState({ groupId, sessionId });
	if (previous.groupId !== groupId || previous.sessionId !== sessionId) {
		setPrevious({ groupId, sessionId });
		if (groupId) {
			setExpanded(true);
			if (!opened.has(groupId)) setOpened(new Set(opened).add(groupId));
		}
	}
	const toggle = (id: string) =>
		setOpened((current) => {
			const next = new Set(current);
			if (!next.delete(id)) next.add(id);
			return next;
		});
	const shown = useMemo(() => {
		const ids = new Set<string>();
		if (!expanded || !opened.size) return ids;
		for (const group of groups) {
			if (opened.has(group.id)) for (const session of group.sessions) ids.add(session.session_id);
		}
		return ids;
	}, [expanded, opened, groups]);
	return { expanded, toggleSection: () => setExpanded((value) => !value), opened, toggle, shown };
}
