import { yamlLanguage } from "@codemirror/lang-yaml";
import { classHighlighter, highlightTree } from "@lezer/highlight";
import type { ReactNode } from "react";

export type HighlightSegment = {
  text: string;
  className?: string;
};

export function tokenizeYaml(source: string): HighlightSegment[] {
  if (!source) return [];
  const tree = yamlLanguage.parser.parse(source);
  const segments: HighlightSegment[] = [];
  let cursor = 0;

  highlightTree(tree, classHighlighter, (from, to, classes) => {
    if (from > cursor) {
      segments.push({ text: source.slice(cursor, from) });
    }
    if (to > from) {
      segments.push({
        text: source.slice(from, to),
        className: classes || undefined,
      });
    }
    cursor = to;
  });

  if (cursor < source.length) {
    segments.push({ text: source.slice(cursor) });
  }
  return segments;
}

function renderNode(
  text: string,
  className: string | undefined,
  key: string,
): ReactNode {
  return className ? (
    <span key={key} className={className}>
      {text}
    </span>
  ) : (
    text
  );
}

export function renderHighlightedYaml(
  source: string,
  anchorRange?: { from: number; to: number } | null,
): ReactNode[] {
  const segments = tokenizeYaml(source);
  if (!anchorRange) {
    return segments.map((segment, index) =>
      renderNode(segment.text, segment.className, `${index}`),
    );
  }

  const from = Math.max(0, Math.min(source.length, anchorRange.from));
  const to = Math.max(from, Math.min(source.length, anchorRange.to));
  const before: ReactNode[] = [];
  const inside: ReactNode[] = [];
  const after: ReactNode[] = [];
  let offset = 0;

  for (let i = 0; i < segments.length; i++) {
    const seg = segments[i]!;
    const segStart = offset;
    const segEnd = offset + seg.text.length;
    offset = segEnd;

    if (segEnd <= from) {
      before.push(renderNode(seg.text, seg.className, `${i}-pre`));
      continue;
    }
    if (segStart >= to) {
      after.push(renderNode(seg.text, seg.className, `${i}-post`));
      continue;
    }

    const preEnd = Math.max(0, from - segStart);
    const hitEnd = Math.min(seg.text.length, to - segStart);
    if (preEnd > 0) {
      before.push(
        renderNode(seg.text.slice(0, preEnd), seg.className, `${i}-pre`),
      );
    }
    if (hitEnd > preEnd) {
      inside.push(
        renderNode(seg.text.slice(preEnd, hitEnd), seg.className, `${i}-hit`),
      );
    }
    if (hitEnd < seg.text.length) {
      after.push(
        renderNode(seg.text.slice(hitEnd), seg.className, `${i}-post`),
      );
    }
  }

  return [
    ...before,
    <span key="source-anchor" className="source-anchor" tabIndex={-1}>
      {inside}
    </span>,
    ...after,
  ];
}
