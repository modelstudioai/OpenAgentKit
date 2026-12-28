#!/usr/bin/env node
/**
 * 通过 aliyun CLI 与阿里云计算巢（Compute Nest）私有化部署 OpenAgentKit 完整套件。
 * 凭据仅从环境变量读取，不写入仓库、ROS 模板默认值或日志。
 */
import { execFileSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { chmodSync, cpSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const scriptDir = dirname(fileURLToPath(import.meta.url));
const defaultTemplatePath = join(scriptDir, "ros-template.yaml");
const envMap = process.env;

function log(message) {
	process.stdout.write(`${message}\n`);
}

function warn(message) {
	process.stderr.write(`${message}\n`);
}

function readEnv(key) {
	return envMap[key]?.trim() || "";
}

function printHelp() {
	log(`用法：node deploy.mjs [选项]

选项：
  --step <all|package|artifact|service|deploy|delete>  执行阶段（默认 all）
  --profile <name>              aliyun CLI profile（默认 default）
  --control-region <region>     计算巢控制面地域（默认 cn-hangzhou）
  --region <region>             目标 ECS 部署地域（默认 cn-beijing）
  --zone <zoneId>               目标可用区（留空时自动查询目标地域有库存可用区）
  --instance-type <type>        ECS 规格（默认 ecs.u1-c1m2.large）
  --image-id <id>               Ubuntu 24.04 镜像 ID（留空时自动查询目标地域最新官方镜像）
  --gateway <auto|sdk|mock>     后端网关模式（默认 auto）
  --admin-username <name>       初始管理员用户名（默认 admin）
  --service-id <id>             复用已有计算巢服务 ID 并新建 draft 版本
  --artifact-id <id>            复用已有计算巢部署物 ID
  --artifact-version <v>        复用已有部署物版本号
  --service-instance-id <id>    配合 --step delete 删除指定服务实例
  --template <path>             自定义 ROS 模板路径（默认同目录 ros-template.yaml）
  --dry-run                     仅运行 CreateServiceInstance DryRun 预检

环境变量（仅 sdk/auto 接入真实百炼时设置，绝不落盘）：
  DEPLOY_BAILIAN_API_KEY        百炼 API Key
  DEPLOY_BAILIAN_WORKSPACE_ID   百炼 Workspace ID（推荐，如 ws-xxxxxxxx）
  DEPLOY_BAILIAN_BASE_URL       百炼 Base URL（与 Workspace ID 二选一）`);
}

function parseArgs(argv) {
	const opts = {
		step: "all",
		profile: "default",
		controlRegion: "cn-hangzhou",
		region: "cn-beijing",
		zone: "",
		instanceType: "ecs.u1-c1m2.large",
		imageId: "",
		gateway: "auto",
		adminUsername: "admin",
		serviceName: "",
		serviceId: "",
		artifactId: "",
		artifactVersion: "",
		serviceInstanceId: "",
		templatePath: defaultTemplatePath,
		dryRun: false,
	};
	const valueFlags = new Map([
		["--step", "step"],
		["--profile", "profile"],
		["--control-region", "controlRegion"],
		["--region", "region"],
		["--zone", "zone"],
		["--instance-type", "instanceType"],
		["--image-id", "imageId"],
		["--gateway", "gateway"],
		["--admin-username", "adminUsername"],
		["--service-name", "serviceName"],
		["--service-id", "serviceId"],
		["--artifact-id", "artifactId"],
		["--artifact-version", "artifactVersion"],
		["--service-instance-id", "serviceInstanceId"],
	]);
	for (let i = 0; i < argv.length; i++) {
		const arg = argv[i];
		if (arg === "--help" || arg === "-h") {
			printHelp();
			process.exit(0);
		}
		if (arg === "--dry-run") {
			opts.dryRun = true;
			continue;
		}
		if (arg === "--template") {
			if (i + 1 >= argv.length) throw new Error("参数缺少值：--template");
			opts.templatePath = resolve(argv[++i]);
			continue;
		}
		const field = valueFlags.get(arg);
		if (!field) throw new Error(`未知参数：${arg}（运行 --help 查看说明）`);
		if (i + 1 >= argv.length) throw new Error(`参数缺少值：${arg}`);
		opts[field] = argv[++i];
	}
	return opts;
}

const opts = parseArgs(process.argv.slice(2));
const repoRoot = process.cwd();
const workDir = join(repoRoot, ".scratch", "computenest");
const stateFile = join(workDir, "deploy-state.json");
const tgzPath = join(workDir, "openagentkit-release.tgz");

mkdirSync(workDir, { recursive: true });

function loadState() {
	if (!existsSync(stateFile)) return {};
	return JSON.parse(readFileSync(stateFile, "utf8"));
}

function saveState(patch) {
	const next = { ...loadState(), ...patch, updatedAt: new Date().toISOString() };
	writeFileSync(stateFile, `${JSON.stringify(next, null, 2)}\n`);
	return next;
}

function run(cmd, args, options = {}) {
	return execFileSync(cmd, args, { stdio: "inherit", ...options });
}

function aliyunJson(args) {
	return JSON.parse(execFileSync("aliyun", args, { encoding: "utf8" }));
}

function resolveOssutilBin() {
	const local = join(homedir(), ".aliyun", "ossutil");
	if (existsSync(local)) return local;
	execFileSync("aliyun", ["ossutil", "version"], { stdio: "ignore" });
	if (!existsSync(local)) throw new Error("未找到 ~/.aliyun/ossutil，请先运行 aliyun ossutil version");
	return local;
}

function ossUploadWithSts(localPath, ossUri, region, creds) {
	const ossutilBin = resolveOssutilBin();
	execFileSync(
		ossutilBin,
		[
			"cp",
			localPath,
			ossUri,
			"-c",
			"/dev/null",
			"--region",
			region,
			"--endpoint",
			`https://oss-${region}.aliyuncs.com`,
			"--force",
		],
		{
			stdio: "inherit",
			env: {
				...envMap,
				OSS_ACCESS_KEY_ID: creds.AccessKeyId,
				OSS_ACCESS_KEY_SECRET: creds.AccessKeySecret,
				OSS_SESSION_TOKEN: creds.SecurityToken,
			},
		},
	);
}

function walkFiles(dir, predicate, out = []) {
	for (const entry of readdirSync(dir, { withFileTypes: true })) {
		const full = join(dir, entry.name);
		if (entry.isDirectory()) walkFiles(full, predicate, out);
		else if (predicate(full)) out.push(full);
	}
	return out;
}

function verifyAliyunAuth() {
	log(`[auth] 校验 profile=${opts.profile} 登录态...`);
	try {
		const id = aliyunJson(["sts", "GetCallerIdentity", "--profile", opts.profile]);
		log(`[auth] 身份校验通过（IdentityType=${id.IdentityType}）`);
	} catch {
		throw new Error(
			`aliyun profile "${opts.profile}" 鉴权失败或 OAuth 已过期，请先运行：aliyun configure --mode OAuth --profile ${opts.profile}`,
		);
	}
}

function stepPackage() {
	const [major, minor] = process.versions.node.split(".").map(Number);
	if (major < 24 || (major === 24 && minor < 11)) {
		throw new Error(`需要 Node.js >= 24.11.0，当前为 ${process.version}`);
	}
	log("[package] 构建 Kit Server、Web 与 Console...");
	run(
		"pnpm",
		["exec", "turbo", "run", "build", "--filter=@openagentpack/kit-server", "--filter=web", "--filter=console"],
		{ cwd: repoRoot },
	);
	const stageDir = join(workDir, "stage");
	const serverStage = join(stageDir, "server");
	rmSync(stageDir, { recursive: true, force: true });
	mkdirSync(join(stageDir, "sites"), { recursive: true });

	// 必须传绝对路径，避免 pnpm --filter 将相对路径解析到 apps/server/ 下
	run("pnpm", ["--filter", "@openagentpack/kit-server", "deploy", "--prod", serverStage], { cwd: repoRoot });
	if (!existsSync(join(serverStage, "dist", "bin.js"))) {
		throw new Error("后端入口缺失：stage/server/dist/bin.js");
	}
	const nativeFiles = walkFiles(serverStage, (file) => file.endsWith(".node"));
	if (nativeFiles.length > 0) {
		throw new Error(`检测到跨平台不兼容的原生 .node 文件：\n${nativeFiles.join("\n")}`);
	}

	cpSync(join(repoRoot, "apps", "web", "dist"), join(stageDir, "sites", "web"), { recursive: true });
	cpSync(join(repoRoot, "apps", "console", "dist"), join(stageDir, "sites", "console"), { recursive: true });
	for (const mapFile of walkFiles(join(stageDir, "sites"), (file) => file.endsWith(".map"))) {
		rmSync(mapFile, { force: true });
	}
	run("tar", ["-czf", tgzPath, "-C", stageDir, "."], { cwd: repoRoot });
	log(`[package] 已生成跨平台发布包：${tgzPath}`);
}

async function waitArtifactAvailable(artifactId) {
	for (let i = 0; i < 60; i++) {
		const versions = aliyunJson([
			"computenestsupplier",
			"ListArtifactVersions",
			"--profile",
			opts.profile,
			"--region",
			opts.controlRegion,
			"--ArtifactId",
			artifactId,
		]);
		const latest = versions.Artifacts?.find((a) => a.ArtifactVersion !== "draft") || versions.Artifacts?.[0];
		log(
			`[artifact] 分发状态：version=${latest?.ArtifactVersion} status=${latest?.Status} progress=${latest?.Progress ?? "-"}`,
		);
		if (latest?.Status === "Available" && latest.ArtifactVersion !== "draft") {
			return String(latest.ArtifactVersion);
		}
		if (latest?.Status === "Failed") {
			throw new Error(`部署物发布失败：${JSON.stringify(latest)}`);
		}
		await new Promise((r) => setTimeout(r, 3000));
	}
	throw new Error("等待计算巢部署物分发超时");
}

async function stepArtifact() {
	if (!existsSync(tgzPath)) throw new Error(`未找到发布包 ${tgzPath}，请先运行 --step package`);
	log(`[artifact] 获取计算巢 File Artifact 上传凭据（目标地域：${opts.region}）...`);
	const credResp = aliyunJson([
		"computenestsupplier",
		"GetArtifactRepositoryCredentials",
		"--profile",
		opts.profile,
		"--region",
		opts.controlRegion,
		"--ArtifactType",
		"File",
		"--DeployRegionId",
		opts.region,
	]);
	const resource = credResp.AvailableResources?.[0];
	if (!resource) throw new Error("未获取到可用的计算巢部署物上传仓库");
	const objKey = `${resource.Path}/openagentkit-release.tgz`;
	const ossUri = `oss://${resource.RepositoryName}/${objKey}`;
	const httpsUrl = `https://${resource.RepositoryName}.oss-${resource.RegionId}.aliyuncs.com/${objKey}`;

	log(`[artifact] 上传发布包至 ${ossUri} ...`);
	ossUploadWithSts(tgzPath, ossUri, resource.RegionId, credResp.Credentials);

	const created = aliyunJson([
		"computenestsupplier",
		"CreateArtifact",
		"--profile",
		opts.profile,
		"--region",
		opts.controlRegion,
		"--ArtifactType",
		"File",
		"--Name",
		`openagentkit-release-${Date.now().toString(36)}`,
		"--VersionName",
		"v1",
		"--Description",
		"OpenAgentKit standalone release bundle (Kit Server + Web + Console)",
		"--SupportRegionIds.1",
		opts.region,
		"--ArtifactProperty",
		JSON.stringify({ Url: httpsUrl }),
	]);
	const artifactId = created.ArtifactId;
	log(`[artifact] 已创建部署物 ${artifactId}，触发发布...`);
	aliyunJson([
		"computenestsupplier",
		"ReleaseArtifact",
		"--profile",
		opts.profile,
		"--region",
		opts.controlRegion,
		"--ArtifactId",
		artifactId,
	]);

	const artifactVersion = await waitArtifactAvailable(artifactId);
	saveState({ artifactId, artifactVersion, region: opts.region });
	log(`[artifact] 部署物就绪：${artifactId} v${artifactVersion}`);
}

function stepService() {
	if (!existsSync(opts.templatePath)) throw new Error(`未找到 ROS 模板：${opts.templatePath}`);
	const state = loadState();
	const serviceId = opts.serviceId || state.serviceId || "";
	const serviceName = opts.serviceName || state.serviceName || `OpenAgentKit-${Date.now().toString(36).slice(-4)}`;

	log("[service] 上传 ROS 模板至计算巢私有存储...");
	const tplCred = aliyunJson([
		"computenestsupplier",
		"GetUploadCredentials",
		"--profile",
		opts.profile,
		"--region",
		opts.controlRegion,
		"--FileName",
		"openagentkit-template.yaml",
	]).Data;
	const tplUrl = `https://${tplCred.BucketName}.oss-${tplCred.RegionId}.aliyuncs.com/${tplCred.Key}`;
	ossUploadWithSts(opts.templatePath, `oss://${tplCred.BucketName}/${tplCred.Key}`, tplCred.RegionId, {
		AccessKeyId: tplCred.AccessKeyId,
		AccessKeySecret: tplCred.AccessKeySecret,
		SecurityToken: tplCred.SecurityToken,
	});

	const args = [
		"computenestsupplier",
		"CreateService",
		"--profile",
		opts.profile,
		"--region",
		opts.controlRegion,
		"--RegionId",
		opts.controlRegion,
		"--DeployType",
		"ros",
		"--ServiceType",
		"private",
		"--TenantType",
		"SingleTenant",
		"--IsSupportOperated",
		"false",
		"--ApprovalType",
		"AutoPass",
		"--ShareType",
		"Restricted",
		"--ServiceInfo.1.Locale",
		"zh-CN",
		"--ServiceInfo.1.Name",
		serviceName,
		"--ServiceInfo.1.ShortDescription",
		"OpenAgentKit 全栈 Agent 平台（Kit Server + Web + Console）",
		"--DeployMetadata",
		JSON.stringify({
			TemplateConfigs: [{ Name: "单机版", Url: tplUrl, AllowedRegions: [opts.region] }],
		}),
	];
	if (serviceId) args.push("--ServiceId", serviceId);

	const resp = aliyunJson(args);
	saveState({
		serviceId: resp.ServiceId,
		serviceName,
		serviceVersion: resp.Version || "draft",
		region: opts.region,
	});
	log(`[service] 计算巢服务已就绪：${resp.ServiceId}（version=${resp.Version}）`);
}

function resolveZoneAndImage() {
	let zoneId = opts.zone;
	if (!zoneId) {
		const avail = aliyunJson([
			"ecs",
			"DescribeAvailableResource",
			"--profile",
			opts.profile,
			"--RegionId",
			opts.region,
			"--DestinationResource",
			"InstanceType",
			"--InstanceChargeType",
			"PostPaid",
			"--InstanceType",
			opts.instanceType,
		]);
		const hit = (avail.AvailableZones?.AvailableZone || []).find((z) =>
			(z.AvailableResources?.AvailableResource?.[0]?.SupportedResources?.SupportedResource || []).some(
				(r) => r.Value === opts.instanceType && r.Status === "Available" && r.StatusCategory === "WithStock",
			),
		);
		if (!hit) {
			throw new Error(`地域 ${opts.region} 暂无有库存的 ${opts.instanceType} 可用区，请显式指定 --zone 或更换规格`);
		}
		zoneId = hit.ZoneId;
	}

	let imageId = opts.imageId;
	if (!imageId) {
		const imgs = aliyunJson([
			"ecs",
			"DescribeImages",
			"--profile",
			opts.profile,
			"--RegionId",
			opts.region,
			"--ImageOwnerAlias",
			"system",
			"--ImageName",
			"ubuntu_24_04_x64_20G*",
			"--PageSize",
			"5",
		]);
		const hit = (imgs.Images?.Image || []).find((img) => img.Architecture === "x86_64");
		if (!hit) throw new Error(`地域 ${opts.region} 未找到 Ubuntu 24.04 x64 公共镜像，请显式指定 --image-id`);
		imageId = hit.ImageId;
	}
	return { zoneId, imageId };
}

function normalizeBailianConfig() {
	if (opts.gateway === "mock") return { apiKey: "", workspaceId: "", baseUrl: "" };
	const apiKey = readEnv("DEPLOY_BAILIAN_API_KEY");
	let workspaceId = readEnv("DEPLOY_BAILIAN_WORKSPACE_ID");
	let baseUrl = readEnv("DEPLOY_BAILIAN_BASE_URL");
	if (!workspaceId && baseUrl) {
		const bareWs = /^https:\/\/(ws-[a-zA-Z0-9-]+)\.cn-beijing\.maas\.aliyuncs\.com\/?$/.exec(baseUrl);
		if (bareWs) {
			workspaceId = bareWs[1];
			baseUrl = "";
		}
	}
	if (opts.gateway === "sdk" && (!apiKey || (!workspaceId && !baseUrl))) {
		throw new Error(
			"gateway=sdk 时必须通过环境变量提供 DEPLOY_BAILIAN_API_KEY 以及 DEPLOY_BAILIAN_WORKSPACE_ID 或 DEPLOY_BAILIAN_BASE_URL",
		);
	}
	return { apiKey, workspaceId, baseUrl };
}

function generateStrongPassword(prefix) {
	const rand = randomBytes(9)
		.toString("base64url")
		.replace(/[^A-Za-z0-9]/g, "x")
		.slice(0, 10);
	return `${prefix}${rand}9#A`;
}

async function pollServiceInstance(serviceInstanceId) {
	for (let i = 0; i < 60; i++) {
		const info = aliyunJson([
			"computenest",
			"GetServiceInstance",
			"--profile",
			opts.profile,
			"--region",
			opts.controlRegion,
			"--RegionId",
			opts.controlRegion,
			"--ServiceInstanceId",
			serviceInstanceId,
		]);
		log(`[deploy] 轮询 ${i + 1}: Status=${info.Status} Progress=${info.Progress ?? 0}%`);
		if (info.Status === "Deployed") {
			return info.Outputs ? JSON.parse(info.Outputs) : {};
		}
		if (["DeployedFailed", "DeployFailed", "Deleted"].includes(info.Status)) {
			throw new Error(`计算巢实例部署失败（${info.Status}）：${info.StatusDetail || "请查看 ListServiceInstanceLogs"}`);
		}
		await new Promise((r) => setTimeout(r, 10000));
	}
	throw new Error("等待计算巢服务实例部署超时");
}

function buildDeployParameters(artifactId, artifactVersion) {
	const artInfo = aliyunJson([
		"computenestsupplier",
		"GetArtifact",
		"--profile",
		opts.profile,
		"--region",
		opts.controlRegion,
		"--ArtifactId",
		artifactId,
		"--ArtifactVersion",
		String(artifactVersion),
	]);
	const packageUrl = JSON.parse(artInfo.ArtifactProperty).Url;
	const { zoneId, imageId } = resolveZoneAndImage();
	const bailian = normalizeBailianConfig();
	const instancePassword = generateStrongPassword("Ecs!");
	const adminPassword = generateStrongPassword("Kit!");
	return {
		zoneId,
		instancePassword,
		adminPassword,
		parameters: {
			RegionId: opts.region,
			ZoneId: zoneId,
			InstanceType: opts.instanceType,
			ImageId: imageId,
			InstancePassword: instancePassword,
			InternetMaxBandwidthOut: 5,
			BailianWorkspaceId: bailian.workspaceId,
			BailianBaseUrl: bailian.baseUrl,
			BailianApiKey: bailian.apiKey,
			AdminUsername: opts.adminUsername,
			AdminPassword: adminPassword,
			PackageUrl: packageUrl,
		},
	};
}

async function stepDeploy() {
	const state = loadState();
	const serviceId = opts.serviceId || state.serviceId;
	const artifactId = opts.artifactId || state.artifactId;
	const artifactVersion = opts.artifactVersion || state.artifactVersion || "1";
	if (!serviceId) throw new Error("缺少 ServiceId，请先运行 --step service 或指定 --service-id");
	if (!artifactId) throw new Error("缺少 ArtifactId，请先运行 --step artifact 或指定 --artifact-id");

	log(`[deploy] 核对服务预置权限（${serviceId}）...`);
	const provisions = aliyunJson([
		"computenest",
		"GetServiceProvisions",
		"--profile",
		opts.profile,
		"--region",
		opts.controlRegion,
		"--RegionId",
		opts.controlRegion,
		"--ServiceId",
		serviceId,
		"--ServiceVersion",
		"draft",
		"--TemplateName",
		"单机版",
	]);
	if ((provisions.ServiceProvisions || []).length > 0) {
		warn(`[deploy] 提示：检测到服务预置角色或产品开通项：${JSON.stringify(provisions.ServiceProvisions)}`);
	}

	const { zoneId, instancePassword, adminPassword, parameters } = buildDeployParameters(artifactId, artifactVersion);
	const callCreate = (dryRun) => {
		const args = [
			"computenest",
			"CreateServiceInstance",
			"--profile",
			opts.profile,
			"--region",
			opts.controlRegion,
			"--RegionId",
			opts.controlRegion,
			"--ServiceId",
			serviceId,
			"--ServiceVersion",
			"draft",
			"--TemplateName",
			"单机版",
			"--Name",
			`openagentkit-${Date.now().toString(36).slice(-5)}`,
			"--ResourceAutoPay",
			"true",
			"--Parameters",
			JSON.stringify(parameters),
		];
		if (dryRun) args.push("--DryRun", "true");
		return aliyunJson(args);
	};

	log(`[deploy] 执行 DryRun 预检（region=${opts.region}, zone=${zoneId}, type=${opts.instanceType}）...`);
	callCreate(true);
	if (opts.dryRun) {
		log("[deploy] DryRun 预检通过（未创建真实云资源）");
		return;
	}

	log("[deploy] 创建计算巢服务实例...");
	const created = callCreate(false);
	const serviceInstanceId = created.ServiceInstanceId;
	log(`[deploy] 实例已提交：${serviceInstanceId}`);

	const credsFile = join(workDir, "instance-credentials.json");
	writeFileSync(
		credsFile,
		`${JSON.stringify(
			{
				serviceId,
				serviceInstanceId,
				region: opts.region,
				zoneId,
				adminUsername: opts.adminUsername,
				adminPassword,
				ecsRootPassword: instancePassword,
			},
			null,
			2,
		)}\n`,
		{ mode: 0o600 },
	);
	chmodSync(credsFile, 0o600);
	saveState({ serviceInstanceId, region: opts.region, zoneId });

	const outputs = await pollServiceInstance(serviceInstanceId);
	saveState({ status: "Deployed", outputs });
	log(`[deploy] 部署完成，输出地址：${JSON.stringify(outputs, null, 2)}`);
	log(`[deploy] 初始管理员凭据已保存（chmod 600，不含百炼 API Key）：${credsFile}`);
}

function stepDelete() {
	const state = loadState();
	const instanceId = opts.serviceInstanceId || state.serviceInstanceId;
	if (!instanceId) throw new Error("请指定 --service-instance-id 或确保 deploy-state.json 中有记录");
	log(`[delete] 正在删除计算巢服务实例 ${instanceId}...`);
	aliyunJson([
		"computenest",
		"DeleteServiceInstances",
		"--profile",
		opts.profile,
		"--region",
		opts.controlRegion,
		"--RegionId",
		opts.controlRegion,
		"--ServiceInstanceId.1",
		instanceId,
	]);
	log(`[delete] 已提交删除请求：${instanceId}`);
}

const validSteps = new Set(["all", "package", "artifact", "service", "deploy", "delete"]);
if (!validSteps.has(opts.step)) throw new Error(`不支持的 --step：${opts.step}`);

if (opts.step === "package") {
	stepPackage();
} else if (opts.step === "delete") {
	verifyAliyunAuth();
	stepDelete();
} else {
	verifyAliyunAuth();
	if (opts.step === "all") {
		stepPackage();
		await stepArtifact();
		stepService();
		await stepDeploy();
	} else if (opts.step === "artifact") {
		await stepArtifact();
	} else if (opts.step === "service") {
		stepService();
	} else if (opts.step === "deploy") {
		await stepDeploy();
	}
}
