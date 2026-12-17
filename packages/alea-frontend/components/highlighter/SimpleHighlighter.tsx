import DeleteOutlineIcon from '@mui/icons-material/DeleteOutline';
import OpenInNewIcon from '@mui/icons-material/OpenInNew';
import { Box, IconButton, Paper, Tooltip, Typography } from '@mui/material';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { useAnnotationsEnabled } from '../annotations/annotationMode';
import {
  ANNOTATION_ACTIVE,
  ANNOTATION_ON_SURFACE,
  annotationDividerSx,
  annotationIconSx,
  annotationLabelSx,
  annotationPaperSx,
} from '../annotations/annotationTheme';
import {
  createAnchor,
  HighlightAnchor,
  HIGHLIGHT_COLORS,
  COLOR_LABELS,
  UNDERLINE_COLOR,
  highlightAtPoint,
  highlightBucket,
  loadHighlights,
  nearestFragment,
  offsetAtPointInFragment,
  rangeFromOffsets,
  resolveAnchor,
  saveHighlights,
  sourceUrlFromFragmentUri,
  textForRange,
} from './highlightAnchor';
interface EditorPlacement {
  scroller: HTMLElement;
  startTop: number;
  startLeft: number;
  startHeight: number;
  endTop: number;
  endLeft: number;
  endHeight: number;
  barTop: number;
  barLeft: number;
}
function nearestScrollContainer(node: Node | null): HTMLElement | null {
  let el: HTMLElement | null =
    (node?.nodeType === Node.TEXT_NODE ? node.parentElement : (node as HTMLElement)) ?? null;
  while (el && el !== document.body) {
    const overflowY = getComputedStyle(el).overflowY;
    if (el.scrollHeight > el.clientHeight + 4 && (overflowY === 'auto' || overflowY === 'scroll')) {
      return el;
    }
    el = el.parentElement;
  }
  return null;
}
function buildHighlightCss(): string {
  const rules: string[] = [];
  for (const [name, hex] of Object.entries(HIGHLIGHT_COLORS)) {
    if (name === UNDERLINE_COLOR) {
      rules.push(
        `::highlight(${highlightBucket(name)}){text-decoration:underline solid ${hex};` +
          `text-decoration-thickness:2px;text-underline-offset:2px;}`
      );
    } else {
      rules.push(`::highlight(${highlightBucket(name)}){background-color:${hex}99;}`);
    }
  }
  rules.push(
    `::highlight(alea-hl-selected){background-color:rgba(25,118,210,0.25);` +
      `text-decoration:underline solid #1976d2;text-decoration-thickness:2px;}`
  );
  return rules.join('\n');
}
export function SimpleHighlighter() {
  const annotationsEnabled = useAnnotationsEnabled();
  const [highlights, setHighlights] = useState<HighlightAnchor[]>([]);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [pendingSelection, setPendingSelection] = useState<{
    range: Range;
    top: number;
    left: number;
  } | null>(null);
  const [placement, setPlacement] = useState<EditorPlacement | null>(null);
  const [mounted, setMounted] = useState(false);
  const [revision, setRevision] = useState(0);
  const dragging = useRef<'start' | 'end' | null>(null);
  const endDragRef = useRef<(() => void) | null>(null);
  const [overlayEl, setOverlayEl] = useState<HTMLDivElement | null>(null);
  const selected = useMemo(
    () => highlights.find((h) => h.id === selectedId) ?? null,
    [highlights, selectedId]
  );
  useEffect(() => {
    setMounted(true);
    setHighlights(loadHighlights());
  }, []);
  useEffect(() => {
    if (!mounted) return;
    const style = document.createElement('style');
    style.id = 'alea-highlighter-css';
    style.textContent = buildHighlightCss();
    document.head.appendChild(style);
    return () => style.remove();
  }, [mounted]);
  useEffect(() => {
    if (!mounted) return;
    return () => {
      if (typeof CSS === 'undefined' || !CSS.highlights) return;
      for (const color of Object.keys(HIGHLIGHT_COLORS)) {
        CSS.highlights.delete(highlightBucket(color));
      }
      CSS.highlights.delete('alea-hl-selected');
    };
  }, [mounted]);
  const publish = useCallback(() => {
    if (typeof CSS === 'undefined' || !CSS.highlights) return;
    const buckets = new Map<string, Range[]>();
    for (const anchor of highlights) {
      if (anchor.id === selectedId) continue;
      const range = resolveAnchor(anchor);
      if (!range) continue;
      const key = highlightBucket(anchor.color);
      const list = buckets.get(key);
      if (list) list.push(range);
      else buckets.set(key, [range]);
    }
    for (const color of Object.keys(HIGHLIGHT_COLORS)) {
      const key = highlightBucket(color);
      const ranges = buckets.get(key);
      if (ranges?.length) CSS.highlights.set(key, new Highlight(...ranges));
      else CSS.highlights.delete(key);
    }
    if (selected) {
      const range = rangeFromOffsets(
        selected.fragmentUri,
        selected.startOffset,
        selected.endOffset
      );
      if (range) CSS.highlights.set('alea-hl-selected', new Highlight(range));
      else CSS.highlights.delete('alea-hl-selected');
    } else {
      CSS.highlights.delete('alea-hl-selected');
    }
  }, [highlights, selected, selectedId]);
  useEffect(() => {
    if (!mounted) return;
    publish();
  }, [mounted, publish, revision]);
  useEffect(() => {
    if (!mounted) return;
    const bump = () => setRevision((r) => r + 1);
    const timer = setTimeout(bump, 1500);
    const observer = new MutationObserver(bump);
    observer.observe(document.body, { childList: true, subtree: true });
    window.addEventListener('resize', bump);
    return () => {
      clearTimeout(timer);
      observer.disconnect();
      window.removeEventListener('resize', bump);
    };
  }, [mounted]);
  const measurePlacement = useCallback(() => {
    if (!selected) return setPlacement(null);
    const range = rangeFromOffsets(selected.fragmentUri, selected.startOffset, selected.endOffset);
    if (!range) return setPlacement(null);
    const scroller = nearestScrollContainer(range.startContainer);
    if (!scroller) return setPlacement(null);
    const rects = Array.from(range.getClientRects()).filter((r) => r.width > 0 || r.height > 0);
    if (!rects.length) return setPlacement(null);
    const first = rects[0];
    const last = rects[rects.length - 1];
    const box = scroller.getBoundingClientRect();
    const dx = scroller.scrollLeft - box.left;
    const dy = scroller.scrollTop - box.top;
    const roomAbove = first.top + dy >= 44;
    const barTop = roomAbove ? first.top + dy - 44 : last.bottom + dy + 6;
    setPlacement({
      scroller,
      startTop: first.top + dy,
      startLeft: first.left + dx,
      startHeight: first.height,
      endTop: last.top + dy,
      endLeft: last.right + dx,
      endHeight: last.height,
      barTop,
      barLeft: Math.max(0, first.left + dx),
    });
  }, [selected]);
  useEffect(() => {
    if (!mounted) return;
    measurePlacement();
  }, [mounted, measurePlacement, revision]);
  useEffect(() => {
    if (!placement) {
      setOverlayEl((prev) => {
        prev?.remove();
        return null;
      });
      return;
    }
    setOverlayEl((prev) => {
      const overlay = prev ?? document.createElement('div');
      overlay.dataset.aleaHighlighterOverlay = 'true';
      overlay.style.cssText =
        'position:absolute;top:0;left:0;width:0;height:0;pointer-events:none;';
      if (overlay.parentElement !== placement.scroller) placement.scroller.appendChild(overlay);
      return overlay;
    });
  }, [placement]);
  useEffect(() => () => overlayEl?.remove(), [overlayEl]);
  useEffect(() => () => endDragRef.current?.(), []);
  const measurePending = useCallback((range: Range) => {
    const rect = range.getBoundingClientRect();
    const WIDTH = 240;
    const top = rect.top >= 48 ? rect.top - 48 : rect.bottom + 8;
    const left = Math.min(Math.max(8, rect.left), window.innerWidth - WIDTH);
    return { top, left };
  }, []);
  useEffect(() => {
    if (!mounted || !annotationsEnabled) return;
    const handler = () => {
      if (dragging.current) return;
      const sel = window.getSelection();
      if (!sel || sel.isCollapsed || !sel.rangeCount) return setPendingSelection(null);
      const range = sel.getRangeAt(0);
      if (!range.toString().trim()) return setPendingSelection(null);
      if (!nearestFragment(range.startContainer)) return setPendingSelection(null);
      setPendingSelection({ range: range.cloneRange(), ...measurePending(range) });
    };
    handler();
    document.addEventListener('selectionchange', handler);
    return () => document.removeEventListener('selectionchange', handler);
  }, [annotationsEnabled, mounted, measurePending]);
  useEffect(() => {
    if (!mounted || !pendingSelection) return;
    const onScroll = () => {
      const { range } = pendingSelection;
      const rect = range.getBoundingClientRect();
      if (rect.bottom < 0 || rect.top > window.innerHeight) return setPendingSelection(null);
      setPendingSelection((prev) => (prev ? { ...prev, ...measurePending(prev.range) } : prev));
    };
    document.addEventListener('scroll', onScroll, true);
    return () => document.removeEventListener('scroll', onScroll, true);
  }, [mounted, pendingSelection, measurePending]);
  useEffect(() => {
    if (!mounted || !annotationsEnabled) return;
    const onClick = (e: MouseEvent) => {
      if (dragging.current) return;
      const target = e.target as HTMLElement;
      if (target?.closest?.('[data-alea-highlighter-ui]')) return;
      const hit = highlightAtPoint(e.clientX, e.clientY, highlights);
      setSelectedId(hit ? hit.id : null);
      if (hit) setPendingSelection(null);
    };
    document.addEventListener('click', onClick);
    return () => document.removeEventListener('click', onClick);
  }, [annotationsEnabled, mounted, highlights]);

  useEffect(() => {
    if (annotationsEnabled) return;
    endDragRef.current?.();
    setPendingSelection(null);
    setSelectedId(null);
  }, [annotationsEnabled]);
  const persist = useCallback((next: HighlightAnchor[]) => {
    setHighlights(next);
    saveHighlights(next);
  }, []);
  function addHighlight(color: string) {
    if (!pendingSelection) return;
    const anchor = createAnchor(pendingSelection.range, color, `hl_${Date.now()}`);
    if (!anchor) return;
    persist([...highlights, anchor]);
    setPendingSelection(null);
    setSelectedId(anchor.id);
    window.getSelection()?.removeAllRanges();
  }
  function updateSelected(patch: Partial<HighlightAnchor>) {
    if (!selected) return;
    persist(highlights.map((h) => (h.id === selected.id ? { ...h, ...patch } : h)));
  }
  function deleteSelected() {
    if (!selected) return;
    persist(highlights.filter((h) => h.id !== selected.id));
    setSelectedId(null);
  }
  function startResize(which: 'start' | 'end', e: React.PointerEvent) {
    if (!selected) return;
    e.preventDefault();
    e.stopPropagation();
    dragging.current = which;
    try {
      (e.target as HTMLElement).setPointerCapture?.(e.pointerId);
    } catch {}
    const targetId = selected.id;
    const targetUri = selected.fragmentUri;
    const move = (ev: PointerEvent) => {
      const offset = offsetAtPointInFragment(ev.clientX, ev.clientY, targetUri);
      if (offset == null) return;
      setHighlights((prev) =>
        prev.map((h) => {
          if (h.id !== targetId) return h;
          return which === 'start'
            ? { ...h, startOffset: Math.min(offset, h.endOffset - 1) }
            : { ...h, endOffset: Math.max(offset, h.startOffset + 1) };
        })
      );
      setRevision((r) => r + 1);
    };
    const finish = () => {
      if (dragging.current === null) return;
      dragging.current = null;
      document.removeEventListener('pointermove', move);
      document.removeEventListener('pointerup', finish);
      document.removeEventListener('pointercancel', finish);
      endDragRef.current = null;
      setHighlights((prev) => {
        const next = prev.map((h) =>
          h.id === targetId ? { ...h, exact: textForRange(h) ?? h.exact } : h
        );
        saveHighlights(next);
        return next;
      });
      setRevision((r) => r + 1);
    };
    endDragRef.current = finish;
    document.addEventListener('pointermove', move);
    document.addEventListener('pointerup', finish);
    document.addEventListener('pointercancel', finish);
  }
  if (!mounted) return null;
  const sourceUrl = selected ? sourceUrlFromFragmentUri(selected.fragmentUri) : null;
  const noNativeHighlightApi = typeof CSS === 'undefined' || !CSS.highlights;
  const swatches = (onPick: (color: string) => void, current?: string) =>
    Object.entries(HIGHLIGHT_COLORS).map(([name, hex]) => {
      const isUnderline = name === UNDERLINE_COLOR;
      return (
        <Tooltip key={name} title={`${COLOR_LABELS[name] ?? name} (${name})`}>
          <Box
            aria-label={`Highlight ${name}`}
            onClick={() => onPick(name)}
            sx={{
              width: 20,
              height: 20,
              display: 'flex',
              alignItems: 'flex-end',
              justifyContent: 'center',
              borderRadius: isUnderline ? 0 : '50%',
              backgroundColor: isUnderline ? 'transparent' : hex,
              border: isUnderline ? 'none' : '1px solid rgba(0,0,0,0.3)',
              outline: current === name ? `3px solid ${ANNOTATION_ACTIVE}` : 'none',
              outlineOffset: '1px',
              cursor: 'pointer',
              ':hover': { transform: 'scale(1.15)' },
            }}
          >
            {isUnderline && (
              <Typography
                sx={{
                  color: hex,
                  fontSize: '14px',
                  fontWeight: 700,
                  lineHeight: 1,
                  textDecoration: 'underline',
                  textDecorationColor: hex,
                  textDecorationThickness: '2px',
                  userSelect: 'none',
                }}
              >
                U
              </Typography>
            )}
          </Box>
        </Tooltip>
      );
    });
  if (!annotationsEnabled) return null;

  return (
    <>
      {pendingSelection &&
        createPortal(
          <Paper
            data-alea-highlighter-ui="true"
            elevation={6}
            sx={{
              position: 'fixed',
              top: `${pendingSelection.top}px`,
              left: `${pendingSelection.left}px`,
              display: 'flex',
              alignItems: 'center',
              gap: '4px',
              p: '4px 8px',
              borderRadius: '20px',
              zIndex: 1300,
              ...annotationPaperSx,
            }}
            onMouseDown={(e) => e.preventDefault()}
          >
            {swatches((c) => addHighlight(c))}
          </Paper>,
          document.body
        )}

      {selected &&
        placement &&
        overlayEl &&
        createPortal(
          <>
            {(['start', 'end'] as const).map((which) => (
              <Box
                key={which}
                data-alea-highlighter-ui="true"
                aria-label={`Resize ${which}`}
                onPointerDown={(e) => startResize(which, e)}
                sx={{
                  position: 'absolute',
                  top: `${which === 'start' ? placement.startTop : placement.endTop}px`,
                  left: `${(which === 'start' ? placement.startLeft : placement.endLeft) - 5}px`,
                  width: '10px',
                  height: `${which === 'start' ? placement.startHeight : placement.endHeight}px`,
                  cursor: 'ew-resize',
                  touchAction: 'none',
                  pointerEvents: 'auto',
                  zIndex: 1200,
                  ':before': {
                    content: '""',
                    position: 'absolute',
                    left: '3px',
                    top: 0,
                    bottom: 0,
                    width: '4px',
                    borderRadius: '2px',
                    backgroundColor: '#1976d2',
                  },
                }}
              />
            ))}

            <Paper
              data-alea-highlighter-ui="true"
              elevation={8}
              sx={{
                position: 'absolute',
                top: `${placement.barTop}px`,
                left: `${placement.barLeft}px`,
                pointerEvents: 'auto',
                display: 'flex',
                alignItems: 'center',
                gap: '4px',
                p: '4px 8px',
                borderRadius: '20px',
                zIndex: 1250,
                ...annotationPaperSx,
              }}
            >
              {swatches((color) => updateSelected({ color }), selected.color)}
              <Box sx={{ mx: '2px', ...annotationDividerSx }} />
              <Tooltip title="Delete highlight">
                <IconButton
                  size="small"
                  aria-label="Delete highlight"
                  onClick={deleteSelected}
                  sx={annotationIconSx}
                >
                  <DeleteOutlineIcon fontSize="small" />
                </IconButton>
              </Tooltip>
            </Paper>
          </>,
          overlayEl
        )}

      {selected &&
        createPortal(
          <Paper
            data-alea-highlighter-ui="true"
            elevation={8}
            sx={{
              position: 'fixed',
              bottom: 16,
              right: 16,
              width: 380,
              p: 1.5,
              zIndex: 1300,
              ...annotationPaperSx,
              borderLeft: `6px solid ${HIGHLIGHT_COLORS[selected.color] ?? '#999'}`,
            }}
          >
            <Box display="flex" justifyContent="space-between" alignItems="center">
              <Typography variant="subtitle2" fontWeight="bold">
                Anchored to {selected.fragmentKind}
              </Typography>
              <IconButton
                size="small"
                aria-label="Close panel"
                onClick={() => setSelectedId(null)}
                sx={annotationIconSx}
              >
                <DeleteOutlineIcon fontSize="small" sx={{ opacity: 0 }} />
                <Box component="span" sx={{ position: 'absolute', fontSize: 16 }}>
                  ×
                </Box>
              </IconButton>
            </Box>

            <Typography variant="caption" component="div" sx={{ fontStyle: 'italic', mb: 0.5 }}>
              &ldquo;{selected.exact.slice(0, 80)}
              {selected.exact.length > 80 ? '…' : ''}&rdquo;
            </Typography>

            <Typography
              variant="caption"
              component="div"
              sx={{ wordBreak: 'break-all', ...annotationLabelSx }}
            >
              {selected.fragmentUri}
            </Typography>

            <Typography variant="caption" component="div" sx={{ mt: 0.5 }}>
              chars {selected.startOffset}–{selected.endOffset} ·{' '}
              {COLOR_LABELS[selected.color] ?? selected.color}
            </Typography>

            {sourceUrl && (
              <a
                href={sourceUrl}
                target="_blank"
                rel="noreferrer"
                style={{ color: ANNOTATION_ON_SURFACE }}
              >
                <Typography variant="caption" fontWeight="bold">
                  Open LaTeX source&nbsp;
                  <OpenInNewIcon sx={{ fontSize: 12, verticalAlign: 'middle' }} />
                </Typography>
              </a>
            )}
          </Paper>,
          document.body
        )}

      {noNativeHighlightApi &&
        highlights.length > 0 &&
        createPortal(
          <Paper
            data-alea-highlighter-ui="true"
            sx={{ position: 'fixed', bottom: 16, left: 16, p: 1, zIndex: 1300 }}
          >
            <Typography variant="caption" color="error">
              This browser does not support the CSS Custom Highlight API, so highlights cannot be
              drawn.
            </Typography>
          </Paper>,
          document.body
        )}
    </>
  );
}
