import { Alert, App as AntdApp, Button, Input, Space, Tag } from "antd";
import type { TFunction } from "i18next";
import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { useAdminMutation } from "../../lib/admin/use-admin-mutation.ts";
import {
	adminApi,
	type ProviderSettingsTestResult,
	type ProviderSettingsUpdateInput,
	type ProviderSettingsView,
} from "../../lib/api.ts";

type ProbeTone = "gray" | "yellow" | "green" | "red";

const toneClass: Record<ProbeTone, string> = {
	gray: "bg-neutral-300",
	yellow: "bg-amber-400",
	green: "bg-green-500",
	red: "bg-red-500",
};

const toneKey: Record<ProbeTone, "providerUntested" | "providerTesting" | "providerConnected" | "providerFailed"> = {
	gray: "providerUntested",
	yellow: "providerTesting",
	green: "providerConnected",
	red: "providerFailed",
};

const sourceKey: Record<
	ProviderSettingsView["source"],
	"providerSourceOverride" | "providerSourceEnv" | "providerSourceNone"
> = {
	override: "providerSourceOverride",
	env: "providerSourceEnv",
	none: "providerSourceNone",
};

function probeTone(
	testing: boolean,
	result: ProviderSettingsTestResult | undefined,
	error: string | undefined,
): ProbeTone {
	if (testing) return "yellow";
	if (error || result?.ok === false) return "red";
	if (result?.ok) return "green";
	return "gray";
}

function errorMessage(err: unknown, fallback: string) {
	return err instanceof Error ? err.message : fallback;
}

function ProviderFields({
	baseUrl,
	workspaceId,
	apiKey,
	saved,
	disabled,
	onBaseUrl,
	onWorkspaceId,
	onApiKey,
	t,
}: {
	baseUrl: string;
	workspaceId: string;
	apiKey: string;
	saved: ProviderSettingsView;
	disabled: boolean;
	onBaseUrl: (value: string) => void;
	onWorkspaceId: (value: string) => void;
	onApiKey: (value: string) => void;
	t: TFunction<"branding">;
}) {
	const apiKeyPlaceholder = saved.hasApiKey
		? t("providerApiKeyConfiguredPlaceholder", { masked: saved.apiKeyMasked ?? "****" })
		: t("providerApiKeyPlaceholder");
	return (
		<div className="space-y-4">
			<div className="space-y-2">
				<label htmlFor="provider-base-url" className="text-sm font-medium">
					{t("providerBaseUrl")}
				</label>
				<Input
					id="provider-base-url"
					aria-label={t("providerBaseUrl")}
					value={baseUrl}
					placeholder={t("providerBaseUrlPlaceholder")}
					maxLength={2048}
					allowClear
					disabled={disabled}
					onChange={(event) => onBaseUrl(event.target.value)}
				/>
			</div>
			<div className="space-y-2">
				<label htmlFor="provider-workspace-id" className="text-sm font-medium">
					{t("providerWorkspaceId")}
				</label>
				<Input
					id="provider-workspace-id"
					aria-label={t("providerWorkspaceId")}
					value={workspaceId}
					placeholder={t("providerWorkspaceIdPlaceholder")}
					maxLength={128}
					allowClear
					disabled={disabled}
					onChange={(event) => onWorkspaceId(event.target.value)}
				/>
			</div>
			<div className="space-y-2">
				<label htmlFor="provider-api-key" className="text-sm font-medium">
					{t("providerApiKey")}
				</label>
				<Input.Password
					id="provider-api-key"
					aria-label={t("providerApiKey")}
					value={apiKey}
					autoComplete="off"
					placeholder={apiKeyPlaceholder}
					maxLength={512}
					disabled={disabled}
					onChange={(event) => onApiKey(event.target.value)}
				/>
				<span className="block text-xs leading-5 text-neutral-500">{t("providerApiKeyHint")}</span>
			</div>
		</div>
	);
}

function ProviderActions({
	dirty,
	disabled,
	canReset,
	saving,
	testing,
	resetting,
	tone,
	probe,
	error,
	notice,
	onSave,
	onTest,
	onReset,
	t,
}: {
	dirty: boolean;
	disabled: boolean;
	canReset: boolean;
	saving: boolean;
	testing: boolean;
	resetting: boolean;
	tone: ProbeTone;
	probe?: ProviderSettingsTestResult;
	error?: { title: string; detail: string };
	notice?: string;
	onSave: () => void;
	onTest: () => void;
	onReset: () => void;
	t: TFunction<"branding">;
}) {
	return (
		<>
			<div className="flex flex-wrap items-center gap-3">
				<Button type="primary" loading={saving} disabled={disabled || !dirty} onClick={onSave}>
					{t("providerSave")}
				</Button>
				<Button loading={testing} disabled={disabled} onClick={onTest}>
					{t("providerTest")}
				</Button>
				{canReset ? (
					<Button danger loading={resetting} disabled={disabled} onClick={onReset}>
						{t("providerReset")}
					</Button>
				) : null}
				<span className="inline-flex h-8 items-center gap-2 text-sm text-neutral-600">
					<span aria-hidden="true" className={`inline-block size-2.5 rounded-full ${toneClass[tone]}`} />
					<span>{t(toneKey[tone])}</span>
				</span>
			</div>
			{probe ? <Alert type={probe.ok ? "success" : "error"} showIcon title={probe.message} /> : null}
			{error ? <Alert type="error" showIcon title={error.title} description={error.detail} /> : null}
			{notice ? <Alert type="success" showIcon title={notice} /> : null}
		</>
	);
}

/** 管理端百炼接入配置：支持修改 Base URL、Workspace ID、API Key 并热切换服务端网关。 */
export function ProviderSettingsSection({
	initial,
	canWrite,
	onSaved,
}: {
	initial: ProviderSettingsView;
	canWrite: boolean;
	onSaved: () => void;
}) {
	const { t } = useTranslation("branding");
	const { modal } = AntdApp.useApp();
	const [saved, setSaved] = useState(initial);
	const [baseUrl, setBaseUrl] = useState(initial.baseUrl ?? "");
	const [workspaceId, setWorkspaceId] = useState(initial.workspaceId ?? "");
	const [apiKey, setApiKey] = useState("");
	const [notice, setNotice] = useState<string>();
	const [error, setError] = useState<{ kind: "save" | "test"; title: string; detail: string }>();
	const [probe, setProbe] = useState<ProviderSettingsTestResult>();

	useEffect(() => {
		setSaved(initial);
	}, [initial]);

	const saveMutation = useAdminMutation((input: ProviderSettingsUpdateInput) =>
		adminApi.providerSettings.update(input),
	);
	const testMutation = useAdminMutation((input: ProviderSettingsUpdateInput) => adminApi.providerSettings.test(input));
	const resetMutation = useAdminMutation(() => adminApi.providerSettings.reset());

	const disabled = !canWrite || saveMutation.pending || testMutation.pending || resetMutation.pending;
	const dirty =
		baseUrl.trim() !== (saved.baseUrl ?? "") ||
		workspaceId.trim() !== (saved.workspaceId ?? "") ||
		apiKey.trim().length > 0;

	const payload = (): ProviderSettingsUpdateInput => ({
		baseUrl: baseUrl.trim() || null,
		workspaceId: workspaceId.trim() || null,
		...(apiKey.trim() ? { apiKey: apiKey.trim() } : {}),
	});

	const applySaved = (next: ProviderSettingsView, message: string) => {
		setSaved(next);
		setBaseUrl(next.baseUrl ?? "");
		setWorkspaceId(next.workspaceId ?? "");
		setApiKey("");
		setProbe(undefined);
		setNotice(message);
		onSaved();
	};

	const clearFeedback = () => {
		setNotice(undefined);
		setError(undefined);
	};

	const handleSave = async () => {
		if (disabled) return;
		clearFeedback();
		try {
			applySaved(await saveMutation.run(payload()), t("providerSaved"));
		} catch (err) {
			setError({ kind: "save", title: t("providerSaveFailed"), detail: errorMessage(err, t("providerSaveFailed")) });
		}
	};

	const handleTest = async () => {
		if (disabled) return;
		clearFeedback();
		try {
			setProbe(await testMutation.run(payload()));
		} catch (err) {
			setProbe(undefined);
			setError({ kind: "test", title: t("providerTestFailed"), detail: errorMessage(err, t("providerTestFailed")) });
		}
	};

	const handleReset = () => {
		if (disabled || saved.source !== "override") return;
		modal.confirm({
			title: t("providerResetConfirmTitle"),
			content: t("providerResetConfirmBody"),
			okText: t("providerResetConfirmOk"),
			cancelText: t("providerResetConfirmCancel"),
			okButtonProps: { danger: true },
			onOk: async () => {
				clearFeedback();
				try {
					applySaved(await resetMutation.run(), t("providerResetDone"));
				} catch (err) {
					setError({
						kind: "save",
						title: t("providerSaveFailed"),
						detail: errorMessage(err, t("providerSaveFailed")),
					});
				}
			},
		});
	};

	const tone = probeTone(testMutation.pending, probe, error?.kind === "test" ? error.detail : undefined);

	return (
		<div className="max-w-2xl space-y-5 rounded-lg border border-neutral-200 p-5">
			<div className="flex flex-wrap items-center justify-between gap-2">
				<h2 className="text-base font-semibold">{t("providerHeading")}</h2>
				<Space size={6}>
					<Tag color={saved.gateway === "sdk" ? "green" : "default"}>
						{saved.gateway === "sdk" ? t("providerModeSdk") : t("providerModeMock")}
					</Tag>
					<Tag color={saved.source === "override" ? "blue" : "default"}>{t(sourceKey[saved.source])}</Tag>
				</Space>
			</div>
			<p className="text-xs leading-5 text-neutral-500">{t("providerDescription")}</p>
			<ProviderFields
				baseUrl={baseUrl}
				workspaceId={workspaceId}
				apiKey={apiKey}
				saved={saved}
				disabled={disabled}
				onBaseUrl={(v) => {
					setBaseUrl(v);
					clearFeedback();
				}}
				onWorkspaceId={(v) => {
					setWorkspaceId(v);
					clearFeedback();
				}}
				onApiKey={(v) => {
					setApiKey(v);
					clearFeedback();
				}}
				t={t}
			/>
			<ProviderActions
				dirty={dirty}
				disabled={disabled}
				canReset={saved.source === "override"}
				saving={saveMutation.pending}
				testing={testMutation.pending}
				resetting={resetMutation.pending}
				tone={tone}
				probe={probe}
				error={error}
				notice={notice}
				onSave={() => void handleSave()}
				onTest={() => void handleTest()}
				onReset={handleReset}
				t={t}
			/>
		</div>
	);
}
