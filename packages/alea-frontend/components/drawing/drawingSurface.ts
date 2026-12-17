import {
  Box,
  DrawingRecord,
  HIT_PAD,
  Placement,
  Point,
  boxContains,
  contentToLocal,
  hitStrokeWidth,
  naturalBox,
  pathFromStrokes,
  transformFor,
  visualBox,
} from './drawingGeometry';

const SVG_NS = 'http://www.w3.org/2000/svg';

interface StrokeNodes {
  g: SVGGElement;
  hit: SVGPathElement;
  ink: SVGPathElement;
}

export interface DrawingSurface {
  host: HTMLDivElement;
  svg: SVGSVGElement;
  live: SVGPathElement;
  groups: Map<string, StrokeNodes>;
  placements: Map<string, Placement>;
  visuals: Map<string, Box>;
}

export function createSurface(scroller: HTMLElement): DrawingSurface {
  const host = document.createElement('div');
  host.setAttribute('data-alea-drawing-overlay', 'true');
  host.setAttribute('aria-hidden', 'true');
  host.style.position = 'absolute';
  host.style.top = '0';
  host.style.left = '0';
  host.style.width = '0';
  host.style.height = '0';
  host.style.pointerEvents = 'none';

  const svg = document.createElementNS(SVG_NS, 'svg');
  svg.setAttribute('width', '1');
  svg.setAttribute('height', '1');
  svg.style.position = 'absolute';
  svg.style.top = '0';
  svg.style.left = '0';
  svg.style.overflow = 'visible';
  svg.style.pointerEvents = 'none';

  const live = document.createElementNS(SVG_NS, 'path');
  live.setAttribute('fill', 'none');
  live.setAttribute('stroke-linecap', 'round');
  live.setAttribute('stroke-linejoin', 'round');

  svg.appendChild(live);
  host.appendChild(svg);
  scroller.appendChild(host);

  return { host, svg, live, groups: new Map(), placements: new Map(), visuals: new Map() };
}

export function attachSurface(surface: DrawingSurface, scroller: HTMLElement) {
  if (surface.host.parentElement !== scroller) scroller.appendChild(surface.host);
}

export function destroySurface(surface: DrawingSurface) {
  surface.host.remove();
  surface.groups.clear();
  surface.placements.clear();
  surface.visuals.clear();
}

function createStroke(surface: DrawingSurface): StrokeNodes {
  const g = document.createElementNS(SVG_NS, 'g');
  const hit = document.createElementNS(SVG_NS, 'path');
  hit.setAttribute('fill', 'none');
  hit.setAttribute('stroke', 'transparent');
  hit.setAttribute('stroke-linecap', 'round');
  hit.setAttribute('stroke-linejoin', 'round');
  const ink = document.createElementNS(SVG_NS, 'path');
  ink.setAttribute('fill', 'none');
  ink.setAttribute('stroke-linecap', 'round');
  ink.setAttribute('stroke-linejoin', 'round');
  g.appendChild(hit);
  g.appendChild(ink);
  surface.svg.appendChild(g);
  return { g, hit, ink };
}

export function syncGroups(surface: DrawingSurface, records: DrawingRecord[]) {
  const alive = new Set(records.map((r) => r.id));
  for (const [id, nodes] of Array.from(surface.groups.entries())) {
    if (!alive.has(id)) {
      nodes.g.remove();
      surface.groups.delete(id);
      surface.placements.delete(id);
      surface.visuals.delete(id);
    }
  }
  for (const record of records) {
    let nodes = surface.groups.get(record.id);
    if (!nodes) {
      nodes = createStroke(surface);
      surface.groups.set(record.id, nodes);
    }
    const d = pathFromStrokes(record.strokes);
    if (nodes.ink.getAttribute('d') !== d) {
      nodes.ink.setAttribute('d', d);
      nodes.hit.setAttribute('d', d);
    }
  }
}

export function placeGroup(surface: DrawingSurface, record: DrawingRecord, origin: Point) {
  const nodes = surface.groups.get(record.id);
  if (!nodes) return;
  const nat = naturalBox(record.strokes, record.thickness);
  const placement = transformFor(origin, record.box, nat);
  nodes.g.setAttribute('transform', placement.attr);
  nodes.ink.setAttribute('stroke', record.color);
  nodes.ink.setAttribute('stroke-width', String(record.thickness));
  nodes.hit.setAttribute(
    'stroke-width',
    String(hitStrokeWidth(record.thickness, placement.sx, placement.sy))
  );
  surface.placements.set(record.id, placement);
  surface.visuals.set(
    record.id,
    visualBox(origin, record.box, record.thickness, placement.sx, placement.sy)
  );
}

export function hideGroup(surface: DrawingSurface, id: string) {
  const nodes = surface.groups.get(id);
  if (!nodes) return;
  nodes.g.setAttribute('transform', 'translate(-100000 -100000)');
  surface.placements.delete(id);
  surface.visuals.delete(id);
}

export function setLivePath(surface: DrawingSurface, d: string, color: string, thickness: number) {
  surface.live.setAttribute('d', d);
  surface.live.setAttribute('stroke', color);
  surface.live.setAttribute('stroke-width', String(thickness));
}

export function clearLivePath(surface: DrawingSurface) {
  surface.live.removeAttribute('d');
}

export function hitAtContentPoint(
  surface: DrawingSurface,
  records: DrawingRecord[],
  contentX: number,
  contentY: number
): DrawingRecord | null {
  for (let i = records.length - 1; i >= 0; i--) {
    const record = records[i];
    const visual = surface.visuals.get(record.id);
    const placement = surface.placements.get(record.id);
    const nodes = surface.groups.get(record.id);
    if (!visual || !placement || !nodes) continue;
    if (!boxContains(visual, contentX, contentY, HIT_PAD)) continue;
    const local = contentToLocal(contentX, contentY, placement);
    if (nodes.hit.isPointInStroke(new DOMPoint(local.x, local.y))) return record;
  }
  return null;
}

export function visualOf(surface: DrawingSurface, id: string): Box | undefined {
  return surface.visuals.get(id);
}
