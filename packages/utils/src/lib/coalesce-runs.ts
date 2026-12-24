/**
 * For rebuilding something from a data source: runs never overlap, so an older run can not finish last and
 * overwrite a newer one. Every call gets a run that STARTS after the call, so it sees everything written
 * before it. Calls made while a run is waiting to start share it.
 */
export function coalesceRuns<T>(task: () => Promise<T>): () => Promise<T> {
  let last: Promise<unknown> = Promise.resolve();
  let waiting: Promise<T> | undefined;
  return () => {
    if (!waiting) {
      waiting = last
        .catch(() => undefined)
        .then(() => {
          waiting = undefined;
          return task();
        });
      last = waiting;
    }
    return waiting;
  };
}
