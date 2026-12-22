// 由 `pnpm gen:icons` 生成，勿手改；新增图标：把源 SVG 放入 scripts/kit/icons/（源不入库）后运行 pnpm gen:icons。
import { defineComponent, h, type PropType } from "vue";

export interface IconProps {
	/** 图标边长（px 或任意 CSS 长度），默认 16。 */
	size?: number | string;
	/** 图标颜色（任意 CSS color 值），默认继承父级文字色。 */
	color?: string;
}

const iconProps = {
	size: { type: [Number, String] as PropType<number | string>, default: 16 },
	color: { type: String as PropType<string | undefined>, default: undefined },
} as const;

export const ArchiveIcon = defineComponent({
	name: "ArchiveIcon",
	props: iconProps,
	setup(props) {
		return () =>
			h(
				"svg",
				{
					viewBox: "0 0 16 16",
					width: props.size,
					height: props.size,
					fill: "none",
					"aria-hidden": "true",
					focusable: "false",
					style: props.color ? { color: props.color } : undefined,
				},
				[
					h("path", {
						d: "M12.6667 5.33333C13.0203 5.33333 13.3594 5.19286 13.6095 4.94281C13.8595 4.69276 14 4.35362 14 4C14 3.64638 13.8595 3.30724 13.6095 3.05719C13.3594 2.80714 13.0203 2.66666 12.6667 2.66666H3.33333C2.97971 2.66666 2.64057 2.80714 2.39052 3.05719C2.14048 3.30724 2 3.64638 2 4C2 4.35362 2.14048 4.69276 2.39052 4.94281C2.64057 5.19286 2.97971 5.33333 3.33333 5.33333M12.6667 5.33333H3.33333M12.6667 5.33333V12C12.6667 12.3536 12.5262 12.6928 12.2761 12.9428C12.0261 13.1929 11.687 13.3333 11.3333 13.3333H4.66667C4.31304 13.3333 3.97391 13.1929 3.72386 12.9428C3.47381 12.6928 3.33333 12.3536 3.33333 12V5.33333M6.66667 8H9.33333",
						"stroke-width": "1.1",
						"stroke-linecap": "round",
						"stroke-linejoin": "round",
						stroke: "currentColor",
						"stroke-opacity": "0.8",
					}),
				],
			);
	},
});

export const ArrowDownIcon = defineComponent({
	name: "ArrowDownIcon",
	props: iconProps,
	setup(props) {
		return () =>
			h(
				"svg",
				{
					viewBox: "0 0 16 16",
					width: props.size,
					height: props.size,
					fill: "none",
					"aria-hidden": "true",
					focusable: "false",
					style: props.color ? { color: props.color } : undefined,
				},
				[
					h("path", {
						d: "M8 3.34v9.32m-4-4 4 4 4-4",
						"stroke-width": "1.1",
						"stroke-linecap": "round",
						"stroke-linejoin": "round",
						stroke: "currentColor",
					}),
				],
			);
	},
});

export const ArrowsDiagonalMinimize2Icon = defineComponent({
	name: "ArrowsDiagonalMinimize2Icon",
	props: iconProps,
	setup(props) {
		return () =>
			h(
				"svg",
				{
					viewBox: "0 0 16 16",
					width: props.size,
					height: props.size,
					fill: "none",
					"aria-hidden": "true",
					focusable: "false",
					style: props.color ? { color: props.color } : undefined,
				},
				[
					h("path", {
						d: "M8 2.75A5.25 5.25 0 1 0 8 13.25A5.25 5.25 0 0 0 8 2.75Z",
						"stroke-width": "1.1",
						"stroke-linecap": "round",
						"stroke-linejoin": "round",
						stroke: "currentColor",
					}),
					h("path", {
						d: "M8 8H8.01",
						"stroke-width": "1.1",
						"stroke-linecap": "round",
						stroke: "currentColor",
					}),
				],
			);
	},
});

export const ArrowsDiagonalIcon = defineComponent({
	name: "ArrowsDiagonalIcon",
	props: iconProps,
	setup(props) {
		return () =>
			h(
				"svg",
				{
					viewBox: "0 0 24 24",
					width: props.size,
					height: props.size,
					fill: "none",
					"aria-hidden": "true",
					focusable: "false",
					style: props.color ? { color: props.color } : undefined,
				},
				[
					h("path", {
						d: "M20 8V4h-4m4 0-6 6M4 16v4h4m-4 0 6-6",
						"stroke-width": "1.65",
						"stroke-linecap": "round",
						"stroke-linejoin": "round",
						stroke: "currentColor",
					}),
				],
			);
	},
});

export const BookIcon = defineComponent({
	name: "BookIcon",
	props: iconProps,
	setup(props) {
		return () =>
			h(
				"svg",
				{
					viewBox: "0 0 16 16",
					width: props.size,
					height: props.size,
					fill: "none",
					"aria-hidden": "true",
					focusable: "false",
					style: props.color ? { color: props.color } : undefined,
				},
				[
					h("path", {
						d: "M8 4.00001C8.91212 3.4734 9.94678 3.19617 11 3.19617C12.0532 3.19617 13.0879 3.4734 14 4.00001V12.6667C13.0879 12.1401 12.0532 11.8628 11 11.8628C9.94678 11.8628 8.91212 12.1401 8 12.6667C7.08788 12.1401 6.05322 11.8628 5 11.8628C3.94678 11.8628 2.91212 12.1401 2 12.6667V4.00001C2.91212 3.4734 3.94678 3.19617 5 3.19617C6.05322 3.19617 7.08788 3.4734 8 4.00001ZM8 12.6667V4.00001",
						"stroke-width": "1.1",
						"stroke-linecap": "round",
						"stroke-linejoin": "round",
						stroke: "currentColor",
					}),
				],
			);
	},
});

export const BrainIcon = defineComponent({
	name: "BrainIcon",
	props: iconProps,
	setup(props) {
		return () =>
			h(
				"svg",
				{
					viewBox: "0 0 16 16",
					width: props.size,
					height: props.size,
					fill: "none",
					"aria-hidden": "true",
					focusable: "false",
					style: props.color ? { color: props.color } : undefined,
				},
				[
					h("path", {
						d: "M10.3333 8.66667C9.7145 8.66667 9.121 8.9125 8.68342 9.35008C8.24583 9.78767 8 10.3812 8 11M8 11V11.6667M8 11C8 10.3812 7.75417 9.78767 7.31658 9.35008C6.879 8.9125 6.28551 8.66667 5.66667 8.66667M8 11V4.33333M8 11.6667C8 12.2855 8.24583 12.879 8.68342 13.3166C9.121 13.7542 9.7145 14 10.3333 14C10.9522 14 11.5457 13.7542 11.9832 13.3166C12.4208 12.879 12.6667 12.2855 12.6667 11.6667V10.4667M8 11.6667C8 12.2855 7.75417 12.879 7.31658 13.3166C6.879 13.7542 6.28551 14 5.66667 14C5.04783 14 4.45434 13.7542 4.01675 13.3166C3.57917 12.879 3.33333 12.2855 3.33333 11.6667V10.4667M11.6667 10.6667C12.2855 10.6667 12.879 10.4208 13.3166 9.98325C13.7542 9.54566 14 8.95217 14 8.33333C14 7.7145 13.7542 7.121 13.3166 6.68342C12.879 6.24583 12.2855 6 11.6667 6H11.3333M12.6667 6.2V4.33333C12.6667 3.71449 12.4208 3.121 11.9832 2.68342C11.5457 2.24583 10.9522 2 10.3333 2C9.7145 2 9.121 2.24583 8.68342 2.68342C8.24583 3.121 8 3.71449 8 4.33333M8 4.33333C8 3.71449 7.75417 3.121 7.31658 2.68342C6.879 2.24583 6.28551 2 5.66667 2C5.04783 2 4.45434 2.24583 4.01675 2.68342C3.57917 3.121 3.33333 3.71449 3.33333 4.33333V6.2M4.33333 10.6667C3.71449 10.6667 3.121 10.4208 2.68342 9.98325C2.24583 9.54566 2 8.95217 2 8.33333C2 7.7145 2.24583 7.121 2.68342 6.68342C3.121 6.24583 3.71449 6 4.33333 6H4.66667",
						"stroke-width": "1.1",
						"stroke-linecap": "round",
						"stroke-linejoin": "round",
						stroke: "currentColor",
					}),
				],
			);
	},
});

export const BrandBilibiliIcon = defineComponent({
	name: "BrandBilibiliIcon",
	props: iconProps,
	setup(props) {
		return () =>
			h(
				"svg",
				{
					viewBox: "0 0 16 16",
					width: props.size,
					height: props.size,
					fill: "none",
					"aria-hidden": "true",
					focusable: "false",
					style: props.color ? { color: props.color } : undefined,
				},
				[
					h("path", {
						d: "M5.33333 2L6.66667 4M10.6667 2L9.33333 4M6 8.66667V7.33333M10 7.33333V8.66667M2 6.66667C2 5.95942 2.28095 5.28115 2.78105 4.78105C3.28115 4.28095 3.95942 4 4.66667 4H11.3333C12.0406 4 12.7189 4.28095 13.219 4.78105C13.719 5.28115 14 5.95942 14 6.66667V10.6667C14 11.3739 13.719 12.0522 13.219 12.5523C12.7189 13.0524 12.0406 13.3333 11.3333 13.3333H4.66667C3.95942 13.3333 3.28115 13.0524 2.78105 12.5523C2.28095 12.0522 2 11.3739 2 10.6667V6.66667Z",
						"stroke-width": "1.1",
						"stroke-linecap": "round",
						"stroke-linejoin": "round",
						stroke: "currentColor",
						"stroke-opacity": "0.6",
					}),
				],
			);
	},
});

export const BrandGithubIcon = defineComponent({
	name: "BrandGithubIcon",
	props: iconProps,
	setup(props) {
		return () =>
			h(
				"svg",
				{
					viewBox: "0 0 16 16",
					width: props.size,
					height: props.size,
					fill: "none",
					"aria-hidden": "true",
					focusable: "false",
					style: props.color ? { color: props.color } : undefined,
				},
				[
					h("path", {
						d: "M6 12.6666C3.13333 13.6 3.13333 11 2 10.6666M10 14V11.6666C10 11 10.0667 10.7333 9.66667 10.3333C11.5333 10.1333 13.3333 9.39997 13.3333 6.3333C13.3325 5.53661 13.0217 4.77151 12.4667 4.19997C12.727 3.50794 12.703 2.74105 12.4 2.06663C12.4 2.06663 11.6667 1.86663 10.0667 2.9333C8.71149 2.58036 7.28851 2.58036 5.93333 2.9333C4.33333 1.86663 3.6 2.06663 3.6 2.06663C3.29699 2.74105 3.27302 3.50794 3.53333 4.19997C2.9783 4.77151 2.66748 5.53661 2.66667 6.3333C2.66667 9.39997 4.46667 10.1333 6.33333 10.3333C5.93333 10.7333 5.93333 11.1333 6 11.6666V14",
						"stroke-width": "1.1",
						"stroke-linecap": "round",
						"stroke-linejoin": "round",
						stroke: "currentColor",
						"stroke-opacity": "0.8",
					}),
				],
			);
	},
});

export const ChevronDownIcon = defineComponent({
	name: "ChevronDownIcon",
	props: iconProps,
	setup(props) {
		return () =>
			h(
				"svg",
				{
					viewBox: "0 0 24 24",
					width: props.size,
					height: props.size,
					fill: "none",
					"aria-hidden": "true",
					focusable: "false",
					style: props.color ? { color: props.color } : undefined,
				},
				[
					h("path", {
						d: "m6 9 6 6 6-6",
						"stroke-width": "1.65",
						"stroke-linecap": "round",
						"stroke-linejoin": "round",
						stroke: "currentColor",
					}),
				],
			);
	},
});

export const ChevronRightIcon = defineComponent({
	name: "ChevronRightIcon",
	props: iconProps,
	setup(props) {
		return () =>
			h(
				"svg",
				{
					viewBox: "0 0 16 16",
					width: props.size,
					height: props.size,
					fill: "none",
					"aria-hidden": "true",
					focusable: "false",
					style: props.color ? { color: props.color } : undefined,
				},
				[
					h("path", {
						d: "M6 12L10 8L6 4",
						"stroke-width": "1.1",
						"stroke-linecap": "round",
						"stroke-linejoin": "round",
						stroke: "currentColor",
						"stroke-opacity": "0.4",
					}),
				],
			);
	},
});

export const CircleCheckFilledIcon = defineComponent({
	name: "CircleCheckFilledIcon",
	props: iconProps,
	setup(props) {
		return () =>
			h(
				"svg",
				{
					viewBox: "0 0 24 24",
					width: props.size,
					height: props.size,
					fill: "none",
					"aria-hidden": "true",
					focusable: "false",
					style: props.color ? { color: props.color } : undefined,
				},
				[
					h("path", {
						fill: "currentColor",
						d: "M17 3.34a10 10 0 1 1-14.995 8.984L2 12l.005-.324A10 10 0 0 1 17 3.34m-1.293 5.953a1 1 0 0 0-1.32-.083l-.094.083L11 12.585l-1.293-1.292-.094-.083a1 1 0 0 0-1.403 1.403l.083.094 2 2 .094.083a1 1 0 0 0 1.226 0l.094-.083 4-4 .083-.094a1 1 0 0 0-.083-1.32",
					}),
				],
			);
	},
});

export const CircleCheckIcon = defineComponent({
	name: "CircleCheckIcon",
	props: iconProps,
	setup(props) {
		return () =>
			h(
				"svg",
				{
					viewBox: "0 0 20 20",
					width: props.size,
					height: props.size,
					fill: "none",
					"aria-hidden": "true",
					focusable: "false",
					style: props.color ? { color: props.color } : undefined,
				},
				[
					h("path", {
						d: "M7.5 10L9.16667 11.6667L12.5 8.33333M2.5 10C2.5 10.9849 2.69399 11.9602 3.0709 12.8701C3.44781 13.7801 4.00026 14.6069 4.6967 15.3033C5.39314 15.9997 6.21993 16.5522 7.12987 16.9291C8.03982 17.306 9.01509 17.5 10 17.5C10.9849 17.5 11.9602 17.306 12.8701 16.9291C13.7801 16.5522 14.6069 15.9997 15.3033 15.3033C15.9997 14.6069 16.5522 13.7801 16.9291 12.8701C17.306 11.9602 17.5 10.9849 17.5 10C17.5 9.01509 17.306 8.03982 16.9291 7.12987C16.5522 6.21993 15.9997 5.39314 15.3033 4.6967C14.6069 4.00026 13.7801 3.44781 12.8701 3.0709C11.9602 2.69399 10.9849 2.5 10 2.5C9.01509 2.5 8.03982 2.69399 7.12987 3.0709C6.21993 3.44781 5.39314 4.00026 4.6967 4.6967C4.00026 5.39314 3.44781 6.21993 3.0709 7.12987C2.69399 8.03982 2.5 9.01509 2.5 10Z",
						"stroke-width": "1.375",
						"stroke-linecap": "round",
						"stroke-linejoin": "round",
						stroke: "currentColor",
					}),
				],
			);
	},
});

export const CircleXIcon = defineComponent({
	name: "CircleXIcon",
	props: iconProps,
	setup(props) {
		return () =>
			h(
				"svg",
				{
					viewBox: "0 0 20 20",
					width: props.size,
					height: props.size,
					fill: "none",
					"aria-hidden": "true",
					focusable: "false",
					style: props.color ? { color: props.color } : undefined,
				},
				[
					h("path", {
						d: "M7.08333 7.08333L12.9167 12.9167M7.08333 12.9167L12.9167 7.08333M10 17.5C11.9891 17.5 13.8968 16.7098 15.3033 15.3033C16.7098 13.8968 17.5 11.9891 17.5 10C17.5 8.01088 16.7098 6.10322 15.3033 4.6967C13.8968 3.29018 11.9891 2.5 10 2.5C8.01088 2.5 6.10322 3.29018 4.6967 4.6967C3.29018 6.10322 2.5 8.01088 2.5 10C2.5 11.9891 3.29018 13.8968 4.6967 15.3033C6.10322 16.7098 8.01088 17.5 10 17.5Z",
						"stroke-width": "1.375",
						"stroke-linecap": "round",
						"stroke-linejoin": "round",
						stroke: "currentColor",
					}),
				],
			);
	},
});

export const ClipboardIcon = defineComponent({
	name: "ClipboardIcon",
	props: iconProps,
	setup(props) {
		return () =>
			h(
				"svg",
				{
					viewBox: "0 0 16 16",
					width: props.size,
					height: props.size,
					fill: "none",
					"aria-hidden": "true",
					focusable: "false",
					style: props.color ? { color: props.color } : undefined,
				},
				[
					h("path", {
						d: "M5.99992 3.33333H4.66659C4.31296 3.33333 3.97382 3.47381 3.72378 3.72386C3.47373 3.97391 3.33325 4.31304 3.33325 4.66667V12.6667C3.33325 13.0203 3.47373 13.3594 3.72378 13.6095C3.97382 13.8595 4.31296 14 4.66659 14H11.3333C11.6869 14 12.026 13.8595 12.2761 13.6095C12.5261 13.3594 12.6666 13.0203 12.6666 12.6667V4.66667C12.6666 4.31304 12.5261 3.97391 12.2761 3.72386C12.026 3.47381 11.6869 3.33333 11.3333 3.33333H9.99992M5.99992 3.33333C5.99992 2.97971 6.14039 2.64057 6.39044 2.39052C6.64049 2.14048 6.97963 2 7.33325 2H8.66658C9.02021 2 9.35935 2.14048 9.60939 2.39052C9.85944 2.64057 9.99992 2.97971 9.99992 3.33333M5.99992 3.33333C5.99992 3.68696 6.14039 4.02609 6.39044 4.27614C6.64049 4.52619 6.97963 4.66667 7.33325 4.66667H8.66658C9.02021 4.66667 9.35935 4.52619 9.60939 4.27614C9.85944 4.02609 9.99992 3.68696 9.99992 3.33333",
						"stroke-width": "1.1",
						"stroke-linecap": "round",
						"stroke-linejoin": "round",
						stroke: "currentColor",
						"stroke-opacity": "0.8",
					}),
				],
			);
	},
});

export const CodeIcon = defineComponent({
	name: "CodeIcon",
	props: iconProps,
	setup(props) {
		return () =>
			h(
				"svg",
				{
					viewBox: "0 0 24 24",
					width: props.size,
					height: props.size,
					fill: "none",
					"aria-hidden": "true",
					focusable: "false",
					style: props.color ? { color: props.color } : undefined,
				},
				[
					h("path", {
						d: "m7 8-4 4 4 4m10-8 4 4-4 4M14 4l-4 16",
						"stroke-width": "1.65",
						"stroke-linecap": "round",
						"stroke-linejoin": "round",
						stroke: "currentColor",
					}),
				],
			);
	},
});

export const CopyIcon = defineComponent({
	name: "CopyIcon",
	props: iconProps,
	setup(props) {
		return () =>
			h(
				"svg",
				{
					viewBox: "0 0 24 24",
					width: props.size,
					height: props.size,
					fill: "none",
					"aria-hidden": "true",
					focusable: "false",
					style: props.color ? { color: props.color } : undefined,
				},
				[
					h("path", {
						d: "M16 8V6a2 2 0 0 0-2-2H6a2 2 0 0 0-2 2v8a2 2 0 0 0 2 2h2m0-6a2 2 0 0 1 2-2h8a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2h-8a2 2 0 0 1-2-2z",
						"stroke-width": "1.65",
						"stroke-linecap": "round",
						"stroke-linejoin": "round",
						stroke: "currentColor",
					}),
				],
			);
	},
});

export const DownloadIcon = defineComponent({
	name: "DownloadIcon",
	props: iconProps,
	setup(props) {
		return () =>
			h(
				"svg",
				{
					viewBox: "0 0 16 16",
					width: props.size,
					height: props.size,
					fill: "none",
					"aria-hidden": "true",
					focusable: "false",
					style: props.color ? { color: props.color } : undefined,
				},
				[
					h("path", {
						d: "M2.66675 11.3334V12.6667C2.66675 13.0203 2.80722 13.3594 3.05727 13.6095C3.30732 13.8595 3.64646 14 4.00008 14H12.0001C12.3537 14 12.6928 13.8595 12.9429 13.6095C13.1929 13.3594 13.3334 13.0203 13.3334 12.6667V11.3334M11.3334 7.33335L8.00008 10.6667L4.66675 7.33335M8.00008 10.6667V2.66669",
						"stroke-width": "1.1",
						"stroke-linecap": "round",
						"stroke-linejoin": "round",
						stroke: "currentColor",
					}),
				],
			);
	},
});

export const EditIcon = defineComponent({
	name: "EditIcon",
	props: iconProps,
	setup(props) {
		return () =>
			h(
				"svg",
				{
					viewBox: "0 0 20 20",
					width: props.size,
					height: props.size,
					fill: "none",
					"aria-hidden": "true",
					focusable: "false",
					style: props.color ? { color: props.color } : undefined,
				},
				[
					h("path", {
						d: "M5.83337 5.8333H5.00004C4.55801 5.8333 4.13409 6.00889 3.82153 6.32146C3.50897 6.63402 3.33337 7.05794 3.33337 7.49997V15C3.33337 15.442 3.50897 15.8659 3.82153 16.1785C4.13409 16.491 4.55801 16.6666 5.00004 16.6666H12.5C12.9421 16.6666 13.366 16.491 13.6786 16.1785C13.9911 15.8659 14.1667 15.442 14.1667 15V14.1666M13.3334 4.16663L15.8334 6.66663M16.9875 5.48747C17.3157 5.15926 17.5001 4.71412 17.5001 4.24997C17.5001 3.78581 17.3157 3.34067 16.9875 3.01247C16.6593 2.68426 16.2142 2.49988 15.75 2.49988C15.2859 2.49988 14.8407 2.68426 14.5125 3.01247L7.50004 9.99997V12.5H10L16.9875 5.48747Z",
						"stroke-width": "1.375",
						"stroke-linecap": "round",
						"stroke-linejoin": "round",
						stroke: "currentColor",
						"stroke-opacity": "0.8",
					}),
				],
			);
	},
});

export const ExitFullscreenIcon = defineComponent({
	name: "ExitFullscreenIcon",
	props: iconProps,
	setup(props) {
		return () =>
			h(
				"svg",
				{
					viewBox: "0 0 24 24",
					width: props.size,
					height: props.size,
					fill: "none",
					"aria-hidden": "true",
					focusable: "false",
					style: props.color ? { color: props.color } : undefined,
				},
				[
					h("path", {
						d: "M14 6v4h4m-4 0 6-6M10 18v-4H6m4 0-6 6",
						"stroke-width": "1.65",
						"stroke-linecap": "round",
						"stroke-linejoin": "round",
						stroke: "currentColor",
					}),
				],
			);
	},
});

export const FileDescriptionIcon = defineComponent({
	name: "FileDescriptionIcon",
	props: iconProps,
	setup(props) {
		return () =>
			h(
				"svg",
				{
					viewBox: "0 0 16 16",
					width: props.size,
					height: props.size,
					fill: "none",
					"aria-hidden": "true",
					focusable: "false",
					style: props.color ? { color: props.color } : undefined,
				},
				[
					h("path", {
						d: "M9.33337 2V4.66667C9.33337 4.84348 9.40361 5.01305 9.52864 5.13807C9.65366 5.2631 9.82323 5.33333 10 5.33333H12.6667M12.6667 5.33333L9.33337 2H4.66671C4.31309 2 3.97395 2.14048 3.7239 2.39052C3.47385 2.64057 3.33337 2.97971 3.33337 3.33333V12.6667C3.33337 13.0203 3.47385 13.3594 3.7239 13.6095C3.97395 13.8595 4.31309 14 4.66671 14H11.3334C11.687 14 12.0261 13.8595 12.2762 13.6095C12.5262 13.3594 12.6667 13.0203 12.6667 12.6667V5.33333ZM6.00004 11.3333H10M6.00004 8.66667H10",
						"stroke-width": "1.1",
						"stroke-linecap": "round",
						"stroke-linejoin": "round",
						stroke: "currentColor",
						"stroke-opacity": "0.6",
					}),
				],
			);
	},
});

export const InfoIcon = defineComponent({
	name: "InfoIcon",
	props: iconProps,
	setup(props) {
		return () =>
			h(
				"svg",
				{
					viewBox: "0 0 24 24",
					width: props.size,
					height: props.size,
					fill: "none",
					"aria-hidden": "true",
					focusable: "false",
					style: props.color ? { color: props.color } : undefined,
				},
				[
					h("path", {
						d: "M12 9h.01M11 12h1v4h1M3 12a9 9 0 1 0 18.001 0A9 9 0 0 0 3 12",
						"stroke-width": "1.65",
						"stroke-linecap": "round",
						"stroke-linejoin": "round",
						stroke: "currentColor",
					}),
				],
			);
	},
});

export const LayoutSidebarRightCollapseIcon = defineComponent({
	name: "LayoutSidebarRightCollapseIcon",
	props: iconProps,
	setup(props) {
		return () =>
			h(
				"svg",
				{
					viewBox: "0 0 16 16",
					width: props.size,
					height: props.size,
					fill: "none",
					"aria-hidden": "true",
					focusable: "false",
					style: props.color ? { color: props.color } : undefined,
				},
				[
					h("path", {
						d: "M9.99996 2.66675V13.3334M5.99996 6.66675L7.33329 8.00008L5.99996 9.33341M2.66663 4.00008C2.66663 3.64646 2.8071 3.30732 3.05715 3.05727C3.3072 2.80722 3.64634 2.66675 3.99996 2.66675H12C12.3536 2.66675 12.6927 2.80722 12.9428 3.05727C13.1928 3.30732 13.3333 3.64646 13.3333 4.00008V12.0001C13.3333 12.3537 13.1928 12.6928 12.9428 12.9429C12.6927 13.1929 12.3536 13.3334 12 13.3334H3.99996C3.64634 13.3334 3.3072 13.1929 3.05715 12.9429C2.8071 12.6928 2.66663 12.3537 2.66663 12.0001V4.00008Z",
						"stroke-width": "1.1",
						"stroke-linecap": "round",
						"stroke-linejoin": "round",
						stroke: "currentColor",
						"stroke-opacity": "0.6",
					}),
				],
			);
	},
});

export const PackageIcon = defineComponent({
	name: "PackageIcon",
	props: iconProps,
	setup(props) {
		return () =>
			h(
				"svg",
				{
					viewBox: "0 0 20 20",
					width: props.size,
					height: props.size,
					fill: "none",
					"aria-hidden": "true",
					focusable: "false",
					style: props.color ? { color: props.color } : undefined,
				},
				[
					h("path", {
						d: "M3.33337 6.25V13.75L10 17.5L16.6667 13.75V6.25L10 2.5L3.33337 6.25ZM16.6667 6.25L10 10M10 17.5V10M3.33337 6.25L10 10M13.3334 4.375L6.66671 8.125",
						"stroke-width": "1.375",
						"stroke-linecap": "round",
						"stroke-linejoin": "round",
						stroke: "currentColor",
						"stroke-opacity": "0.8",
					}),
				],
			);
	},
});

export const PaperclipIcon = defineComponent({
	name: "PaperclipIcon",
	props: iconProps,
	setup(props) {
		return () =>
			h(
				"svg",
				{
					viewBox: "0 0 16 16",
					width: props.size,
					height: props.size,
					fill: "none",
					"aria-hidden": "true",
					focusable: "false",
					style: props.color ? { color: props.color } : undefined,
				},
				[
					h("path", {
						d: "M10 4.66656L5.66671 8.99989C5.4015 9.26511 5.2525 9.62482 5.2525 9.99989C5.2525 10.375 5.4015 10.7347 5.66671 10.9999C5.93193 11.2651 6.29164 11.4141 6.66671 11.4141C7.04179 11.4141 7.4015 11.2651 7.66671 10.9999L12 6.66656C12.5305 6.13613 12.8285 5.41671 12.8285 4.66656C12.8285 3.91642 12.5305 3.19699 12 2.66656C11.4696 2.13613 10.7502 1.83813 10 1.83813C9.2499 1.83813 8.53048 2.13613 8.00005 2.66656L3.66671 6.99989C2.87106 7.79554 2.42407 8.87468 2.42407 9.99989C2.42407 11.1251 2.87106 12.2042 3.66671 12.9999C4.46236 13.7955 5.54149 14.2425 6.66671 14.2425C7.79193 14.2425 8.87106 13.7955 9.66671 12.9999L14 8.66656",
						"stroke-width": "1.1",
						"stroke-linecap": "round",
						"stroke-linejoin": "round",
						stroke: "currentColor",
					}),
				],
			);
	},
});

export const PinnedIcon = defineComponent({
	name: "PinnedIcon",
	props: iconProps,
	setup(props) {
		return () =>
			h(
				"svg",
				{
					viewBox: "0 0 16 16",
					width: props.size,
					height: props.size,
					fill: "none",
					"aria-hidden": "true",
					focusable: "false",
					style: props.color ? { color: props.color } : undefined,
				},
				[
					h("path", {
						d: "M5.99984 2.66667V6.66667L4.6665 9.33333V10.6667H11.3332V9.33333L9.99984 6.66667V2.66667M7.99984 10.6667V14M5.33317 2.66667H10.6665",
						"stroke-width": "1.1",
						"stroke-linecap": "round",
						"stroke-linejoin": "round",
						stroke: "currentColor",
						"stroke-opacity": "0.8",
					}),
				],
			);
	},
});

export const PlayerPlayIcon = defineComponent({
	name: "PlayerPlayIcon",
	props: iconProps,
	setup(props) {
		return () =>
			h(
				"svg",
				{
					viewBox: "0 0 24 24",
					width: props.size,
					height: props.size,
					fill: "none",
					"aria-hidden": "true",
					focusable: "false",
					style: props.color ? { color: props.color } : undefined,
				},
				[
					h("path", {
						d: "M7 4v16l13-8z",
						"stroke-width": "1.65",
						"stroke-linecap": "round",
						"stroke-linejoin": "round",
						stroke: "currentColor",
					}),
				],
			);
	},
});

export const PreviewIcon = defineComponent({
	name: "PreviewIcon",
	props: iconProps,
	setup(props) {
		return () =>
			h(
				"svg",
				{
					viewBox: "0 0 24 24",
					width: props.size,
					height: props.size,
					fill: "none",
					"aria-hidden": "true",
					focusable: "false",
					style: props.color ? { color: props.color } : undefined,
				},
				[
					h("path", {
						stroke: "currentColor",
						"stroke-linecap": "round",
						"stroke-linejoin": "round",
						"stroke-width": "1.65",
						d: "M10 12a2 2 0 1 0 4 0 2 2 0 0 0-4 0",
					}),
					h("path", {
						stroke: "currentColor",
						"stroke-linecap": "round",
						"stroke-linejoin": "round",
						"stroke-width": "1.65",
						d: "M21 12q-3.6 6-9 6t-9-6q3.6-6 9-6t9 6",
					}),
				],
			);
	},
});

export const RefreshIcon = defineComponent({
	name: "RefreshIcon",
	props: iconProps,
	setup(props) {
		return () =>
			h(
				"svg",
				{
					viewBox: "0 0 24 24",
					width: props.size,
					height: props.size,
					fill: "none",
					"aria-hidden": "true",
					focusable: "false",
					style: props.color ? { color: props.color } : undefined,
				},
				[
					h("path", {
						d: "M20 11A8.1 8.1 0 0 0 4.5 9M4 5v4h4m-4 4a8.1 8.1 0 0 0 15.5 2m.5 4v-4h-4",
						"stroke-width": "1.65",
						"stroke-linecap": "round",
						"stroke-linejoin": "round",
						stroke: "currentColor",
					}),
				],
			);
	},
});

export const SearchIcon = defineComponent({
	name: "SearchIcon",
	props: iconProps,
	setup(props) {
		return () =>
			h(
				"svg",
				{
					viewBox: "0 0 20 20",
					width: props.size,
					height: props.size,
					fill: "none",
					"aria-hidden": "true",
					focusable: "false",
					style: props.color ? { color: props.color } : undefined,
				},
				[
					h("path", {
						d: "M17.5 17.5L12.5 12.5M2.5 8.33333C2.5 9.09938 2.65088 9.85792 2.94404 10.5657C3.23719 11.2734 3.66687 11.9164 4.20854 12.4581C4.75022 12.9998 5.39328 13.4295 6.10101 13.7226C6.80875 14.0158 7.56729 14.1667 8.33333 14.1667C9.09938 14.1667 9.85792 14.0158 10.5657 13.7226C11.2734 13.4295 11.9164 12.9998 12.4581 12.4581C12.9998 11.9164 13.4295 11.2734 13.7226 10.5657C14.0158 9.85792 14.1667 9.09938 14.1667 8.33333C14.1667 7.56729 14.0158 6.80875 13.7226 6.10101C13.4295 5.39328 12.9998 4.75022 12.4581 4.20854C11.9164 3.66687 11.2734 3.23719 10.5657 2.94404C9.85792 2.65088 9.09938 2.5 8.33333 2.5C7.56729 2.5 6.80875 2.65088 6.10101 2.94404C5.39328 3.23719 4.75022 3.66687 4.20854 4.20854C3.66687 4.75022 3.23719 5.39328 2.94404 6.10101C2.65088 6.80875 2.5 7.56729 2.5 8.33333Z",
						"stroke-width": "1.375",
						"stroke-linecap": "round",
						"stroke-linejoin": "round",
						stroke: "currentColor",
						"stroke-opacity": "0.8",
					}),
				],
			);
	},
});

export const SettingsIcon = defineComponent({
	name: "SettingsIcon",
	props: iconProps,
	setup(props) {
		return () =>
			h(
				"svg",
				{
					viewBox: "0 0 16 16",
					width: props.size,
					height: props.size,
					fill: "none",
					"aria-hidden": "true",
					focusable: "false",
					style: props.color ? { color: props.color } : undefined,
				},
				[
					h("path", {
						d: "M6.88333 2.878C7.16733 1.70733 8.83267 1.70733 9.11667 2.878C9.15928 3.05387 9.24281 3.21719 9.36047 3.35467C9.47813 3.49215 9.62659 3.5999 9.79377 3.66916C9.96094 3.73843 10.1421 3.76723 10.3225 3.75325C10.5029 3.73926 10.6775 3.68287 10.832 3.58867C11.8607 2.962 13.0387 4.13933 12.412 5.16867C12.3179 5.3231 12.2616 5.49756 12.2477 5.67785C12.2337 5.85814 12.2625 6.03918 12.3317 6.20625C12.4009 6.37333 12.5085 6.52172 12.6458 6.63937C12.7831 6.75702 12.9463 6.8406 13.122 6.88333C14.2927 7.16733 14.2927 8.83267 13.122 9.11667C12.9461 9.15928 12.7828 9.24281 12.6453 9.36047C12.5079 9.47813 12.4001 9.62659 12.3308 9.79377C12.2616 9.96094 12.2328 10.1421 12.2468 10.3225C12.2607 10.5029 12.3171 10.6775 12.4113 10.832C13.038 11.8607 11.8607 13.0387 10.8313 12.412C10.6769 12.3179 10.5024 12.2616 10.3222 12.2477C10.1419 12.2337 9.96082 12.2625 9.79375 12.3317C9.62667 12.4009 9.47828 12.5085 9.36063 12.6458C9.24298 12.7831 9.1594 12.9463 9.11667 13.122C8.83267 14.2927 7.16733 14.2927 6.88333 13.122C6.84072 12.9461 6.75719 12.7828 6.63953 12.6453C6.52187 12.5079 6.37341 12.4001 6.20623 12.3308C6.03906 12.2616 5.85789 12.2328 5.67748 12.2468C5.49706 12.2607 5.3225 12.3171 5.168 12.4113C4.13933 13.038 2.96133 11.8607 3.588 10.8313C3.68207 10.6769 3.73837 10.5024 3.75232 10.3222C3.76628 10.1419 3.7375 9.96082 3.66831 9.79375C3.59913 9.62667 3.49151 9.47828 3.35418 9.36063C3.21686 9.24298 3.05371 9.1594 2.878 9.11667C1.70733 8.83267 1.70733 7.16733 2.878 6.88333C3.05387 6.84072 3.21719 6.75719 3.35467 6.63953C3.49215 6.52187 3.5999 6.37341 3.66916 6.20623C3.73843 6.03906 3.76723 5.85789 3.75325 5.67748C3.73926 5.49706 3.68287 5.3225 3.58867 5.168C2.962 4.13933 4.13933 2.96133 5.16867 3.588C5.83533 3.99333 6.69933 3.63467 6.88333 2.878ZM6 8C6 8.53043 6.21071 9.03914 6.58579 9.41421C6.96086 9.78929 7.46957 10 8 10C8.53043 10 9.03914 9.78929 9.41421 9.41421C9.78929 9.03914 10 8.53043 10 8C10 7.46957 9.78929 6.96086 9.41421 6.58579C9.03914 6.21071 8.53043 6 8 6C7.46957 6 6.96086 6.21071 6.58579 6.58579C6.21071 6.96086 6 7.46957 6 8Z",
						"stroke-width": "1.1",
						"stroke-linecap": "round",
						"stroke-linejoin": "round",
						stroke: "currentColor",
						"stroke-opacity": "0.8",
					}),
				],
			);
	},
});

export const SidebarCollapseIcon = defineComponent({
	name: "SidebarCollapseIcon",
	props: iconProps,
	setup(props) {
		return () =>
			h(
				"svg",
				{
					viewBox: "0 0 32 32",
					width: props.size,
					height: props.size,
					fill: "none",
					"aria-hidden": "true",
					focusable: "false",
					style: props.color ? { color: props.color } : undefined,
				},
				[
					h("path", {
						d: "M18.0001 10.6667V21.3334M14.6667 14.6667L13.3334 16.0001L14.6667 17.3334M10.6667 12.0001C10.6667 11.6465 10.8072 11.3073 11.0573 11.0573C11.3073 10.8072 11.6465 10.6667 12.0001 10.6667H20.0001C20.3537 10.6667 20.6928 10.8072 20.9429 11.0573C21.1929 11.3073 21.3334 11.6465 21.3334 12.0001V20.0001C21.3334 20.3537 21.1929 20.6928 20.9429 20.9429C20.6928 21.1929 20.3537 21.3334 20.0001 21.3334H12.0001C11.6465 21.3334 11.3073 21.1929 11.0573 20.9429C10.8072 20.6928 10.6667 20.3537 10.6667 20.0001V12.0001Z",
						"stroke-width": "1.1",
						"stroke-linecap": "round",
						"stroke-linejoin": "round",
						stroke: "currentColor",
						"stroke-opacity": "0.6",
					}),
				],
			);
	},
});

export const SidebarExpandIcon = defineComponent({
	name: "SidebarExpandIcon",
	props: iconProps,
	setup(props) {
		return () =>
			h(
				"svg",
				{
					viewBox: "0 0 32 32",
					width: props.size,
					height: props.size,
					fill: "none",
					"aria-hidden": "true",
					focusable: "false",
					style: props.color ? { color: props.color } : undefined,
				},
				[
					h("path", {
						d: "M18.0001 10.6667V21.3334M13.3333 14.6667L14.6666 16.0001L13.3333 17.3334M10.6667 12.0001C10.6667 11.6465 10.8072 11.3073 11.0573 11.0573C11.3073 10.8072 11.6465 10.6667 12.0001 10.6667H20.0001C20.3537 10.6667 20.6928 10.8072 20.9429 11.0573C21.1929 11.3073 21.3334 11.6465 21.3334 12.0001V20.0001C21.3334 20.3537 21.1929 20.6928 20.9429 20.9429C20.6928 21.1929 20.3537 21.3334 20.0001 21.3334H12.0001C11.6465 21.3334 11.3073 21.1929 11.0573 20.9429C10.8072 20.6928 10.6667 20.3537 10.6667 20.0001V12.0001Z",
						"stroke-width": "1.1",
						"stroke-linecap": "round",
						"stroke-linejoin": "round",
						stroke: "currentColor",
						"stroke-opacity": "0.6",
					}),
				],
			);
	},
});

export const TextRecognitionIcon = defineComponent({
	name: "TextRecognitionIcon",
	props: iconProps,
	setup(props) {
		return () =>
			h(
				"svg",
				{
					viewBox: "0 0 16 16",
					width: props.size,
					height: props.size,
					fill: "none",
					"aria-hidden": "true",
					focusable: "false",
					style: props.color ? { color: props.color } : undefined,
				},
				[
					h("path", {
						d: "M2.66675 5.33333V4C2.66675 3.64638 2.80722 3.30724 3.05727 3.05719C3.30732 2.80714 3.64646 2.66666 4.00008 2.66666H5.33341M2.66675 10.6667V12C2.66675 12.3536 2.80722 12.6928 3.05727 12.9428C3.30732 13.1929 3.64646 13.3333 4.00008 13.3333H5.33341M10.6667 2.66666H12.0001C12.3537 2.66666 12.6928 2.80714 12.9429 3.05719C13.1929 3.30724 13.3334 3.64638 13.3334 4V5.33333M10.6667 13.3333H12.0001C12.3537 13.3333 12.6928 13.1929 12.9429 12.9428C13.1929 12.6928 13.3334 12.3536 13.3334 12V10.6667M8.00008 10.6667V6M6.00008 6H10.0001",
						"stroke-width": "1.1",
						"stroke-linecap": "round",
						"stroke-linejoin": "round",
						stroke: "currentColor",
						"stroke-opacity": "0.8",
					}),
				],
			);
	},
});

export const ThumbDownFilledIcon = defineComponent({
	name: "ThumbDownFilledIcon",
	props: iconProps,
	setup(props) {
		return () =>
			h(
				"svg",
				{
					viewBox: "0 0 16 16",
					width: props.size,
					height: props.size,
					fill: "none",
					"aria-hidden": "true",
					focusable: "false",
					style: props.color ? { color: props.color } : undefined,
				},
				[
					h("path", {
						d: "M8 2.75A5.25 5.25 0 1 0 8 13.25A5.25 5.25 0 0 0 8 2.75Z",
						"stroke-width": "1.1",
						"stroke-linecap": "round",
						"stroke-linejoin": "round",
						stroke: "currentColor",
					}),
					h("path", {
						d: "M8 8H8.01",
						"stroke-width": "1.1",
						"stroke-linecap": "round",
						stroke: "currentColor",
					}),
				],
			);
	},
});

export const ThumbDownIcon = defineComponent({
	name: "ThumbDownIcon",
	props: iconProps,
	setup(props) {
		return () =>
			h(
				"svg",
				{
					viewBox: "0 0 16 16",
					width: props.size,
					height: props.size,
					fill: "none",
					"aria-hidden": "true",
					focusable: "false",
					style: props.color ? { color: props.color } : undefined,
				},
				[
					h("path", {
						d: "M8 2.75A5.25 5.25 0 1 0 8 13.25A5.25 5.25 0 0 0 8 2.75Z",
						"stroke-width": "1.1",
						"stroke-linecap": "round",
						"stroke-linejoin": "round",
						stroke: "currentColor",
					}),
					h("path", {
						d: "M8 8H8.01",
						"stroke-width": "1.1",
						"stroke-linecap": "round",
						stroke: "currentColor",
					}),
				],
			);
	},
});

export const ThumbUpFilledIcon = defineComponent({
	name: "ThumbUpFilledIcon",
	props: iconProps,
	setup(props) {
		return () =>
			h(
				"svg",
				{
					viewBox: "0 0 16 16",
					width: props.size,
					height: props.size,
					fill: "none",
					"aria-hidden": "true",
					focusable: "false",
					style: props.color ? { color: props.color } : undefined,
				},
				[
					h("path", {
						d: "M8 2.75A5.25 5.25 0 1 0 8 13.25A5.25 5.25 0 0 0 8 2.75Z",
						"stroke-width": "1.1",
						"stroke-linecap": "round",
						"stroke-linejoin": "round",
						stroke: "currentColor",
					}),
					h("path", {
						d: "M8 8H8.01",
						"stroke-width": "1.1",
						"stroke-linecap": "round",
						stroke: "currentColor",
					}),
				],
			);
	},
});

export const ThumbUpIcon = defineComponent({
	name: "ThumbUpIcon",
	props: iconProps,
	setup(props) {
		return () =>
			h(
				"svg",
				{
					viewBox: "0 0 16 16",
					width: props.size,
					height: props.size,
					fill: "none",
					"aria-hidden": "true",
					focusable: "false",
					style: props.color ? { color: props.color } : undefined,
				},
				[
					h("path", {
						d: "M8 2.75A5.25 5.25 0 1 0 8 13.25A5.25 5.25 0 0 0 8 2.75Z",
						"stroke-width": "1.1",
						"stroke-linecap": "round",
						"stroke-linejoin": "round",
						stroke: "currentColor",
					}),
					h("path", {
						d: "M8 8H8.01",
						"stroke-width": "1.1",
						"stroke-linecap": "round",
						stroke: "currentColor",
					}),
				],
			);
	},
});

export const ToolIcon = defineComponent({
	name: "ToolIcon",
	props: iconProps,
	setup(props) {
		return () =>
			h(
				"svg",
				{
					viewBox: "0 0 20 20",
					width: props.size,
					height: props.size,
					fill: "none",
					"aria-hidden": "true",
					focusable: "false",
					style: props.color ? { color: props.color } : undefined,
				},
				[
					h("path", {
						d: "M5.83329 8.33329H8.33329V5.83329L5.41663 2.91663C6.34965 2.47102 7.39788 2.32563 8.41696 2.50048C9.43604 2.67533 10.3759 3.16181 11.107 3.89294C11.8381 4.62407 12.3246 5.56388 12.4994 6.58296C12.6743 7.60204 12.5289 8.65027 12.0833 9.58329L17.0833 14.5833C17.4148 14.9148 17.6011 15.3645 17.6011 15.8333C17.6011 16.3021 17.4148 16.7518 17.0833 17.0833C16.7518 17.4148 16.3021 17.6011 15.8333 17.6011C15.3645 17.6011 14.9148 17.4148 14.5833 17.0833L9.58329 12.0833C8.65027 12.5289 7.60204 12.6743 6.58296 12.4994C5.56388 12.3246 4.62407 11.8381 3.89294 11.107C3.16181 10.3759 2.67533 9.43604 2.50048 8.41696C2.32563 7.39788 2.47102 6.34965 2.91663 5.41663L5.83329 8.33329Z",
						"stroke-width": "1.375",
						"stroke-linecap": "round",
						"stroke-linejoin": "round",
						stroke: "currentColor",
						"stroke-opacity": "0.8",
					}),
				],
			);
	},
});

export const TrashIcon = defineComponent({
	name: "TrashIcon",
	props: iconProps,
	setup(props) {
		return () =>
			h(
				"svg",
				{
					viewBox: "0 0 16 16",
					width: props.size,
					height: props.size,
					fill: "none",
					"aria-hidden": "true",
					focusable: "false",
					style: props.color ? { color: props.color } : undefined,
				},
				[
					h("path", {
						d: "M2.66675 4.66667H13.3334M6.66675 7.33333V11.3333M9.33341 7.33333V11.3333M3.33341 4.66667L4.00008 12.6667C4.00008 13.0203 4.14056 13.3594 4.39061 13.6095C4.64065 13.8595 4.97979 14 5.33341 14H10.6667C11.0204 14 11.3595 13.8595 11.6096 13.6095C11.8596 13.3594 12.0001 13.0203 12.0001 12.6667L12.6667 4.66667M6.00008 4.66667V2.66667C6.00008 2.48986 6.07032 2.32029 6.19534 2.19526C6.32037 2.07024 6.48994 2 6.66675 2H9.33341C9.51023 2 9.6798 2.07024 9.80482 2.19526C9.92984 2.32029 10.0001 2.48986 10.0001 2.66667V4.66667",
						"stroke-width": "1.1",
						"stroke-linecap": "round",
						"stroke-linejoin": "round",
						stroke: "currentColor",
					}),
				],
			);
	},
});

export const WorldIcon = defineComponent({
	name: "WorldIcon",
	props: iconProps,
	setup(props) {
		return () =>
			h(
				"svg",
				{
					viewBox: "0 0 16 16",
					width: props.size,
					height: props.size,
					fill: "none",
					"aria-hidden": "true",
					focusable: "false",
					style: props.color ? { color: props.color } : undefined,
				},
				[
					h("path", {
						d: "M2.4 6H13.6M2.4 10H13.6M7.66667 2C6.54356 3.79974 5.94814 5.87858 5.94814 8C5.94814 10.1214 6.54356 12.2003 7.66667 14M8.33333 2C9.45644 3.79974 10.0519 5.87858 10.0519 8C10.0519 10.1214 9.45644 12.2003 8.33333 14M2 8C2 8.78793 2.15519 9.56815 2.45672 10.2961C2.75825 11.0241 3.20021 11.6855 3.75736 12.2426C4.31451 12.7998 4.97595 13.2417 5.7039 13.5433C6.43185 13.8448 7.21207 14 8 14C8.78793 14 9.56815 13.8448 10.2961 13.5433C11.0241 13.2417 11.6855 12.7998 12.2426 12.2426C12.7998 11.6855 13.2417 11.0241 13.5433 10.2961C13.8448 9.56815 14 8.78793 14 8C14 6.4087 13.3679 4.88258 12.2426 3.75736C11.1174 2.63214 9.5913 2 8 2C6.4087 2 4.88258 2.63214 3.75736 3.75736C2.63214 4.88258 2 6.4087 2 8Z",
						"stroke-width": "1.1",
						"stroke-linecap": "round",
						"stroke-linejoin": "round",
						stroke: "currentColor",
					}),
				],
			);
	},
});

export const XIcon = defineComponent({
	name: "XIcon",
	props: iconProps,
	setup(props) {
		return () =>
			h(
				"svg",
				{
					viewBox: "0 0 16 16",
					width: props.size,
					height: props.size,
					fill: "none",
					"aria-hidden": "true",
					focusable: "false",
					style: props.color ? { color: props.color } : undefined,
				},
				[
					h("path", {
						d: "M12 4 4 12M4 4l8 8",
						"stroke-width": "1.1",
						"stroke-linecap": "round",
						"stroke-linejoin": "round",
						stroke: "currentColor",
					}),
				],
			);
	},
});
