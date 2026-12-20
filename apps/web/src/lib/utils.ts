/**
 * `cn()` — the one class-composition utility (clsx + tailwind-merge).
 * Tailwind-merge resolves conflicting utilities by keeping the last one,
 * so conditional class strings never need template-literal ternaries.
 */

import { clsx, type ClassValue } from "clsx";
import { twMerge } from "tailwind-merge";

export function cn(...inputs: ClassValue[]): string {
  return twMerge(clsx(inputs));
}
