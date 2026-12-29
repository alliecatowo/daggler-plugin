export type SourceAnchor = {
  line: number;
  column?: number;
  endLine?: number;
  endColumn?: number;
};

export type YamlTextSelection = {
  text: string;
  line: number;
  column: number;
  endLine: number;
  endColumn: number;
  truncated: boolean;
};

type Line = { from: number; to: number; text: string };

export function anchorRange(
  anchor: SourceAnchor,
  getLine: (line: number) => Line | undefined,
) {
  const safeLine = Math.max(1, anchor.line);
  const line = getLine(safeLine);
  if (!line) return undefined;
  const safeCol = Math.max(1, anchor.column ?? 1);
  const from = Math.min(line.to, line.from + safeCol - 1);
  if (anchor.endLine && anchor.endColumn) {
    const end = getLine(Math.max(1, anchor.endLine));
    if (!end) return undefined;
    const to = Math.min(end.to, end.from + Math.max(1, anchor.endColumn) - 1);
    return { from, to: Math.max(from, to) };
  }
  if (!anchor.column) return { from, to: line.to };
  const token = line.text.slice(from - line.from).match(/^[^\s,\[\]{}:]+/)?.[0];
  return { from, to: Math.min(line.to, from + (token?.length || 1)) };
}

export function sourceAnchorRange(source: string, anchor: SourceAnchor) {
  const breaks = [...source.matchAll(/\r\n?|\n/g)];
  return anchorRange(anchor, (line) => {
    if (line < 1 || line > breaks.length + 1) return undefined;
    const previous = breaks[line - 2];
    const from = previous ? previous.index + previous[0].length : 0;
    const to = breaks[line - 1]?.index ?? source.length;
    return { from, to, text: source.slice(from, to) };
  });
}

export function sourceTextSelection(source: string, from: number, to: number) {
  if (from === to || (from === 0 && to === source.length)) return null;
  const breaks = [...source.matchAll(/\r\n?|\n/g)];
  function position(offset: number) {
    const index = breaks.findIndex(
      (lineBreak) => lineBreak.index + lineBreak[0].length > offset,
    );
    const line = index === -1 ? breaks.length : index;
    const previous = breaks[line - 1];
    const start = previous ? previous.index + previous[0].length : 0;
    return { line: line + 1, column: offset - start + 1 };
  }
  const start = position(from);
  const limit = breaks[start.line + 10]?.index ?? source.length;
  const end = Math.min(to, from + 1600, limit);
  const last = position(end);
  const text = source.slice(from, end);
  return text.trim()
    ? {
        text,
        ...start,
        endLine: last.line,
        endColumn: last.column,
        truncated: end < to,
      }
    : null;
}
