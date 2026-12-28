import type { Root as Markdown, Text as MarkdownText } from 'mdast';
import { decodeString } from 'micromark-util-decode-string';
import type { Root as Text } from 'nlcst';
import type { Node, Point } from 'unist';
import { visit } from 'unist-util-visit';
import type { VFile as VFileClass } from 'vfile';
import { location } from 'vfile-location';

type VFile = InstanceType<typeof VFileClass>;

// remark-retext counts decoded characters from the start of each text node.
// Keep the original offsets per file so concurrent checks stay independent.
const offsets = new WeakMap<VFile, Map<number, number>>();

export function recordMarkdownOffsets() {
  return (tree: Markdown, file: VFile) => {
    const source = String(file);
    if (!source.includes('&')) return;

    const positions = new Map<number, number>();
    visit(tree, 'text', (node: MarkdownText) => {
      const start = node.position?.start.offset;
      const end = node.position?.end.offset;
      if (start === undefined || end === undefined) return;
      const raw = source.slice(start, end);
      if (!raw.includes('&') || raw === node.value) return;

      // Skip text rewritten by other plugins or with stripped indentation.
      if (decodeString(raw) !== node.value) return;
      const tokens = /\\.|&[#a-z0-9]+;/gi;
      let offset = start;
      let match = tokens.exec(raw);
      for (let i = 0; i < raw.length; i++) {
        if (match && i === match.index) {
          const decoded = decodeString(match[0]);
          i += match[0].length - decoded.length;
          match = tokens.exec(raw);
        }
        offset++;
        positions.set(offset, start + i + 1);
      }
    });
    if (positions.size) offsets.set(file, positions);
  };
}

export function restoreMarkdownPositions() {
  return (tree: Text, file: VFile) => {
    const positions = offsets.get(file);
    if (!positions) return;
    const source = location(file);
    const restore = (point: Point) =>
      point.offset === undefined
        ? point
        : (source.toPoint(positions.get(point.offset)) ?? point);

    visit(tree, (node: Node) => {
      if (!node.position) return;
      const { start, end } = node.position;
      node.position = { start: restore(start), end: restore(end) };
    });
  };
}
