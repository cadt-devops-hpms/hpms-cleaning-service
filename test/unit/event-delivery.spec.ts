import { deliveries, EventDelivery, type Subscriber } from '../../src/common/events/event-delivery';
import type { DomainEvent } from '../../src/common/events/contracts';

const SUBS: Subscriber[] = [
  { name: 'room-service', urlEnv: 'ROOM_URL', eventTypes: ['a.happened', 'b.happened'] },
  { name: 'guest-service', urlEnv: 'GUEST_URL', eventTypes: ['b.happened'] },
];

const evt = (eventType: string, n = 1): DomainEvent<{ n: number }> => ({
  eventId: `0b6f1c2e-1111-4a5b-9c3d-00000000000${n}`,
  eventType,
  correlationId: `corr-${n}`,
  occurredAt: '2026-12-08T09:00:00Z',
  producer: 'test',
  version: 1,
  payload: { n },
});

type Call = { url: string; init: RequestInit };
function fakeFetch(answers: Array<number | Error>) {
  const calls: Call[] = [];
  const fn = jest.fn((url: string, init?: RequestInit) => {
    calls.push({ url, init: init ?? {} });
    const next = answers.length > 1 ? answers.shift() : answers[0];
    if (next instanceof Error) return Promise.reject(next);
    return Promise.resolve(new Response('{}', { status: next }));
  });
  return { fn: fn as unknown as typeof fetch, calls };
}

const env = { ROOM_URL: 'http://room:3002/', GUEST_URL: 'http://guest:3001', API_KEY: 'k'.repeat(32) };
const noSleep = jest.fn(() => Promise.resolve());

describe('EventDelivery', () => {
  beforeEach(() => {
    noSleep.mockClear();
    deliveries.reset();
  });

  it('POSTs the event to every subscriber of its type, with the key and request id', async () => {
    const { fn, calls } = fakeFetch([200]);
    await new EventDelivery(SUBS, { fetchFn: fn, sleep: noSleep, env }).dispatch(evt('b.happened'));
    expect(calls.map((c) => c.url).sort()).toEqual(['http://guest:3001/events', 'http://room:3002/events']);
    const headers = calls[0].init.headers as Record<string, string>;
    expect(headers['x-api-key']).toBe(env.API_KEY);
    expect(headers['x-request-id']).toBe('corr-1');
    expect(JSON.parse(calls[0].init.body as string)).toMatchObject({ eventType: 'b.happened', payload: { n: 1 } });
  });

  it('skips services that do not subscribe, and sends no key when API_KEY is unset', async () => {
    const { fn, calls } = fakeFetch([200]);
    await new EventDelivery(SUBS, { fetchFn: fn, sleep: noSleep, env: { ROOM_URL: 'http://room:3002' } }).dispatch(evt('a.happened'));
    expect(calls).toHaveLength(1);
    expect((calls[0].init.headers as Record<string, string>)['x-api-key']).toBeUndefined();
  });

  it('does nothing (and does not throw) when the subscriber URL is not configured', async () => {
    const { fn, calls } = fakeFetch([200]);
    await new EventDelivery(SUBS, { fetchFn: fn, sleep: noSleep, env: {} }).dispatch(evt('a.happened'));
    expect(calls).toHaveLength(0);
  });

  it('retries network errors and 5xx, up to 3 attempts', async () => {
    const { fn, calls } = fakeFetch([new TypeError('fetch failed'), 503, 200]);
    await new EventDelivery(SUBS, { fetchFn: fn, sleep: noSleep, env }).dispatch(evt('a.happened'));
    expect(calls).toHaveLength(3);
    expect(noSleep).toHaveBeenCalledTimes(2);
    const values = (await deliveries.get()).values.map((v) => [v.labels.outcome, v.value]);
    expect(values).toEqual(expect.arrayContaining([['retried', 2], ['delivered', 1]]));
  });

  it('gives up after 3 failed attempts without throwing', async () => {
    const { fn, calls } = fakeFetch([500]);
    await expect(new EventDelivery(SUBS, { fetchFn: fn, sleep: noSleep, env }).dispatch(evt('a.happened'))).resolves.toBeUndefined();
    expect(calls).toHaveLength(3);
    expect((await deliveries.get()).values.find((v) => v.labels.outcome === 'failed')?.value).toBe(1);
  });

  it('does not retry a 4xx (a retry cannot fix it), except 408 and 429', async () => {
    const rejected = fakeFetch([401]);
    await new EventDelivery(SUBS, { fetchFn: rejected.fn, sleep: noSleep, env }).dispatch(evt('a.happened'));
    expect(rejected.calls).toHaveLength(1);
    const busy = fakeFetch([429, 200]);
    await new EventDelivery(SUBS, { fetchFn: busy.fn, sleep: noSleep, env }).dispatch(evt('a.happened'));
    expect(busy.calls).toHaveLength(2);
  });

  it('delivers to one subscriber in order, even when an earlier event is being retried', async () => {
    const order: string[] = [];
    let first = true;
    const fn = ((_url: string, init: RequestInit) => {
      const body = JSON.parse(init.body as string) as DomainEvent<{ n: number }>;
      if (body.payload.n === 1 && first) {
        first = false;
        return Promise.reject(new TypeError('fetch failed'));
      }
      order.push(`${body.payload.n}`);
      return Promise.resolve(new Response('{}', { status: 200 }));
    }) as unknown as typeof fetch;
    const delivery = new EventDelivery(SUBS, { fetchFn: fn, sleep: noSleep, env });
    await Promise.all([delivery.dispatch(evt('a.happened', 1)), delivery.dispatch(evt('a.happened', 2))]);
    expect(order).toEqual(['1', '2']);
  });
});
