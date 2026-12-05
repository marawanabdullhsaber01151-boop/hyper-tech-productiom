import type { ComponentProps } from "preact";

/** أيقونة «؟» داخل دايرة (نفس مقاسات أيقونات Lucide: 24×24، خط 2). مكتوبة محليًا عشان مانعتمدش على اسم أيقونة بيتغيّر بين الإصدارات. */
export function HelpGlyph({ size = 24, strokeWidth = 2, class: cls, ...rest }: { size?: number | string; strokeWidth?: number | string; class?: string } & Omit<ComponentProps<"svg">, "size" | "class">) {
  return (
    <svg xmlns="http://www.w3.org/2000/svg" width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width={strokeWidth} stroke-linecap="round" stroke-linejoin="round" class={cls} {...rest}>
      <circle cx="12" cy="12" r="10" />
      <path d="M9.09 9a3 3 0 0 1 5.83 1c0 2-3 3-3 3" />
      <path d="M12 17h.01" />
    </svg>
  );
}
