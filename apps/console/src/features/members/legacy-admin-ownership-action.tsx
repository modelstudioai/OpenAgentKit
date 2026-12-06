import { KitError, type LegacyAdminOwnershipPlan } from "@openagentkit/sdk/protocol";
import { Alert, App, Button, Descriptions, Form, Input, Modal } from "antd";
import { useEffect, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { resolveServerErrorMessage } from "../../i18n/server-error.ts";
import { useAdminMutation } from "../../lib/admin/use-admin-mutation.ts";
import { getAdminClient } from "../../lib/api.ts";
import { getAdminSession } from "../../lib/kit.ts";

interface MigrationFields {
	legacyToken: string;
}

function migrationError(error: unknown, fallback: string) {
	return error instanceof KitError && error.status < 500
		? (resolveServerErrorMessage(error) ?? error.message)
		: fallback;
}

function MigrationIds({ ids }: { ids: string[] }) {
	const { t } = useTranslation("members");
	if (!ids.length) return t("migration.none");
	return (
		<ul className="max-h-28 space-y-1 overflow-y-auto">
			{ids.map((id) => (
				<li key={id}>
					<code className="break-all">{id}</code>
				</li>
			))}
		</ul>
	);
}

function LegacyAdminOwnershipDialog({
	open,
	onClose,
	onClosed,
	onApplied,
	onPendingChange,
}: {
	open: boolean;
	onClose: () => void;
	onClosed: () => void;
	onApplied: () => void;
	onPendingChange: (pending: boolean) => void;
}) {
	const { t } = useTranslation("members");
	const { legacyOwnership } = useMemo(getAdminClient, []);
	const [form] = Form.useForm<MigrationFields>();
	const [review, setReview] = useState<LegacyAdminOwnershipPlan | null>(null);
	const [error, setError] = useState<string | null>(null);
	const reviewRegion = useRef<HTMLElement>(null);
	const mounted = useRef(false);
	const prepare = useAdminMutation(async (legacyToken: string) => {
		// 与服务端旧管理员主体使用相同的 SHA-256 指纹格式。
		const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(legacyToken.trim()));
		const fingerprint = Array.from(new Uint8Array(digest, 0, 4), (byte) => byte.toString(16).padStart(2, "0")).join("");
		const input = { legacy_subject: `admin:admin:${fingerprint}` };
		const plan = await legacyOwnership.plan(input);
		if (plan.legacy_subject !== input.legacy_subject || plan.admin_subject !== getAdminSession()?.subject)
			throw new Error("迁移计划中的主体与当前请求不一致");
		return plan;
	});
	const apply = useAdminMutation(legacyOwnership.apply);
	const busy = prepare.pending || apply.pending;
	const actionLabel = t(review ? "migration.confirm" : "migration.preview");

	useEffect(() => {
		mounted.current = true;
		return () => {
			mounted.current = false;
		};
	}, []);
	useEffect(() => {
		if (review) reviewRegion.current?.focus();
	}, [review]);
	useEffect(() => {
		if (!apply.pending) return;
		onPendingChange(true);
		const beforeUnload = (event: BeforeUnloadEvent) => event.preventDefault();
		window.addEventListener("beforeunload", beforeUnload);
		return () => {
			window.removeEventListener("beforeunload", beforeUnload);
			onPendingChange(false);
		};
	}, [apply.pending, onPendingChange]);

	async function prepareMigration({ legacyToken }: MigrationFields) {
		if (!globalThis.crypto?.subtle) {
			setError(t("migration.secureContext"));
			return;
		}
		setError(null);
		try {
			const result = await prepare.run(legacyToken);
			if (mounted.current) setReview(result);
		} catch (cause) {
			if (mounted.current) setError(migrationError(cause, t("migration.previewFailed")));
		}
	}

	async function confirmMigration(plan: LegacyAdminOwnershipPlan) {
		if (Date.now() >= plan.expires_at) {
			setError(t("migration.expired"));
			setReview(null);
			return;
		}
		setError(null);
		try {
			await apply.run({
				legacy_subject: plan.legacy_subject,
				plan_id: plan.plan_id,
				confirm_token: plan.confirm_token,
			});
			if (mounted.current) onApplied();
		} catch (cause) {
			setError(migrationError(cause, t("migration.resultUnknown")));
			// 令牌可能已消费。重新预览后，由管理员再确认一份新的计划。
			setReview(null);
		}
	}

	return (
		<Modal
			open={open}
			title={t("migration.open")}
			onCancel={busy ? undefined : onClose}
			afterClose={onClosed}
			closable={!busy}
			keyboard={!busy}
			mask={{ closable: !busy }}
			footer={
				<>
					{review ? (
						<Button disabled={busy} onClick={() => setReview(null)}>
							{t("migration.back")}
						</Button>
					) : null}
					<Button disabled={busy} onClick={onClose}>
						{t("migration.cancel")}
					</Button>
					<Button
						key={review ? "confirm" : "preview"}
						type="primary"
						danger={Boolean(review)}
						loading={busy}
						disabled={busy}
						aria-label={actionLabel}
						onClick={() => {
							if (review) void confirmMigration(review);
							else form.submit();
						}}
					>
						{actionLabel}
					</Button>
				</>
			}
		>
			{!review ? (
				<Form<MigrationFields>
					form={form}
					layout="vertical"
					disabled={busy}
					autoComplete="off"
					onValuesChange={() => setError(null)}
					onFinish={(values) => {
						if (!busy) void prepareMigration(values);
					}}
				>
					<Form.Item
						name="legacyToken"
						label={t("migration.legacyToken")}
						extra={t("migration.legacyHint")}
						rules={[{ required: true, whitespace: true, message: t("migration.legacyInvalid") }]}
					>
						<Input.Password autoComplete="new-password" spellCheck={false} visibilityToggle={false} />
					</Form.Item>
				</Form>
			) : (
				<section ref={reviewRegion} tabIndex={-1} aria-label={t("migration.scope")}>
					<Descriptions column={1} size="small" colon={false}>
						<Descriptions.Item label={t("migration.legacySubject")}>
							<code className="break-all">{review.legacy_subject}</code>
						</Descriptions.Item>
						<Descriptions.Item label={t("migration.recipient")}>{t("migration.currentAccount")}</Descriptions.Item>
						<Descriptions.Item label={t("migration.drafts", { count: review.draft_ids.length })}>
							<MigrationIds ids={review.draft_ids} />
						</Descriptions.Item>
						<Descriptions.Item label={t("migration.operations", { count: review.operation_ids.length })}>
							<MigrationIds ids={review.operation_ids} />
						</Descriptions.Item>
						<Descriptions.Item label={t("migration.audit")}>{review.audit_count}</Descriptions.Item>
					</Descriptions>
				</section>
			)}
			{error ? <Alert className="mt-3" type="error" showIcon title={error} /> : null}
		</Modal>
	);
}

export function LegacyAdminOwnershipAction({ onPendingChange }: { onPendingChange: (pending: boolean) => void }) {
	const { t } = useTranslation("members");
	const { message } = App.useApp();
	const [visibility, setVisibility] = useState<"closed" | "open" | "closing">("closed");
	const trigger = useRef<HTMLButtonElement>(null);
	const close = () => setVisibility("closing");
	return (
		<>
			<Button ref={trigger} onClick={() => setVisibility("open")}>
				{t("migration.open")}
			</Button>
			{visibility !== "closed" && (
				<LegacyAdminOwnershipDialog
					open={visibility === "open"}
					onClose={close}
					onClosed={() => {
						setVisibility("closed");
						trigger.current?.focus({ preventScroll: true });
					}}
					onPendingChange={onPendingChange}
					onApplied={() => {
						close();
						void message.success(t("migration.success"));
					}}
				/>
			)}
		</>
	);
}
