import { Logger } from '@nestjs/common';
import { Counter, register } from 'prom-client';
import type { DomainEvent } from './contracts';

/** One service that wants some event types, at the base URL in its env variable. */
export interface Subscriber {
  name: string;
  urlEnv: string;
  eventTypes: readonly string[];
}

export interface DeliveryOptions {
  /** Per attempt. A sleeping Render service needs about a minute to answer. */
  timeoutMs?: number;
  /** Waits before attempt 2 and 3. */
  backoffMs?: readonly number[];
  apiKey?: string;
  env?: NodeJS.ProcessEnv;
  fetchFn?: typeof fetch;
  sleep?: (ms: number) => Promise<void>;
}

export const MAX_ATTEMPTS = 3;

// Reused if the module is loaded twice (Jest), since the default registry is process-wide.
export const deliveries =
  (register.getSingleMetric('hpms_event_deliveries_total') as Counter<string> | undefined) ??
  new Counter({
    name: 'hpms_event_deliveries_total',
    help: 'Event deliveries to other services, by outcome (delivered, retried, failed, rejected)',
    labelNames: ['event_type', 'subscriber', 'outcome'],
  });

const sleepUnref = (ms: number): Promise<void> =>
  new Promise((resolve) => setTimeout(resolve, ms).unref());

/**
 * Delivers domain events to the services that react to them: POST <subscriber URL>/events
 * with the event as JSON. This replaced RabbitMQ.
 *
 * - The caller does not wait: the HTTP request that caused the event answers at once.
 * - Each subscriber gets its events one at a time, in the order they happened (like a queue).
 * - A network error, timeout or 5xx is retried (3 attempts); a 4xx is not, since a retry
 *   can't fix it. The final failure is logged as an error: it is our dead-letter record.
 * - Subscribers ignore duplicates (ProcessedEvent), so a retry after a lost answer is safe.
 * - Events live in memory: if this process stops before delivering, they are lost.
 */
export class EventDelivery {
  private readonly logger = new Logger('EventDelivery');
  private readonly queues = new Map<string, Promise<void>>();
  private readonly fetchFn: typeof fetch;
  private readonly sleep: (ms: number) => Promise<void>;
  private readonly env: NodeJS.ProcessEnv;

  constructor(
    private readonly subscribers: readonly Subscriber[],
    private readonly options: DeliveryOptions = {},
  ) {
    this.fetchFn = options.fetchFn ?? ((input, init) => fetch(input, init));
    this.sleep = options.sleep ?? sleepUnref;
    this.env = options.env ?? process.env;
  }

  /** Starts delivery to every subscriber of the event's type. The promise is for tests. */
  dispatch(evt: DomainEvent<unknown>): Promise<void> {
    const runs = this.subscribers
      .filter((s) => s.eventTypes.includes(evt.eventType))
      .map((s) => {
        const baseUrl = this.env[s.urlEnv]?.trim();
        if (!baseUrl) {
          this.logger.warn(
            { eventType: evt.eventType, eventId: evt.eventId, subscriber: s.name, correlationId: evt.correlationId },
            `${s.urlEnv} is not set: event NOT delivered`,
          );
          return Promise.resolve();
        }
        const next = (this.queues.get(s.name) ?? Promise.resolve()).then(() => this.deliver(s.name, baseUrl, evt));
        this.queues.set(s.name, next);
        return next;
      });
    return Promise.all(runs).then(() => undefined);
  }

  /** Never throws, so one failed event doesn't block the next one to the same subscriber. */
  private async deliver(subscriber: string, baseUrl: string, evt: DomainEvent<unknown>): Promise<void> {
    const url = `${baseUrl.replace(/\/+$/, '')}/events`;
    const headers: Record<string, string> = {
      'content-type': 'application/json',
      'x-request-id': evt.correlationId,
    };
    const apiKey = this.options.apiKey ?? this.env.API_KEY;
    if (apiKey) headers['x-api-key'] = apiKey;
    const timeoutMs = this.options.timeoutMs ?? Number(this.env.REST_TIMEOUT_MS ?? 10_000);
    const backoff = this.options.backoffMs ?? [1_000, 5_000];
    const log = { eventType: evt.eventType, eventId: evt.eventId, subscriber, correlationId: evt.correlationId };
    const count = (outcome: string) => deliveries.inc({ event_type: evt.eventType, subscriber, outcome });

    for (let attempt = 1; attempt <= MAX_ATTEMPTS; attempt++) {
      let problem: string;
      try {
        const res = await this.fetchFn(url, {
          method: 'POST',
          headers,
          body: JSON.stringify(evt),
          signal: AbortSignal.timeout(timeoutMs),
        });
        if (res.ok) {
          count('delivered');
          this.logger.log({ ...log, attempt, status: res.status }, 'Event delivered');
          return;
        }
        if (res.status >= 400 && res.status < 500 && res.status !== 408 && res.status !== 429) {
          count('rejected');
          this.logger.error({ ...log, attempt, status: res.status }, 'Event rejected by subscriber; not retried');
          return;
        }
        problem = `HTTP ${res.status}`;
      } catch (err) {
        problem = err instanceof Error ? `${err.name}: ${err.message}` : String(err);
      }
      if (attempt < MAX_ATTEMPTS) {
        count('retried');
        this.logger.warn({ ...log, attempt, problem }, 'Event delivery failed; retrying');
        await this.sleep(backoff[attempt - 1] ?? backoff[backoff.length - 1] ?? 1_000);
      } else {
        count('failed');
        this.logger.error({ ...log, attempt, problem }, 'Event delivery failed; giving up');
      }
    }
  }
}
