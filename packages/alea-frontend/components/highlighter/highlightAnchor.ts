export interface FragmentContext {
  fragmentUri: string;
  fragmentKind: string;
}
export interface HighlightAnchor {
  id: string;
  fragmentUri: string;
  fragmentKind: string;
  startOffset: number;
  endOffset: number;
  exact: string;
  color: string;
}
export const HIGHLIGHT_COLORS: Record<string, string> = {
  yellow: '#F5DE89',
  blue: '#87D2F5',
  green: '#90EFAE',
  red: '#EE8A92',
  black: '#000000',
};
export const UNDERLINE_COLOR = 'black';
export const COLOR_LABELS: Record<string, string> = {
  yellow: 'Key Points',
  blue: 'Definitions',
  green: 'Examples',
  red: 'Questions',
  black: 'Interesting',
};
export function highlightBucket(color: string): string {
  return `alea-hl-${color}`;
}
const STORAGE_KEY = 'alea_experimental_highlights';
export function nearestFragment(node: Node | null): HTMLElement | null {
  let current: Node | null = node?.nodeType === Node.TEXT_NODE ? node.parentNode : node;
  while (current) {
    const el = current as HTMLElement;
    if (el.getAttribute?.('fragment-uri')) return el;
    current = current.parentNode;
  }
  return null;
}
export function getFragmentChain(node: Node | null): FragmentContext[] {
  const chain: FragmentContext[] = [];
  let current: Node | null = node?.nodeType === Node.TEXT_NODE ? node.parentNode : node;
  while (current) {
    const el = current as HTMLElement;
    const fragmentUri = el.getAttribute?.('fragment-uri');
    if (fragmentUri) {
      chain.push({ fragmentUri, fragmentKind: el.getAttribute('fragment-kind') || '' });
    }
    current = current.parentNode;
  }
  return chain;
}
const NON_CONTENT_SELECTOR =
  'svg,button,[role="button"],input,textarea,select,[data-alea-highlighter-ui]';
function contentWalker(root: HTMLElement): TreeWalker {
  return document.createTreeWalker(root, NodeFilter.SHOW_TEXT, {
    acceptNode(node: Node) {
      const parent = (node as Text).parentElement;
      if (!parent) return NodeFilter.FILTER_REJECT;
      return parent.closest(NON_CONTENT_SELECTOR)
        ? NodeFilter.FILTER_REJECT
        : NodeFilter.FILTER_ACCEPT;
    },
  });
}
function offsetInFragment(root: HTMLElement, node: Node, offset: number): number {
  const walker = contentWalker(root);
  let total = 0;
  while (walker.nextNode()) {
    if (walker.currentNode === node) return total + offset;
    total += walker.currentNode.textContent?.length ?? 0;
  }
  return -1;
}
function locateOffset(
  root: HTMLElement,
  target: number
): {
  node: Node;
  offset: number;
} | null {
  const walker = contentWalker(root);
  let total = 0;
  while (walker.nextNode()) {
    const len = walker.currentNode.textContent?.length ?? 0;
    if (total + len >= target) return { node: walker.currentNode, offset: target - total };
    total += len;
  }
  return null;
}
function contentLength(root: HTMLElement): number {
  const walker = contentWalker(root);
  let total = 0;
  while (walker.nextNode()) total += walker.currentNode.textContent?.length ?? 0;
  return total;
}
export function createAnchor(range: Range, color: string, id: string): HighlightAnchor | null {
  const fragment = nearestFragment(range.startContainer);
  if (!fragment) return null;
  const startOffset = offsetInFragment(fragment, range.startContainer, range.startOffset);
  if (startOffset < 0) return null;
  let endOffset = offsetInFragment(fragment, range.endContainer, range.endOffset);
  let clamped = false;
  if (endOffset < 0) {
    endOffset = contentLength(fragment);
    clamped = true;
  }
  const lo = Math.min(startOffset, endOffset);
  const hi = Math.max(startOffset, endOffset);
  if (hi - lo < 1) return null;
  const exact = clamped
    ? rangeFromOffsets(fragment.getAttribute('fragment-uri') || '', lo, hi)?.toString() ?? ''
    : range.toString();
  if (!exact) return null;
  return {
    id,
    fragmentUri: fragment.getAttribute('fragment-uri') || '',
    fragmentKind: fragment.getAttribute('fragment-kind') || '',
    startOffset: lo,
    endOffset: hi,
    exact,
    color,
  };
}
export function findFragmentElement(fragmentUri: string): HTMLElement | undefined {
  return Array.from(document.querySelectorAll('[fragment-uri]')).find(
    (el) => el.getAttribute('fragment-uri') === fragmentUri
  ) as HTMLElement | undefined;
}
export function offsetAtPoint(
  x: number,
  y: number
): {
  fragmentUri: string;
  offset: number;
} | null {
  let node: Node | null = null;
  let nodeOffset = 0;
  const doc = document as Document & {
    caretPositionFromPoint?: (
      x: number,
      y: number
    ) => {
      offsetNode: Node;
      offset: number;
    } | null;
  };
  if (typeof doc.caretPositionFromPoint === 'function') {
    const pos = doc.caretPositionFromPoint(x, y);
    if (pos) {
      node = pos.offsetNode;
      nodeOffset = pos.offset;
    }
  } else if (typeof document.caretRangeFromPoint === 'function') {
    const range = document.caretRangeFromPoint(x, y);
    if (range) {
      node = range.startContainer;
      nodeOffset = range.startOffset;
    }
  }
  if (!node) return null;
  const fragment = nearestFragment(node);
  if (!fragment) return null;
  const offset = offsetInFragment(fragment, node, nodeOffset);
  if (offset < 0) return null;
  return { fragmentUri: fragment.getAttribute('fragment-uri') || '', offset };
}
export function offsetAtPointInFragment(x: number, y: number, fragmentUri: string): number | null {
  const fragment = findFragmentElement(fragmentUri);
  if (!fragment) return null;
  let node: Node | null = null;
  let nodeOffset = 0;
  const doc = document as Document & {
    caretPositionFromPoint?: (
      x: number,
      y: number
    ) => {
      offsetNode: Node;
      offset: number;
    } | null;
  };
  if (typeof doc.caretPositionFromPoint === 'function') {
    const pos = doc.caretPositionFromPoint(x, y);
    if (pos) {
      node = pos.offsetNode;
      nodeOffset = pos.offset;
    }
  } else if (typeof document.caretRangeFromPoint === 'function') {
    const range = document.caretRangeFromPoint(x, y);
    if (range) {
      node = range.startContainer;
      nodeOffset = range.startOffset;
    }
  }
  if (!node || !fragment.contains(node)) return null;
  const offset = offsetInFragment(fragment, node, nodeOffset);
  return offset < 0 ? null : offset;
}
export function highlightAtPoint(
  x: number,
  y: number,
  highlights: HighlightAnchor[]
): HighlightAnchor | null {
  let best: HighlightAnchor | null = null;
  for (const anchor of highlights) {
    const range = resolveAnchor(anchor);
    if (!range) continue;
    const inside = Array.from(range.getClientRects()).some(
      (r) => x >= r.left && x <= r.right && y >= r.top && y <= r.bottom
    );
    if (!inside) continue;
    const span = anchor.endOffset - anchor.startOffset;
    if (!best || span < best.endOffset - best.startOffset) best = anchor;
  }
  return best;
}
export function textForRange(anchor: HighlightAnchor): string | null {
  const range = rangeFromOffsets(anchor.fragmentUri, anchor.startOffset, anchor.endOffset);
  return range ? range.toString() : null;
}
export function rangeFromOffsets(
  fragmentUri: string,
  startOffset: number,
  endOffset: number
): Range | null {
  const fragment = findFragmentElement(fragmentUri);
  if (!fragment) return null;
  const start = locateOffset(fragment, Math.min(startOffset, endOffset));
  const end = locateOffset(fragment, Math.max(startOffset, endOffset));
  if (!start || !end) return null;
  const range = document.createRange();
  try {
    range.setStart(start.node, start.offset);
    range.setEnd(end.node, end.offset);
  } catch {
    return null;
  }
  return range;
}
export function resolveAnchor(anchor: HighlightAnchor): Range | null {
  const fragment = Array.from(document.querySelectorAll('[fragment-uri]')).find(
    (el) => el.getAttribute('fragment-uri') === anchor.fragmentUri
  ) as HTMLElement | undefined;
  if (!fragment) return null;
  const start = locateOffset(fragment, anchor.startOffset);
  const end = locateOffset(fragment, anchor.endOffset);
  if (!start || !end) return null;
  const range = document.createRange();
  try {
    range.setStart(start.node, start.offset);
    range.setEnd(end.node, end.offset);
  } catch {
    return null;
  }
  if (range.toString() !== anchor.exact) return null;
  return range;
}
export function sourceUrlFromFragmentUri(fragmentUri: string): string | null {
  try {
    const url = new URL(fragmentUri);
    const archive = url.searchParams.get('a');
    const path = url.searchParams.get('p');
    const doc = url.searchParams.get('d');
    const lang = url.searchParams.get('l') || 'en';
    if (!archive || !doc) return null;
    const dir = path ? `${path}/` : '';
    return `https://gl.mathhub.info/${archive}/-/blob/main/source/${dir}${doc}.${lang}.tex?ref_type=heads`;
  } catch {
    return null;
  }
}
export function loadHighlights(): HighlightAnchor[] {
  try {
    return JSON.parse(localStorage.getItem(STORAGE_KEY) || '[]');
  } catch {
    return [];
  }
}
export function saveHighlights(highlights: HighlightAnchor[]) {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(highlights));
  } catch (e) {
    console.error('Could not persist highlights', e);
  }
}
