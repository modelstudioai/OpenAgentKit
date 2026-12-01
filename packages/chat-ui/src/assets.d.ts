// APNG 动效资源随组件 copy-in 分发（如深度思考思考中的动图），构建器把默认导出解析为资源 URL。
declare module "*.apng" {
	const src: string;
	export default src;
}
