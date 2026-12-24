import { AccountCheckResult, createAccountGate } from './account-gate';

const tick = () => new Promise((r) => setTimeout(r, 0));
const claims = (sub: string) => ({ sub });

function controlled(limit?: number) {
  const calls: { sub: string; answer: (r: AccountCheckResult) => void }[] = [];
  const gate = createAccountGate(
    ({ sub }) => new Promise((answer) => calls.push({ sub, answer })),
    limit
  );
  return { gate, calls };
}

describe('createAccountGate', () => {
  test('parallel requests of one person wait for one check, and a good answer is remembered', async () => {
    const { gate, calls } = controlled();
    const requests = [gate(claims('a')), gate(claims('a')), gate(claims('a'))];
    await tick();
    expect(calls).toHaveLength(1);
    calls[0].answer({ state: 'ready' });
    expect(await Promise.all(requests)).toEqual([undefined, undefined, undefined]);
    expect(await gate(claims('a'))).toBeUndefined();
    expect(calls).toHaveLength(1);
  });

  test('checks again when the email changes', async () => {
    const { gate, calls } = controlled();
    const first = gate({ sub: 'a', email: 'one@x.de' });
    await tick();
    calls[0].answer({ state: 'ready' });
    await first;
    gate({ sub: 'a', email: 'two@x.de' });
    await tick();
    expect(calls).toHaveLength(2);
  });

  test.each([
    ['busy', 503, 'ACCOUNT_MIGRATION_PENDING'],
    ['retry_later', 503, 'ACCOUNT_MIGRATION_PENDING'],
    ['conflict', 403, 'ACCOUNT_BLOCKED'],
  ] as const)('%s blocks, and is checked again next time', async (state, status, code) => {
    const { gate, calls } = controlled();
    const first = gate(claims('a'));
    await tick();
    calls[0].answer({ state });
    expect(await first).toMatchObject({ status, body: { code } });
    gate(claims('a'));
    await tick();
    expect(calls).toHaveLength(2);
  });

  test('a check that throws blocks for now', async () => {
    const gate = createAccountGate(() => Promise.reject(new Error('boom')));
    expect(await gate(claims('a'))).toMatchObject({ status: 503 });
  });

  test('limits how many people are checked at once', async () => {
    const { gate, calls } = controlled(2);
    const all = ['a', 'b', 'c'].map((s) => gate(claims(s)));
    await tick();
    expect(calls.map((c) => c.sub)).toEqual(['a', 'b']);
    calls[0].answer({ state: 'ready' });
    await tick();
    expect(calls.map((c) => c.sub)).toEqual(['a', 'b', 'c']);
    calls[1].answer({ state: 'ready' });
    calls[2].answer({ state: 'new' });
    expect(await Promise.all(all)).toEqual([undefined, undefined, undefined]);
  });
});
