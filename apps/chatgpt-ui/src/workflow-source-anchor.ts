export type SourceAnchor = {
  line: number;
  column?: number;
  endLine?: number;
  endColumn?: number;
};

export type YamlTextSelection = {
  text: string;
  line: number;
  endLine: number;
  truncated: boolean;
};

type Line = { from: number; to: number; text: string };

export function anchorRange(
  anchor: SourceAnchor,
  getLine: (line: number) => Line | undefined,
) {
  const line = getLine(anchor.line);
  if (!line) return undefined;
  const from = Math.min(line.to, line.from + (anchor.column ?? 1) - 1);
  if (anchor.endLine && anchor.endColumn) {
    const end = getLine(anchor.endLine);
    if (!end) return undefined;
    const to = Math.min(end.to, end.from + anchor.endColumn - 1);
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
