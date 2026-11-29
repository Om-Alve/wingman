import { cn } from "../../ui/cn";

interface FigureProps {
  value: string;
  unit: string;
  /** One whole sentence that says what the number measures. */
  label: string;
  size?: "xl" | "lg";
  className?: string;
}

/** A measured number as a mono figure, its unit set small, with its sentence under it. */
export function Figure({ value, unit, label, size = "lg", className }: FigureProps) {
  return (
    <div className={className}>
      <p
        className={cn(
          "font-mono font-medium leading-[0.85] text-ink tabular-nums",
          size === "xl"
            ? "text-[clamp(5rem,14vw,13rem)] tracking-[-0.06em]"
            : "text-6xl tracking-[-0.05em] md:text-7xl",
        )}
      >
        {value}
        <span className="ml-[0.08em] text-[0.4em] font-normal tracking-normal text-ink-3">
          {unit}
        </span>
      </p>
      <p
        className={cn(
          "max-w-[34ch] leading-snug text-ink-2",
          size === "xl" ? "mt-6 text-xl text-ink md:text-2xl" : "mt-4 text-lg",
        )}
      >
        {label}
      </p>
    </div>
  );
}
