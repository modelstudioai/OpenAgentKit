/*
 * Adapted from shadcn/ui (new-york-v4). Kit tokens, ref forwarding and compact toolbar sizes.
 * MIT License
 *
 * Copyright (c) 2023 shadcn
 *
 * Permission is hereby granted, free of charge, to any person obtaining a copy
 * of this software and associated documentation files (the "Software"), to deal
 * in the Software without restriction, including without limitation the rights
 * to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
 * copies of the Software, and to permit persons to whom the Software is
 * furnished to do so, subject to the following conditions:
 *
 * The above copyright notice and this permission notice shall be included in all
 * copies or substantial portions of the Software.
 *
 * THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
 * IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
 * FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
 * AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
 * LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
 * OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
 * SOFTWARE.
 */
import { Slot } from "@radix-ui/react-slot";
import { cva, cx, type VariantProps } from "class-variance-authority";
import { type ComponentPropsWithoutRef, forwardRef } from "react";

const focus =
	"outline-none focus-visible:ring-2 focus-visible:ring-[var(--kit-focus)] focus-visible:ring-offset-1 disabled:cursor-not-allowed disabled:opacity-50 transition-colors duration-[var(--kit-duration-fast)] ease-[var(--kit-ease-out)] motion-reduce:transition-none";
const icons = "[&_svg]:pointer-events-none [&_svg]:shrink-0 [&_svg:not([class*='size-'])]:size-4";
const buttonVariants = cva(
	cx(
		focus,
		icons,
		"inline-flex shrink-0 cursor-pointer items-center justify-center whitespace-nowrap rounded-[var(--kit-radius-sm)] font-medium select-none",
	),
	{
		variants: {
			variant: {
				default: "bg-[var(--kit-accent)] text-[var(--kit-accent-fg)] enabled:hover:opacity-80",
				destructive: "bg-[var(--kit-danger)] text-[var(--kit-danger-fg)] enabled:hover:opacity-80",
				outline:
					"border border-[var(--kit-border)] bg-[var(--kit-surface)] text-[var(--kit-fg)] enabled:hover:bg-[var(--kit-bg-subtle)]",
				secondary: "bg-[var(--kit-bg-subtle)] text-[var(--kit-fg)] enabled:hover:bg-[var(--kit-border-subtle)]",
				ghost:
					"text-[var(--kit-fg-muted)] enabled:hover:bg-[var(--kit-bg-subtle)] enabled:hover:text-[var(--kit-fg)] aria-expanded:bg-[var(--kit-bg-subtle)]",
			},
			size: {
				default: "h-9 gap-2 px-4 text-[length:var(--kit-text-base)] has-[>svg]:px-3",
				sm: "h-8 gap-1.5 px-3 text-[length:var(--kit-text-label)] has-[>svg]:px-2.5",
				xs: "h-7 gap-1 px-2 text-[length:var(--kit-text-caption)]",
				icon: "size-9",
				"icon-sm": "size-8",
				"icon-xs": "size-7",
			},
		},
		defaultVariants: { variant: "default", size: "default" },
	},
);
type ButtonProps = ComponentPropsWithoutRef<"button"> & VariantProps<typeof buttonVariants> & { asChild?: boolean };
/** 默认不提交，表单发送按钮显式传 type="submit"。 */
export const Button = forwardRef<HTMLButtonElement, ButtonProps>(function Button(
	{ className, variant = "default", size = "default", asChild = false, type, ...props },
	ref,
) {
	const Comp = asChild ? Slot : "button";
	return (
		<Comp
			ref={ref}
			type={asChild ? type : (type ?? "button")}
			data-slot="button"
			data-variant={variant}
			data-size={size}
			className={buttonVariants({ variant, size, className })}
			{...props}
		/>
	);
});

export function ButtonGroup({ className, ...props }: ComponentPropsWithoutRef<"fieldset">) {
	return (
		<fieldset
			data-slot="button-group"
			data-orientation="horizontal"
			className={cx(
				"m-0 inline-flex w-fit min-w-0 shrink-0 items-stretch border-0 p-0 [&>*:focus-visible]:relative [&>*:focus-visible]:z-10 [&>*:not(:first-child)]:rounded-l-none [&>*:not(:first-child)]:border-l-0 [&>*:not(:last-child)]:rounded-r-none",
				className,
			)}
			{...props}
		/>
	);
}

const field = cx(
	focus,
	"w-full min-w-0 rounded-[var(--kit-radius-sm)] border border-[var(--kit-border)] bg-[var(--kit-surface)] px-3 text-[length:var(--kit-text-base)] text-[var(--kit-fg)] placeholder:text-[var(--kit-fg-muted)] aria-invalid:border-[var(--kit-danger)]",
);
export const Input = forwardRef<HTMLInputElement, ComponentPropsWithoutRef<"input">>(function Input(
	{ className, type = "text", ...props },
	ref,
) {
	return <input data-slot="input" type={type} ref={ref} className={cx(field, "h-9 py-1", className)} {...props} />;
});
export const Textarea = forwardRef<HTMLTextAreaElement, ComponentPropsWithoutRef<"textarea">>(function Textarea(
	{ className, ...props },
	ref,
) {
	return (
		<textarea
			data-slot="textarea"
			ref={ref}
			className={cx(field, "flex field-sizing-content min-h-16 py-2", className)}
			{...props}
		/>
	);
});
export const Card = forwardRef<HTMLDivElement, ComponentPropsWithoutRef<"div">>(function Card(
	{ className, ...props },
	ref,
) {
	return (
		<div
			data-slot="card"
			ref={ref}
			className={cx(
				"min-w-0 rounded-[var(--kit-radius-card)] border border-[var(--kit-border)] bg-[var(--kit-surface)] text-[var(--kit-fg)]",
				className,
			)}
			{...props}
		/>
	);
});
const badgeVariants = cva(
	"inline-flex w-fit shrink-0 items-center justify-center gap-1 overflow-hidden rounded-full border px-2 py-0.5 text-[length:var(--kit-text-caption)] font-medium whitespace-nowrap",
	{
		variants: {
			variant: {
				default: "border-transparent bg-[var(--kit-accent)] text-[var(--kit-accent-fg)]",
				secondary: "border-transparent bg-[var(--kit-bg-subtle)] text-[var(--kit-fg-muted)]",
				outline: "border-[var(--kit-border)] text-[var(--kit-fg)]",
			},
		},
		defaultVariants: { variant: "default" },
	},
);
export function Badge({
	className,
	variant = "default",
	...props
}: ComponentPropsWithoutRef<"span"> & VariantProps<typeof badgeVariants>) {
	return <span data-slot="badge" data-variant={variant} className={badgeVariants({ variant, className })} {...props} />;
}
