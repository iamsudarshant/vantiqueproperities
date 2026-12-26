import { CircleNotch } from "@/components/icons";

/** Decorative loading spinner (static under reduced motion). Pair it with a text label. */
export function Spinner({ size = 16, className = "" }: { size?: number; className?: string }) {
  return <CircleNotch size={size} className={`animate-spin motion-reduce:animate-none ${className}`} aria-hidden />;
}
