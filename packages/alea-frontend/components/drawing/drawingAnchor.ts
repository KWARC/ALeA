import { nearestFragment } from '../highlighter/highlightAnchor';
import { Box, DrawingRecord, Point } from './drawingGeometry';

export interface AnchorPick {
  el: HTMLElement;
  fragmentUri: string;
  fragmentKind: string;
  fragmentIndex: number;
  origin: Point;
  width: number;
}

interface DrawingStore {
  v: number;
  docs: Record<string, DrawingRecord[]>;
}

const STORE_VERSION = 2;
const STORAGE_KEY = 'alea_experimental_drawings';
const ANCHOR_MAX_DISTANCE = 220;

export function findDrawingScroller(): HTMLElement | null {
  const fragment = document.querySelector('[fragment-uri]');
  if (!fragment) return null;
  let el: HTMLElement | null = fragment.parentElement;
  while (el && el !== document.body) {
    const style = getComputedStyle(el);
    const scrolls =
      (style.overflowY === 'auto' || style.overflowY === 'scroll') &&
      el.scrollHeight > el.clientHeight + 4;
    if (scrolls && style.position !== 'static') return el;
    el = el.parentElement;
  }
  return null;
}

export function contentOffsets(scroller: HTMLElement): Point {
  const box = scroller.getBoundingClientRect();
  return { x: scroller.scrollLeft - box.left, y: scroller.scrollTop - box.top };
}

export function viewportToContent(scroller: HTMLElement, clientX: number, clientY: number): Point {
  const d = contentOffsets(scroller);
  return { x: clientX + d.x, y: clientY + d.y };
}

export function fragmentOccurrenceIndex(scroller: HTMLElement, el: HTMLElement): number {
  const uri = el.getAttribute('fragment-uri');
  if (!uri) return 0;
  const all = Array.from(scroller.querySelectorAll('[fragment-uri]')).filter(
    (n) => n.getAttribute('fragment-uri') === uri
  );
  const idx = all.indexOf(el);
  return idx < 0 ? 0 : idx;
}

function pickFromElement(scroller: HTMLElement, el: HTMLElement): AnchorPick | null {
  const uri = el.getAttribute('fragment-uri');
  if (!uri) return null;
  const d = contentOffsets(scroller);
  const rect = el.getBoundingClientRect();
  if (rect.width <= 0 || rect.height <= 0) return null;
  return {
    el,
    fragmentUri: uri,
    fragmentKind: el.getAttribute('fragment-kind') || '',
    fragmentIndex: fragmentOccurrenceIndex(scroller, el),
    origin: { x: rect.left + d.x, y: rect.top + d.y },
    width: rect.width,
  };
}

export function chooseAnchor(
  scroller: HTMLElement,
  contentX: number,
  contentY: number
): AnchorPick | null {
  const d = contentOffsets(scroller);
  const clientX = contentX - d.x;
  const clientY = contentY - d.y;
  const stack = document.elementsFromPoint(clientX, clientY);
  for (const node of stack) {
    if (!scroller.contains(node)) continue;
    const fragment = nearestFragment(node);
    if (fragment) {
      const pick = pickFromElement(scroller, fragment);
      if (pick) return pick;
    }
  }
  let best: AnchorPick | null = null;
  let bestDistance = ANCHOR_MAX_DISTANCE;
  const candidates = Array.from(scroller.querySelectorAll('[fragment-uri]')) as HTMLElement[];
  for (const el of candidates) {
    const rect = el.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) continue;
    const dx = Math.max(rect.left - clientX, 0, clientX - rect.right);
    const dy = Math.max(rect.top - clientY, 0, clientY - rect.bottom);
    const distance = Math.hypot(dx, dy);
    if (distance > bestDistance) continue;
    const pick = pickFromElement(scroller, el);
    if (!pick) continue;
    if (!best || rect.height < best.el.getBoundingClientRect().height) {
      best = pick;
      bestDistance = distance;
    }
  }
  return best;
}

export function resolveAnchor(scroller: HTMLElement, record: DrawingRecord): AnchorPick | null {
  const matches = (Array.from(scroller.querySelectorAll('[fragment-uri]')) as HTMLElement[]).filter(
    (el) => el.getAttribute('fragment-uri') === record.fragmentUri
  );
  if (!matches.length) return null;
  const el = matches[Math.min(record.fragmentIndex, matches.length - 1)];
  return pickFromElement(scroller, el);
}

export function documentKeyFromFragmentUri(fragmentUri: string): string | null {
  try {
    const url = new URL(fragmentUri);
    const archive = url.searchParams.get('a');
    const path = url.searchParams.get('p') || '';
    const doc = url.searchParams.get('d');
    if (!archive || !doc) return null;
    return `${archive}|${path}|${doc}`;
  } catch {
    return null;
  }
}

export function documentKeyForScroller(scroller: HTMLElement): string | null {
  const first = scroller.querySelector('[fragment-uri]');
  if (!first) return null;
  return documentKeyFromFragmentUri(first.getAttribute('fragment-uri') || '');
}

function readStore(): DrawingStore {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return { v: STORE_VERSION, docs: {} };
    const parsed = JSON.parse(raw);
    const version = parsed && parsed.v;
    if (
      !parsed ||
      (version !== 1 && version !== STORE_VERSION) ||
      typeof parsed.docs !== 'object'
    ) {
      return { v: STORE_VERSION, docs: {} };
    }
    return parsed as DrawingStore;
  } catch {
    return { v: STORE_VERSION, docs: {} };
  }
}

function migrate(record: unknown): unknown {
  const r = record as DrawingRecord & { pts?: number[] };
  if (!r || Array.isArray(r.strokes) || !Array.isArray(r.pts)) return record;
  const { pts, ...rest } = r;
  return { ...rest, strokes: [pts] };
}

function isStroke(pts: unknown): boolean {
  return (
    Array.isArray(pts) &&
    pts.length >= 2 &&
    pts.every((n) => typeof n === 'number' && Number.isFinite(n))
  );
}

function isValid(record: unknown): record is DrawingRecord {
  const r = record as DrawingRecord;
  return (
    !!r &&
    typeof r.id === 'string' &&
    typeof r.fragmentUri === 'string' &&
    Array.isArray(r.strokes) &&
    r.strokes.length > 0 &&
    r.strokes.every(isStroke) &&
    !!r.box &&
    Number.isFinite(r.box.x) &&
    Number.isFinite(r.box.y) &&
    r.box.w > 0 &&
    r.box.h > 0 &&
    typeof r.color === 'string' &&
    Number.isFinite(r.thickness)
  );
}

export function loadDrawings(documentKey: string): DrawingRecord[] {
  const store = readStore();
  const bucket = store.docs[documentKey];
  return Array.isArray(bucket) ? bucket.map(migrate).filter(isValid) : [];
}

export function saveDrawings(
  documentKey: string,
  records: DrawingRecord[]
): 'ok' | 'quota' | 'error' {
  const store = readStore();
  store.v = STORE_VERSION;
  store.docs[documentKey] = records;
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(store));
    return 'ok';
  } catch (e) {
    const quota =
      e instanceof DOMException &&
      (e.name === 'QuotaExceededError' || e.name === 'NS_ERROR_DOM_QUOTA_REACHED');
    return quota ? 'quota' : 'error';
  }
}

export function boxToContent(origin: Point, box: Box): Box {
  return { x: origin.x + box.x, y: origin.y + box.y, w: box.w, h: box.h };
}
