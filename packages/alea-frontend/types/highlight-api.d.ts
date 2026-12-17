interface HighlightRegistry {
  set(name: string, highlight: Highlight): HighlightRegistry;
  get(name: string): Highlight | undefined;
  has(name: string): boolean;
  delete(name: string): boolean;
  clear(): void;
  readonly size: number;
  forEach(
    callback: (value: Highlight, key: string, parent: HighlightRegistry) => void,
    thisArg?: unknown
  ): void;
}
