import { coalesceRuns } from './coalesce-runs';

const tick = () => new Promise((r) => setTimeout(r, 0));

describe('coalesceRuns', () => {
  const finish: ((fail?: boolean) => void)[] = [];
  let runs = 0;
  const run = coalesceRuns(
    () =>
      new Promise<number>((resolve, reject) => {
        const n = ++runs;
        finish.push((fail) => (fail ? reject(new Error('boom')) : resolve(n)));
      })
  );

  test('never overlaps, and callers arriving during a run share one later run', async () => {
    const first = run();
    await tick();
    const second = run();
    const third = run();
    await tick();
    expect(runs).toBe(1);
    finish[0]();
    expect(await first).toBe(1);
    await tick();
    expect(runs).toBe(2);
    finish[1]();
    expect(await Promise.all([second, third])).toEqual([2, 2]);
  });

  test('a failed run reaches its callers and does not block later ones', async () => {
    const failing = run();
    await tick();
    const next = run();
    finish[2](true);
    await expect(failing).rejects.toThrow('boom');
    await tick();
    finish[3]();
    expect(await next).toBe(4);
  });
});
