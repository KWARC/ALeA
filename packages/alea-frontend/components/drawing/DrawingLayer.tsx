import CallSplitIcon from '@mui/icons-material/CallSplit';
import MergeTypeIcon from '@mui/icons-material/MergeType';
import DeleteOutlineIcon from '@mui/icons-material/DeleteOutline';
import { Box, IconButton, Paper, Snackbar, Tooltip } from '@mui/material';
import { PointerEvent as ReactPointerEvent, useCallback, useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { HIGHLIGHT_COLORS } from '../highlighter/highlightAnchor';
import { DrawingToolbar } from './DrawingToolbar';
import { useAnnotationsEnabled, useToolbarDock } from '../annotations/annotationMode';
import { annotationIconSx, annotationPaperSx } from '../annotations/annotationTheme';
import {
  chooseAnchor,
  documentKeyForScroller,
  findDrawingScroller,
  loadDrawings,
  resolveAnchor,
  saveDrawings,
  viewportToContent,
} from './drawingAnchor';
import {
  Box as GBox,
  DrawingRecord,
  DrawingTool,
  Point,
  ResizeHandle,
  GROUP_WINDOW_MS,
  boxFromPlacement,
  boxGap,
  contentToNatural,
  farEnough,
  flattenPoints,
  groupGapFor,
  liveDraw,
  liveExtend,
  naturalBox,
  resizeBox,
  round1,
  simplifyPoints,
  transformFor,
} from './drawingGeometry';
import {
  DrawingSurface,
  attachSurface,
  clearLivePath,
  createSurface,
  destroySurface,
  hideGroup,
  hitAtContentPoint,
  placeGroup,
  setLivePath,
  syncGroups,
  visualOf,
} from './drawingSurface';

type Gesture =
  | { kind: 'draw'; pointerId: number; pts: Point[]; prefix: string }
  | {
      kind: 'move';
      pointerId: number;
      start: Point;
      items: Array<{ id: string; box: GBox }>;
      undoEntry: UndoEntry;
      moved: boolean;
    }
  | {
      kind: 'resize';
      pointerId: number;
      id: string;
      handle: ResizeHandle;
      start: Point;
      box: GBox;
      undoEntry: UndoEntry;
      moved: boolean;
    };

type UndoEntry =
  | { kind: 'add'; id: string }
  | { kind: 'restore'; record: DrawingRecord }
  | { kind: 'restoreMany'; records: DrawingRecord[] }
  | { kind: 'merge'; records: DrawingRecord[]; id: string }
  | { kind: 'split'; record: DrawingRecord; ids: string[] }
  | { kind: 'remove'; records: DrawingRecord[] }
  | { kind: 'geometry'; id: string; box: GBox };

const HANDLES: ResizeHandle[] = ['tl', 't', 'tr', 'r', 'br', 'b', 'bl', 'l'];
const HANDLE_OUT = 7;
const UNDO_LIMIT = 20;

function newId(): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return crypto.randomUUID();
  }
  return `d${Date.now().toString(36)}${Math.floor(Math.random() * 1e9).toString(36)}`;
}

function capturePointer(target: Element, pointerId: number) {
  try {
    target.setPointerCapture(pointerId);
  } catch {
    return;
  }
}

function handleCursor(handle: ResizeHandle): string {
  if (handle === 'tl' || handle === 'br') return 'nwse-resize';
  if (handle === 'tr' || handle === 'bl') return 'nesw-resize';
  if (handle === 't' || handle === 'b') return 'ns-resize';
  return 'ew-resize';
}

function unionBox(boxes: GBox[]): GBox | null {
  if (!boxes.length) return null;
  let left = boxes[0].x;
  let top = boxes[0].y;
  let right = boxes[0].x + boxes[0].w;
  let bottom = boxes[0].y + boxes[0].h;
  for (const b of boxes) {
    if (b.x < left) left = b.x;
    if (b.y < top) top = b.y;
    if (b.x + b.w > right) right = b.x + b.w;
    if (b.y + b.h > bottom) bottom = b.y + b.h;
  }
  return { x: left, y: top, w: right - left, h: bottom - top };
}

function handleOutward(handle: ResizeHandle): Point {
  const x = handle.includes('l') ? -HANDLE_OUT : handle.includes('r') ? HANDLE_OUT : 0;
  const y = handle.startsWith('t') ? -HANDLE_OUT : handle.startsWith('b') ? HANDLE_OUT : 0;
  return { x, y };
}

function handlePosition(box: GBox, handle: ResizeHandle): Point {
  const midX = box.x + box.w / 2;
  const midY = box.y + box.h / 2;
  const right = box.x + box.w;
  const bottom = box.y + box.h;
  if (handle === 'tl') return { x: box.x, y: box.y };
  if (handle === 't') return { x: midX, y: box.y };
  if (handle === 'tr') return { x: right, y: box.y };
  if (handle === 'r') return { x: right, y: midY };
  if (handle === 'br') return { x: right, y: bottom };
  if (handle === 'b') return { x: midX, y: bottom };
  if (handle === 'bl') return { x: box.x, y: bottom };
  return { x: box.x, y: midY };
}

export function DrawingLayer() {
  const [mounted, setMounted] = useState(false);
  const [tool, setTool] = useState<DrawingTool>('off');
  const [color, setColor] = useState<string>(HIGHLIGHT_COLORS.black);
  const [thickness, setThickness] = useState(2);
  const [records, setRecords] = useState<DrawingRecord[]>([]);
  const annotationsEnabled = useAnnotationsEnabled();
  const dock = useToolbarDock();
  const [selectedIds, setSelectedIds] = useState<string[]>([]);
  const [additive, setAdditive] = useState(false);
  const [scroller, setScroller] = useState<HTMLElement | null>(null);
  const [documentKey, setDocumentKey] = useState<string | null>(null);
  const [revision, setRevision] = useState(0);
  const [chrome, setChrome] = useState<GBox | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [hostEl, setHostEl] = useState<HTMLDivElement | null>(null);

  const surfaceRef = useRef<DrawingSurface | null>(null);
  const gestureRef = useRef<Gesture | null>(null);
  const recordsRef = useRef<DrawingRecord[]>([]);
  const undoRef = useRef<UndoEntry[]>([]);
  const endGestureRef = useRef<(() => void) | null>(null);
  const toolRef = useRef<DrawingTool>('off');
  const colorRef = useRef(color);
  const thicknessRef = useRef(thickness);
  const selectedRef = useRef<string[]>([]);
  const additiveRef = useRef(false);
  const thicknessDragRef = useRef(false);

  useEffect(() => setMounted(true), []);
  useEffect(() => {
    recordsRef.current = records;
  }, [records]);
  useEffect(() => {
    toolRef.current = tool;
  }, [tool]);
  useEffect(() => {
    colorRef.current = color;
  }, [color]);
  useEffect(() => {
    thicknessRef.current = thickness;
  }, [thickness]);
  useEffect(() => {
    selectedRef.current = selectedIds;
  }, [selectedIds]);

  useEffect(() => {
    additiveRef.current = additive;
  }, [additive]);

  useEffect(() => {
    if (!mounted) return;
    const found = findDrawingScroller();
    setScroller((prev) => (prev === found ? prev : found));
    setDocumentKey(found ? documentKeyForScroller(found) : null);
  }, [mounted, revision]);

  useEffect(() => {
    if (!mounted) return;
    let frame = 0;
    const bump = () => {
      if (frame) return;
      frame = requestAnimationFrame(() => {
        frame = 0;
        if (!gestureRef.current) setRevision((r) => r + 1);
      });
    };
    const observer = new MutationObserver((entries) => {
      for (const entry of entries) {
        const target = entry.target as HTMLElement;
        if (target.closest && target.closest('[data-alea-drawing-overlay]')) continue;
        bump();
        return;
      }
    });
    observer.observe(document.body, { childList: true, subtree: true });
    const resize = new ResizeObserver(bump);
    if (scroller) resize.observe(scroller);
    window.addEventListener('resize', bump);
    const settle = window.setTimeout(bump, 1500);
    return () => {
      if (frame) cancelAnimationFrame(frame);
      observer.disconnect();
      resize.disconnect();
      window.removeEventListener('resize', bump);
      window.clearTimeout(settle);
    };
  }, [mounted, scroller]);

  useEffect(() => {
    undoRef.current = [];
    if (!documentKey) {
      setRecords([]);
      return;
    }
    setRecords(loadDrawings(documentKey));
    setSelectedIds([]);
  }, [documentKey]);

  useEffect(() => {
    if (!scroller) return;
    const surface = createSurface(scroller);
    surfaceRef.current = surface;
    setHostEl(surface.host);
    return () => {
      destroySurface(surface);
      surfaceRef.current = null;
      setHostEl(null);
    };
  }, [scroller]);

  const place = useCallback(() => {
    const surface = surfaceRef.current;
    if (!surface || !scroller) return;
    attachSurface(surface, scroller);
    syncGroups(surface, recordsRef.current);
    for (const record of recordsRef.current) {
      const anchor = resolveAnchor(scroller, record);
      if (!anchor) {
        hideGroup(surface, record.id);
        continue;
      }
      placeGroup(surface, record, anchor.origin);
    }
    const boxes = selectedRef.current.map((id) => visualOf(surface, id)).filter(Boolean) as GBox[];
    setChrome(unionBox(boxes));
  }, [scroller]);

  useEffect(() => {
    place();
  }, [hostEl, place, records, revision, selectedIds]);

  const persist = useCallback(
    (next: DrawingRecord[]) => {
      recordsRef.current = next;
      setRecords(next);
      if (!documentKey) return;
      const result = saveDrawings(documentKey, next);
      if (result === 'quota') setNotice('Storage is full. The drawing is on screen but not saved.');
      else if (result === 'error') setNotice('Could not save the drawing.');
    },
    [documentKey]
  );

  const pushUndo = useCallback((entry: UndoEntry) => {
    undoRef.current.push(entry);
    if (undoRef.current.length > UNDO_LIMIT) undoRef.current.shift();
  }, []);

  const deleteSelected = useCallback(() => {
    const ids = selectedRef.current;
    if (!ids.length) return;
    const victims = recordsRef.current.filter((r) => ids.includes(r.id));
    if (!victims.length) return;
    pushUndo({ kind: 'remove', records: victims });
    persist(recordsRef.current.filter((r) => !ids.includes(r.id)));
    setSelectedIds([]);
  }, [persist, pushUndo]);

  const ungroupSelected = useCallback(() => {
    const ids = selectedRef.current;
    if (ids.length !== 1 || !scroller) return;
    const id = ids[0];
    const victim = recordsRef.current.find((r) => r.id === id);
    if (!victim || victim.strokes.length < 2) return;
    const anchor = resolveAnchor(scroller, victim);
    if (!anchor) return;
    const nat = naturalBox(victim.strokes, victim.thickness);
    const placement = transformFor(anchor.origin, victim.box, nat);
    const now = Date.now();
    const parts = victim.strokes.map((stroke, i) => ({
      ...victim,
      id: `${victim.id}-${i}`,
      strokes: [stroke],
      box: boxFromPlacement(anchor.origin, placement, naturalBox([stroke], victim.thickness)),
      modifiedAt: now,
    }));
    pushUndo({ kind: 'split', record: victim, ids: parts.map((p) => p.id) });
    persist([...recordsRef.current.filter((r) => r.id !== id), ...parts]);
    setSelectedIds([parts[parts.length - 1].id]);
  }, [persist, pushUndo, scroller]);

  const groupSelected = useCallback(() => {
    const ids = selectedRef.current;
    if (ids.length < 2 || !scroller) return;
    const members = recordsRef.current.filter((r) => ids.includes(r.id));
    if (members.length < 2) return;

    const anchors = members.map((r) => resolveAnchor(scroller, r));
    if (anchors.some((a) => !a)) {
      setNotice('Scroll the drawings into view before grouping them.');
      return;
    }

    let primaryIndex = 0;
    for (let i = 1; i < members.length; i++) {
      if (members[i].strokes.length > members[primaryIndex].strokes.length) primaryIndex = i;
    }
    const primary = members[primaryIndex];
    const primaryOrigin = anchors[primaryIndex].origin;
    const primaryPlacement = transformFor(
      primaryOrigin,
      primary.box,
      naturalBox(primary.strokes, primary.thickness)
    );

    const strokes = [];
    for (let i = 0; i < members.length; i++) {
      const member = members[i];
      const placement = transformFor(
        anchors[i].origin,
        member.box,
        naturalBox(member.strokes, member.thickness)
      );
      for (const pts of member.strokes) {
        const moved = [];
        for (let k = 0; k < Math.floor(pts.length / 2); k++) {
          const content = {
            x: placement.tx + placement.sx * pts[2 * k],
            y: placement.ty + placement.sy * pts[2 * k + 1],
          };
          moved.push(contentToNatural(primaryPlacement, content));
        }
        strokes.push(flattenPoints(moved));
      }
    }

    const merged = {
      ...primary,
      strokes,
      box: boxFromPlacement(
        primaryOrigin,
        primaryPlacement,
        naturalBox(strokes, primary.thickness)
      ),
      modifiedAt: Date.now(),
    };
    const mixed = members.some(
      (r) => r.color !== primary.color || r.thickness !== primary.thickness
    );
    const crossFragment = members.some((r) => r.fragmentUri !== primary.fragmentUri);

    pushUndo({ kind: 'merge', records: members, id: merged.id });
    persist([...recordsRef.current.filter((r) => !ids.includes(r.id)), merged]);
    setSelectedIds([merged.id]);
    if (mixed) setNotice('Grouped drawings now share one colour and width. Ctrl+Z undoes it.');
    else if (crossFragment) setNotice('Grouped across paragraphs; the group follows one of them.');
  }, [persist, pushUndo, scroller]);

  const applyStyle = useCallback(
    (nextColor: string | null, nextThickness: number | null, recordUndo = true) => {
      const ids = selectedRef.current;
      if (!ids.length) return false;
      const victims = recordsRef.current.filter((r) => ids.includes(r.id));
      if (!victims.length) return false;
      if (recordUndo) pushUndo({ kind: 'restoreMany', records: victims });
      const stamp = Date.now();
      persist(
        recordsRef.current.map((r) =>
          ids.includes(r.id)
            ? {
                ...r,
                color: nextColor ?? r.color,
                thickness: nextThickness ?? r.thickness,
                modifiedAt: stamp,
              }
            : r
        )
      );
      return true;
    },
    [persist, pushUndo]
  );

  const undo = useCallback(() => {
    const entry = undoRef.current.pop();
    if (!entry) return;
    if (entry.kind === 'add') {
      persist(recordsRef.current.filter((r) => r.id !== entry.id));
      setSelectedIds([]);
    } else if (entry.kind === 'restore') {
      persist(recordsRef.current.map((r) => (r.id === entry.record.id ? entry.record : r)));
      setSelectedIds([entry.record.id]);
    } else if (entry.kind === 'restoreMany') {
      const byId = new Map(entry.records.map((r) => [r.id, r]));
      persist(recordsRef.current.map((r) => byId.get(r.id) ?? r));
      setSelectedIds(entry.records.map((r) => r.id));
    } else if (entry.kind === 'merge') {
      persist([...recordsRef.current.filter((r) => r.id !== entry.id), ...entry.records]);
      setSelectedIds(entry.records.map((r) => r.id));
    } else if (entry.kind === 'split') {
      persist([...recordsRef.current.filter((r) => !entry.ids.includes(r.id)), entry.record]);
      setSelectedIds([entry.record.id]);
    } else if (entry.kind === 'remove') {
      persist([...recordsRef.current, ...entry.records]);
      setSelectedIds(entry.records.map((r) => r.id));
    } else {
      persist(recordsRef.current.map((r) => (r.id === entry.id ? { ...r, box: entry.box } : r)));
    }
  }, [persist]);

  const commitStroke = useCallback(
    (points: Point[]) => {
      const surface = surfaceRef.current;
      if (!surface || !scroller || !points.length) return;
      let minX = points[0].x;
      let maxX = points[0].x;
      let minY = points[0].y;
      let maxY = points[0].y;
      for (const p of points) {
        if (p.x < minX) minX = p.x;
        if (p.x > maxX) maxX = p.x;
        if (p.y < minY) minY = p.y;
        if (p.y > maxY) maxY = p.y;
      }
      const centre = { x: (minX + maxX) / 2, y: (minY + maxY) / 2 };
      const anchor =
        chooseAnchor(scroller, centre.x, centre.y) ||
        chooseAnchor(scroller, points[0].x, points[0].y);
      if (!anchor) {
        setNotice('Draw over the notes so the stroke can be anchored to the text.');
        return;
      }
      const thickness = thicknessRef.current;
      const epsilon = Math.max(0.5, thickness / 4);
      const local = points.map((p) => ({ x: p.x - anchor.origin.x, y: p.y - anchor.origin.y }));
      const flat = simplifyPoints(flattenPoints(local), epsilon);
      const now = Date.now();

      const incoming = naturalBox([flat], thickness);
      const reach = groupGapFor(thickness);
      const target = recordsRef.current
        .filter(
          (r) =>
            r.fragmentUri === anchor.fragmentUri &&
            r.color === colorRef.current &&
            r.thickness === thickness &&
            now - r.modifiedAt <= GROUP_WINDOW_MS &&
            boxGap(r.box, incoming) <= reach
        )
        .sort((a, b) => b.modifiedAt - a.modifiedAt)[0];

      if (target) {
        const natOld = naturalBox(target.strokes, target.thickness);
        const placement = transformFor(anchor.origin, target.box, natOld);
        const inNatural = points.map((p) => contentToNatural(placement, p));
        const added = simplifyPoints(flattenPoints(inNatural), epsilon);
        const strokes = [...target.strokes, added];
        const natNew = naturalBox(strokes, target.thickness);
        pushUndo({ kind: 'restore', record: target });
        persist(
          recordsRef.current.map((r) =>
            r.id === target.id
              ? {
                  ...r,
                  strokes,
                  box: boxFromPlacement(anchor.origin, placement, natNew),
                  modifiedAt: now,
                }
              : r
          )
        );
        setSelectedIds([target.id]);
        return;
      }

      const record: DrawingRecord = {
        id: newId(),
        fragmentUri: anchor.fragmentUri,
        fragmentKind: anchor.fragmentKind,
        fragmentIndex: anchor.fragmentIndex,
        capturedFragmentWidth: round1(anchor.width),
        box: incoming,
        strokes: [flat],
        color: colorRef.current,
        thickness,
        createdAt: now,
        modifiedAt: now,
      };
      pushUndo({ kind: 'add', id: record.id });
      persist([...recordsRef.current, record]);
      setSelectedIds([record.id]);
    },
    [persist, pushUndo, scroller]
  );

  const startResize = useCallback(
    (handle: ResizeHandle, event: ReactPointerEvent) => {
      const ids = selectedRef.current;
      if (ids.length !== 1 || !scroller) return;
      const id = ids[0];
      const record = recordsRef.current.find((r) => r.id === id);
      if (!record) return;
      event.preventDefault();
      event.stopPropagation();
      const start = viewportToContent(scroller, event.clientX, event.clientY);
      gestureRef.current = {
        kind: 'resize',
        pointerId: event.pointerId,
        id,
        handle,
        start,
        box: record.box,
        undoEntry: { kind: 'geometry', id, box: record.box },
        moved: false,
      };
      capturePointer(event.currentTarget as HTMLElement, event.pointerId);
    },
    [scroller]
  );

  useEffect(() => {
    if (!scroller || !mounted || !annotationsEnabled) return;
    const surface = surfaceRef.current;
    if (!surface) return;

    const finish = () => {
      const gesture = gestureRef.current;
      gestureRef.current = null;
      endGestureRef.current = null;
      if (!gesture) return;
      if (gesture.kind === 'draw') {
        clearLivePath(surface);
        commitStroke(gesture.pts);
      } else if (gesture.moved) {
        const touched =
          gesture.kind === 'move' ? gesture.items.map((item) => item.id) : [gesture.id];
        const stamp = Date.now();
        persist(
          recordsRef.current.map((r) => (touched.includes(r.id) ? { ...r, modifiedAt: stamp } : r))
        );
      }
      setRevision((r) => r + 1);
    };
    endGestureRef.current = finish;

    const onPointerDown = (event: PointerEvent) => {
      const target = event.target as HTMLElement;
      if (target.closest && target.closest('[data-alea-drawing-ui]')) return;
      if (toolRef.current === 'off') return;
      if (event.button !== 0 && event.pointerType === 'mouse') return;
      const point = viewportToContent(scroller, event.clientX, event.clientY);

      if (toolRef.current === 'pen') {
        event.preventDefault();
        event.stopPropagation();
        gestureRef.current = {
          kind: 'draw',
          pointerId: event.pointerId,
          pts: [point],
          prefix: `M ${round1(point.x)} ${round1(point.y)}`,
        };
        setLivePath(
          surface,
          `M ${round1(point.x)} ${round1(point.y)} L ${round1(point.x)} ${round1(point.y)}`,
          colorRef.current,
          thicknessRef.current
        );
        capturePointer(scroller, event.pointerId);
        return;
      }

      const hit = hitAtContentPoint(surface, recordsRef.current, point.x, point.y);
      const additive = event.shiftKey || event.ctrlKey || event.metaKey || additiveRef.current;
      if (!hit) {
        if (!additive) setSelectedIds([]);
        return;
      }
      event.preventDefault();
      event.stopPropagation();

      const previous = selectedRef.current;
      let chosen: string[];
      if (additive) {
        chosen = previous.includes(hit.id)
          ? previous.filter((id) => id !== hit.id)
          : [...previous, hit.id];
      } else {
        chosen = previous.includes(hit.id) ? previous : [hit.id];
      }
      setSelectedIds(chosen);
      selectedRef.current = chosen;
      if (!chosen.includes(hit.id)) return;

      const moving = recordsRef.current.filter((r) => chosen.includes(r.id));
      gestureRef.current = {
        kind: 'move',
        pointerId: event.pointerId,
        start: point,
        items: moving.map((r) => ({ id: r.id, box: r.box })),
        undoEntry: { kind: 'restoreMany', records: moving },
        moved: false,
      };
      capturePointer(scroller, event.pointerId);
    };

    const onPointerMove = (event: PointerEvent) => {
      const gesture = gestureRef.current;
      if (!gesture || gesture.pointerId !== event.pointerId) return;
      const point = viewportToContent(scroller, event.clientX, event.clientY);

      if (gesture.kind === 'draw') {
        const last = gesture.pts[gesture.pts.length - 1];
        if (!farEnough(last, point)) {
          setLivePath(
            surface,
            liveDraw(gesture.prefix, point),
            colorRef.current,
            thicknessRef.current
          );
          return;
        }
        gesture.prefix = liveExtend(gesture.prefix, last, point);
        gesture.pts.push(point);
        setLivePath(
          surface,
          liveDraw(gesture.prefix, point),
          colorRef.current,
          thicknessRef.current
        );
        return;
      }

      const dx = point.x - gesture.start.x;
      const dy = point.y - gesture.start.y;
      if (!gesture.moved && (dx !== 0 || dy !== 0)) {
        gesture.moved = true;
        pushUndo(gesture.undoEntry);
      }

      if (gesture.kind === 'move') {
        const pending = new Map<string, GBox>();
        for (const item of gesture.items) {
          pending.set(item.id, { ...item.box, x: item.box.x + dx, y: item.box.y + dy });
        }
        recordsRef.current = recordsRef.current.map((r) => {
          const box = pending.get(r.id);
          return box ? { ...r, box } : r;
        });
        for (const item of gesture.items) {
          const moved = recordsRef.current.find((r) => r.id === item.id);
          if (!moved) continue;
          const anchor = resolveAnchor(scroller, moved);
          if (anchor) placeGroup(surface, moved, anchor.origin);
        }
        const boxes = gesture.items
          .map((item) => visualOf(surface, item.id))
          .filter(Boolean) as GBox[];
        setChrome(unionBox(boxes));
        return;
      }

      const record = recordsRef.current.find((r) => r.id === gesture.id);
      if (!record) return;
      const box = resizeBox(gesture.box, gesture.handle, dx, dy);
      const anchor = resolveAnchor(scroller, record);
      if (!anchor) return;
      const next = { ...record, box };
      recordsRef.current = recordsRef.current.map((r) => (r.id === record.id ? next : r));
      placeGroup(surface, next, anchor.origin);
      setChrome(visualOf(surface, record.id) || null);
    };

    const onPointerUp = (event: PointerEvent) => {
      const gesture = gestureRef.current;
      if (!gesture || gesture.pointerId !== event.pointerId) return;
      finish();
    };

    const options: AddEventListenerOptions = { capture: true, passive: false };
    scroller.addEventListener('pointerdown', onPointerDown, options);
    scroller.addEventListener('pointermove', onPointerMove, options);
    scroller.addEventListener('pointerup', onPointerUp, options);
    scroller.addEventListener('pointercancel', onPointerUp, options);

    const previousUserSelect = scroller.style.userSelect;
    const previousTouchAction = scroller.style.touchAction;
    const previousCursor = scroller.style.cursor;
    if (tool !== 'off') {
      scroller.style.userSelect = 'none';
      scroller.style.touchAction = 'none';
      scroller.style.cursor = tool === 'pen' ? 'crosshair' : 'default';
      window.getSelection()?.removeAllRanges();
    }

    return () => {
      const gesture = gestureRef.current;
      if (gesture) {
        if (gesture.kind === 'draw') {
          clearLivePath(surface);
        } else {
          const originals = new Map<string, GBox>(
            gesture.kind === 'move'
              ? gesture.items.map((item) => [item.id, item.box] as [string, GBox])
              : [[gesture.id, gesture.box] as [string, GBox]]
          );
          const restored = recordsRef.current.map((r) => {
            const box = originals.get(r.id);
            return box ? { ...r, box } : r;
          });
          recordsRef.current = restored;
          setRecords(restored);
        }
        gestureRef.current = null;
        endGestureRef.current = null;
      }
      scroller.removeEventListener('pointerdown', onPointerDown, options);
      scroller.removeEventListener('pointermove', onPointerMove, options);
      scroller.removeEventListener('pointerup', onPointerUp, options);
      scroller.removeEventListener('pointercancel', onPointerUp, options);
      scroller.style.userSelect = previousUserSelect;
      scroller.style.touchAction = previousTouchAction;
      scroller.style.cursor = previousCursor;
    };
  }, [annotationsEnabled, commitStroke, hostEl, mounted, persist, pushUndo, scroller, tool]);

  useEffect(() => () => endGestureRef.current?.(), []);

  useEffect(() => {
    if (!mounted || !annotationsEnabled) return;
    const onKeyDown = (event: KeyboardEvent) => {
      const target = event.target as HTMLElement;
      if (
        target &&
        (target.tagName === 'INPUT' || target.tagName === 'TEXTAREA' || target.isContentEditable)
      ) {
        return;
      }
      if ((event.key === 'Delete' || event.key === 'Backspace') && selectedRef.current.length) {
        event.preventDefault();
        deleteSelected();
        return;
      }
      if (event.key === 'Escape') {
        if (selectedRef.current.length) setSelectedIds([]);
        else if (toolRef.current !== 'off') setTool('off');
        return;
      }
      if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 'z') {
        event.preventDefault();
        undo();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [annotationsEnabled, deleteSelected, mounted, undo]);

  useEffect(() => {
    if (annotationsEnabled) return;
    setTool('off');
    setSelectedIds([]);
  }, [annotationsEnabled]);

  if (!mounted || !scroller || !hostEl) return null;

  const selectedRecords = records.filter((r) => selectedIds.includes(r.id));
  const selectedStrokeCount = selectedRecords.length === 1 ? selectedRecords[0].strokes.length : 0;

  if (!annotationsEnabled) return null;

  return (
    <>
      <DrawingToolbar
        tool={tool}
        color={color}
        thickness={thickness}
        count={records.length}
        dock={dock}
        additive={additive}
        onAdditiveChange={setAdditive}
        onToolChange={(next) => {
          setTool(next);
          if (next !== 'select') {
            setSelectedIds([]);
            setAdditive(false);
          }
        }}
        onColorChange={(next) => {
          setColor(next);
          applyStyle(next, null);
        }}
        onThicknessChange={(next) => {
          setThickness(next);
          const firstTick = !thicknessDragRef.current;
          thicknessDragRef.current = true;
          applyStyle(null, next, firstTick);
        }}
        onThicknessCommitted={() => {
          thicknessDragRef.current = false;
        }}
        onClearAll={() => {
          pushUndo({ kind: 'remove', records: recordsRef.current });
          persist([]);
          setSelectedIds([]);
        }}
      />

      {tool === 'select' &&
        chrome &&
        createPortal(
          <>
            <Box
              data-alea-drawing-ui="true"
              sx={{
                position: 'absolute',
                top: `${chrome.y}px`,
                left: `${chrome.x}px`,
                width: `${chrome.w}px`,
                height: `${chrome.h}px`,
                border: '1px dashed #1976d2',
                borderRadius: '2px',
                pointerEvents: 'none',
                zIndex: 1200,
              }}
            />
            {selectedIds.length === 1 &&
              HANDLES.map((handle) => {
                const position = handlePosition(chrome, handle);
                const outward = handleOutward(handle);
                return (
                  <Box
                    key={handle}
                    data-alea-drawing-ui="true"
                    aria-label={`Resize ${handle}`}
                    onPointerDown={(e) => startResize(handle, e)}
                    sx={{
                      position: 'absolute',
                      top: `${position.y - 6 + outward.y}px`,
                      left: `${position.x - 6 + outward.x}px`,
                      width: '12px',
                      height: '12px',
                      bgcolor: '#fff',
                      border: '1.5px solid #1976d2',
                      borderRadius: '2px',
                      cursor: handleCursor(handle),
                      touchAction: 'none',
                      pointerEvents: 'auto',
                      zIndex: 1201,
                    }}
                  />
                );
              })}
            <Paper
              elevation={3}
              data-alea-drawing-ui="true"
              onMouseDown={(e) => e.preventDefault()}
              sx={{
                position: 'absolute',
                top: `${Math.max(chrome.y - 38, 0)}px`,
                left: `${chrome.x}px`,
                display: 'flex',
                alignItems: 'center',
                p: '2px',
                borderRadius: '6px',
                pointerEvents: 'auto',
                zIndex: 1202,
                ...annotationPaperSx,
              }}
            >
              {selectedIds.length > 1 && (
                <Tooltip title={`Group ${selectedIds.length} drawings`}>
                  <IconButton
                    size="small"
                    aria-label="Group selected drawings"
                    onClick={groupSelected}
                    sx={annotationIconSx}
                  >
                    <MergeTypeIcon fontSize="small" />
                  </IconButton>
                </Tooltip>
              )}
              {selectedStrokeCount > 1 && (
                <Tooltip title={`Ungroup ${selectedStrokeCount} strokes`}>
                  <IconButton
                    size="small"
                    aria-label="Ungroup drawing"
                    onClick={ungroupSelected}
                    sx={annotationIconSx}
                  >
                    <CallSplitIcon fontSize="small" />
                  </IconButton>
                </Tooltip>
              )}
              <Tooltip title="Delete drawing">
                <IconButton
                  size="small"
                  aria-label="Delete drawing"
                  onClick={deleteSelected}
                  sx={annotationIconSx}
                >
                  <DeleteOutlineIcon fontSize="small" />
                </IconButton>
              </Tooltip>
            </Paper>
          </>,
          hostEl
        )}

      <Snackbar
        open={!!notice}
        autoHideDuration={4000}
        onClose={() => setNotice(null)}
        message={notice || ''}
        anchorOrigin={{ vertical: 'bottom', horizontal: 'center' }}
      />
    </>
  );
}
