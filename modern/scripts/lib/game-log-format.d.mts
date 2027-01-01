export type LogLine = {
  source: "game" | "ui";
  at: string;
  id: number | null;
  roomId: number | null;
  gameId: number | null;
  type?: string;
  screen?: string;
  controlId?: string;
  actionId?: string | null;
  payload?: Record<string, unknown>;
};

export function gameEventLine(row: Record<string, unknown>): LogLine;
export function uiEventLine(row: Record<string, unknown>): LogLine;
export function sortLines(lines: LogLine[]): LogLine[];
export function buildGameLogLines(input: {
  gameRows?: Array<Record<string, unknown>>;
  uiRows?: Array<Record<string, unknown>>;
  uiError?: string | null;
}): { lines: LogLine[]; uiError: string | null };
export function renderJsonl(lines: LogLine[]): string;
