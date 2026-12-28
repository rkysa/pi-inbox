import type { Theme } from "@earendil-works/pi-coding-agent";
import { truncateToWidth, visibleWidth } from "@earendil-works/pi-tui";

const HEIGHT_RATIO = 0.8;
const MAX_BODY_ROWS = 30;
const FRAME_ROWS = 3;
const FRAME_COLUMNS = 4;
const NARROWEST_FRAME = 12;

export const overlay = { overlay: true, overlayOptions: { anchor: "center", width: "84%", maxHeight: "80%", margin: 1 } } as const;

export const bodyRows = (terminalRows: number): number =>
  Math.max(2, Math.min(MAX_BODY_ROWS, Math.floor(terminalRows * HEIGHT_RATIO) - FRAME_ROWS));

export const bodyColumns = (width: number): number => Math.max(1, width - FRAME_COLUMNS);

export interface KeyHint {
  key: string;
  action: string;
}

export interface FrameContent {
  title: string;
  body: string[];
  hints: KeyHint[];
}

export function frame(theme: Theme, width: number, { title, body, hints }: FrameContent): string[] {
  if (width < NARROWEST_FRAME) { return [title, ...body].map(line => truncateToWidth(line, width)); }
  const border = (text: string) => theme.fg("borderMuted", text);
  const row = (text: string) => border("│") + theme.bg("toolPendingBg", ` ${truncateToWidth(text, bodyColumns(width), "…", true)} `) + border("│");
  const heading = truncateToWidth(title, width - 6);
  const top = border("╭─ ") + theme.fg("accent", theme.bold(heading)) + border(` ${"─".repeat(width - 5 - visibleWidth(heading))}╮`);
  const footer = hints.map(({ key, action }) => theme.fg("accent", key) + theme.fg("muted", ` ${action}`)).join(theme.fg("dim", " · "));
  return [top, ...body.map(row), row(footer), border(`╰${"─".repeat(width - 2)}╯`)];
}
