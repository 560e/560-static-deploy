import { Slot } from "@radix-ui/react-slot";
import { cva, type VariantProps } from "class-variance-authority";
import type { ComponentProps } from "react";

const buttonVariants = cva("button select-none", {
  variants: {
    variant: { primary: "primary", secondary: "secondary", ghost: "ghost", destructive: "danger-button" },
    size: { default: null, compact: "compact" },
  },
  defaultVariants: { variant: "secondary", size: "default" },
});

type ButtonProps = ComponentProps<"button"> & VariantProps<typeof buttonVariants> & { asChild?: boolean };

export function Button({ asChild, className, variant, size, type, ...props }: ButtonProps) {
  const Element = asChild ? Slot : "button";
  return <Element data-slot="button" className={buttonVariants({ variant, size, className })} type={asChild ? undefined : type ?? "button"} {...props} />;
}
