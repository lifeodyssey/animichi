/**
 * Washi v4 primitives barrel — the one import surface for the
 * `@base-ui/react` 1.10-based primitive layer (ADR-0012). Consumers import
 * from `@/components/ui` (or the sibling-relative path); never reach into
 * individual files so the module can reorganise underneath.
 *
 * Side-effect import of the component-scoped stylesheet: keyframes and the
 * gallery forced-focus helper live there, and they must travel with the
 * primitives wherever they are rendered (app or Storybook).
 */

import "./ui.css";

export { Button } from "./Button";
export type { ButtonProps, ButtonVariant } from "./Button";
export { TextInput, TextArea } from "./Field";
export type { TextInputProps, TextAreaProps } from "./Field";
export { Badge, Chip } from "./Badge";
export type { BadgeProps, BadgeTone, ChipProps } from "./Badge";
export { Surface } from "./Surface";
export type { SurfaceProps, SurfaceVariant } from "./Surface";
export { Dialog, DialogTrigger, DialogClose } from "./Dialog";
export type { DialogProps, DialogTriggerProps, DialogCloseProps } from "./Dialog";
export { UndoBanner, UNDO_WINDOW_MS } from "./UndoBanner";
export type { UndoBannerProps } from "./UndoBanner";
export { StateNotice } from "./StateNotice";
export type { StateNoticeProps } from "./StateNotice";
