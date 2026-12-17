import { useSyncExternalStore } from 'react';

export type ToolbarDock = 'top' | 'right' | 'bottom' | 'left';

const ENABLED_KEY = 'alea_annotations_enabled';
const DOCK_KEY = 'alea_annotation_dock';
const DOCKS: ToolbarDock[] = ['top', 'right', 'bottom', 'left'];

type Listener = () => void;

const listeners = new Set<Listener>();

let enabled = true;
let dock: ToolbarDock = 'bottom';
let hydrated = false;

function emit() {
  for (const listener of Array.from(listeners)) listener();
}

export function subscribeAnnotationMode(listener: Listener): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export function getAnnotationsEnabled(): boolean {
  return enabled;
}

export function getToolbarDock(): ToolbarDock {
  return dock;
}

function serverEnabled(): boolean {
  return true;
}

function serverDock(): ToolbarDock {
  return 'bottom';
}

export function setAnnotationsEnabled(next: boolean) {
  if (enabled === next) return;
  enabled = next;
  try {
    localStorage.setItem(ENABLED_KEY, next ? '1' : '0');
  } catch {
    emit();
    return;
  }
  emit();
}

export function setToolbarDock(next: ToolbarDock) {
  if (dock === next) return;
  dock = next;
  try {
    localStorage.setItem(DOCK_KEY, next);
  } catch {
    emit();
    return;
  }
  emit();
}

export function hydrateAnnotationMode() {
  if (hydrated) return;
  hydrated = true;
  let storedEnabled: string | null = null;
  let storedDock: string | null = null;
  try {
    storedEnabled = localStorage.getItem(ENABLED_KEY);
    storedDock = localStorage.getItem(DOCK_KEY);
  } catch {
    return;
  }
  let changed = false;
  if (storedEnabled === '0' && enabled) {
    enabled = false;
    changed = true;
  }
  if (storedDock && DOCKS.includes(storedDock as ToolbarDock) && storedDock !== dock) {
    dock = storedDock as ToolbarDock;
    changed = true;
  }
  if (changed) emit();
}

export function useAnnotationsEnabled(): boolean {
  return useSyncExternalStore(subscribeAnnotationMode, getAnnotationsEnabled, serverEnabled);
}

export function useToolbarDock(): ToolbarDock {
  return useSyncExternalStore(subscribeAnnotationMode, getToolbarDock, serverDock);
}
