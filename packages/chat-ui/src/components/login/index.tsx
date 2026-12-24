import { type ReactNode, useEffect, useState } from "react";
import { PreviewIcon } from "../icons/index.tsx";

const fieldClass =
	"block min-h-11 w-full min-w-0 rounded-[var(--kit-radius-sm)] border border-[var(--kit-border)] bg-[var(--kit-bg-subtle)] px-3 py-2.5 text-[length:var(--kit-text-heading)] transition-colors placeholder:text-[length:var(--kit-text-base)] placeholder:text-[var(--kit-fg-muted)] focus-visible:border-[var(--kit-focus)] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--kit-focus)] disabled:opacity-50";
export const loginButtonClass =
	"flex min-h-11 w-full items-center justify-center gap-2 rounded-[var(--kit-radius-sm)] px-4 py-2.5 text-[length:var(--kit-text-base)] font-medium transition-opacity enabled:hover:opacity-90 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--kit-focus)] disabled:cursor-not-allowed disabled:opacity-50";
export const loginPrimaryButtonClass = `${loginButtonClass} bg-[var(--kit-accent)] text-[var(--kit-accent-fg)]`;

const CARD_LAYOUT = [
	{
		titleKey: "hero.protocol.title",
		descriptionKey: "hero.protocol.description",
		icon: "⚡️",
		placement: "self-end -rotate-5",
	},
	{
		titleKey: "hero.approval.title",
		descriptionKey: "hero.approval.description",
		icon: "🛡️",
		placement: "self-start rotate-4",
	},
	{
		titleKey: "hero.layers.title",
		descriptionKey: "hero.layers.description",
		icon: "🧩",
		placement: "self-center -rotate-3",
	},
] as const;

/**
 * 登录页左栏视觉区：极光渐变底（.kit-login-hero::before）+ 产品名气泡 + 三张悬浮特性卡 + 底部署名。
 * 流式排列并横向错位，卡片加宽容纳英文文案；纯装饰（aria-hidden），lg 以下隐藏。
 */
function LoginHero({ t }: { t: HeroText }) {
	return (
		/* 构图收在居中限宽容器里；内容全部走流式布局，矮窗口下也不会叠压，
		 * 大屏时内容群不随栏宽被百分比拉开而显稀疏，两侧只留渐变底。
		 * 纵向留白与卡片间距随视口高（dvh）收放：栏宽拉宽、语言切换都不把内容顶出一屏。 */
		<div aria-hidden="true" className="kit-login-hero relative hidden min-w-0 overflow-hidden lg:row-span-2 lg:block">
			<div className="mx-auto flex h-full w-full max-w-md flex-col pb-[min(7%,6dvh)] pt-[min(11%,9dvh)] xl:max-w-2xl">
				<span className="mx-auto w-fit rounded-full bg-[var(--kit-surface)]/85 px-8 py-4 text-[length:var(--kit-text-display)] font-bold text-[var(--kit-fg)] shadow-[var(--kit-shadow)] backdrop-blur-md xl:px-10 xl:py-5">
					{t("hero.brand")}
				</span>
				<div className="my-auto flex w-full flex-col gap-[clamp(1rem,4dvh,2rem)] py-6">
					{CARD_LAYOUT.map(({ titleKey, descriptionKey, icon, placement }) => (
						<div
							key={titleKey}
							className={`w-[90%] max-w-100 xl:w-[70%] rounded-[var(--kit-radius)] border border-[var(--kit-border-subtle)] bg-[var(--kit-surface)]/90 p-5 shadow-[var(--kit-shadow)] backdrop-blur-md transition-transform duration-[var(--kit-duration-fast)] ease-[var(--kit-ease-out)] hover:-translate-y-1 hover:scale-[1.02] motion-reduce:transition-none xl:p-6 ${placement}`}
						>
							<span aria-hidden="true" className="mb-2.5 block text-2xl leading-none">
								{icon}
							</span>
							<p className="mb-1.5 text-[length:var(--kit-text-base)] font-semibold text-[var(--kit-fg)] xl:text-[length:var(--kit-text-heading)]">
								{t(titleKey)}
							</p>
							<p className="text-[length:var(--kit-text-caption)] leading-relaxed text-[var(--kit-fg-muted)] xl:text-[length:var(--kit-text-label)]">
								{t(descriptionKey)}
							</p>
						</div>
					))}
				</div>
				<p className="self-center font-[PingFang_SC,sans-serif] text-[length:var(--kit-text-title)] font-bold tracking-[2px] text-[var(--kit-accent)]">
					{t("hero.poweredBy")}
				</p>
			</div>
		</div>
	);
}

type Card = (typeof CARD_LAYOUT)[number];
type HeroText = (key: Card["titleKey"] | Card["descriptionKey"] | "hero.brand" | "hero.poweredBy") => string;
export function LoginLayout({
	locked,
	language,
	children,
	t,
}: {
	locked?: boolean;
	language: { label: string; ariaLabel: string; onClick: () => void } | null;
	children: ReactNode;
	t: HeroText;
}) {
	return (
		<main
			data-kit-appearance="bailian"
			className={
				locked
					? "grid h-full min-w-0 grid-rows-[auto_minmax(0,1fr)]"
					: "kit-login-surface bg-[var(--kit-bg)] text-[var(--kit-fg)] grid h-dvh min-w-0 grid-rows-[auto_minmax(0,1fr)] lg:grid-cols-[minmax(0,3fr)_minmax(0,2fr)]"
			}
		>
			{!locked && <LoginHero t={t} />}
			<header className="flex min-h-16 items-start justify-end px-4 pt-4 sm:px-6 sm:pt-6">
				{language && (
					<button
						type="button"
						aria-label={language.ariaLabel}
						onClick={language.onClick}
						className="inline-flex cursor-pointer items-center gap-1.5 rounded-full px-2.5 py-1.5 text-[length:var(--kit-text-label)] text-[var(--kit-fg-muted)] transition-colors duration-[var(--kit-duration-fast)] ease-[var(--kit-ease-out)] hover:bg-[var(--kit-bg-subtle)] hover:text-[var(--kit-fg)] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--kit-focus)] motion-reduce:transition-none"
					>
						<svg
							aria-hidden="true"
							viewBox="0 0 24 24"
							fill="none"
							stroke="currentColor"
							strokeWidth="1.5"
							className="size-3.5"
						>
							<circle cx="12" cy="12" r="9" />
							<path d="M3 12h18M12 3a14 14 0 0 1 0 18M12 3a14 14 0 0 0 0 18" />
						</svg>
						<span>{language.label}</span>
					</button>
				)}
			</header>
			<div className="flex min-h-0 min-w-0 flex-col overflow-y-auto px-4 after:h-16 sm:px-6">{children}</div>
		</main>
	);
}

export const loginCardClass =
	"m-auto w-full min-w-0 max-w-md shrink-0 space-y-6 rounded-[var(--kit-radius)] bg-[var(--kit-surface)] py-6 sm:py-8 [&>[role=alert]]:mx-auto [&>[role=alert]]:max-w-sm [&>[role=alert]]:rounded-[var(--kit-radius-sm)] [&>[role=alert]]:px-3 [&>[role=alert]]:py-2.5";
type Labels = (
	key:
		| "username"
		| "usernamePlaceholder"
		| "submit"
		| "processing"
		| "passwordSubmit"
		| "password"
		| "hidePassword"
		| "showPassword"
		| "passwordPlaceholder",
) => string;
type Credentials = {
	registrationText?: (
		key: "registration.usernameHint" | "registration.passwordHint" | "registration.submit" | "onboarding.confirm",
	) => string;
	username: string;
	password: string;
	confirmation?: string;
	setUsername: (v: string) => void;
	setPassword: (v: string) => void;
	setConfirmation?: (v: string) => void;
	registering?: boolean;
	busy: boolean;
};
export function LoginFields({ state, dual, t }: { t: Labels; state: Credentials; dual: boolean }) {
	const {
		registrationText,
		username,
		password,
		confirmation,
		setUsername,
		setPassword,
		setConfirmation,
		registering = false,
		busy,
	} = state;
	return (
		<>
			<div>
				<label
					htmlFor="login-username"
					className={registering ? "text-[length:var(--kit-text-label)] font-medium" : "sr-only"}
				>
					{t("username")}
				</label>
				<input
					id="login-username"
					name="username"
					placeholder={t("usernamePlaceholder")}
					autoComplete="username"
					required
					maxLength={32}
					value={username}
					onChange={(event) => setUsername(event.target.value)}
					className={fieldClass}
					aria-describedby={registering ? "username-hint" : undefined}
				/>
				{registering && (
					<p className={hintClass} id="username-hint">
						{registrationText?.("registration.usernameHint")}
					</p>
				)}
			</div>
			<Secret
				registrationText={registrationText}
				t={t}
				value={password}
				update={setPassword}
				registering={registering}
			/>
			{registering && setConfirmation && (
				<Secret
					registrationText={registrationText}
					t={t}
					value={confirmation ?? ""}
					update={setConfirmation}
					registering
					confirm
				/>
			)}
			<button type="submit" aria-busy={busy} className={loginPrimaryButtonClass}>
				{registering && !busy
					? registrationText?.("registration.submit")
					: t(busy ? "processing" : dual ? "passwordSubmit" : "submit")}
			</button>
		</>
	);
}

const hintClass = "mt-1.5 text-[length:var(--kit-text-caption)] leading-relaxed text-[var(--kit-fg-muted)]";
function Secret({
	registrationText,
	t,
	value,
	update,
	registering,
	confirm = false,
}: {
	registrationText?: Credentials["registrationText"];
	t: Labels;
	value: string;
	update: (value: string) => void;
	registering: boolean;
	confirm?: boolean;
}) {
	const [visible, setVisible] = useState(false);
	useEffect(() => {
		if (!value) setVisible(false);
	}, [value]);
	const id = confirm ? "register-confirm" : "login-password";
	const label = confirm ? registrationText?.("onboarding.confirm") : t("password");
	const toggle = t(visible ? "hidePassword" : "showPassword");
	return (
		<div>
			<label htmlFor={id} className={registering ? "text-[length:var(--kit-text-label)] font-medium" : "sr-only"}>
				{label}
			</label>
			<div className="relative">
				<input
					id={id}
					name={confirm ? "confirm_password" : "password"}
					type={visible ? "text" : "password"}
					autoComplete={registering ? "new-password" : "current-password"}
					required
					maxLength={registering ? 32 : 128}
					placeholder={confirm ? label : t("passwordPlaceholder")}
					value={value}
					onChange={(event) => update(event.target.value)}
					className={`${fieldClass} pr-12`}
					aria-describedby={registering && !confirm ? "password-hint" : undefined}
				/>
				<button
					type="button"
					aria-label={confirm ? `${toggle} · ${label}` : toggle}
					aria-pressed={visible}
					onClick={() => setVisible(!visible)}
					className="absolute inset-y-0 right-0 grid w-11 cursor-pointer place-items-center rounded-[var(--kit-radius-sm)] text-[var(--kit-fg-muted)] hover:text-[var(--kit-fg)] focus-visible:outline-2 focus-visible:outline-[var(--kit-focus)] disabled:cursor-not-allowed"
				>
					<span className="relative">
						<PreviewIcon size={20} />
						{visible && <span aria-hidden="true" className="absolute inset-x-0 top-1/2 h-px rotate-45 bg-current" />}
					</span>
				</button>
			</div>
			{registering && !confirm && (
				<p id="password-hint" className={hintClass}>
					{registrationText?.("registration.passwordHint")}
				</p>
			)}
		</div>
	);
}
