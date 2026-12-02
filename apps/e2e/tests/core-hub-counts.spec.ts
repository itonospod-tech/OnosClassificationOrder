/* eslint-disable @typescript-eslint/no-explicit-any */
/**
 * Hub Seller — staff tab numbers (`GET admin/customer-orders/counts`, `/stats`) after a write (PR #77 review, F9).
 *
 * Design under test (`apps/api/src/modules/customer-portal/admin-order-cache.ts`): the numbers are cached 60 s,
 * stale-while-revalidate.
 *  - trash / restore (+ legacy sync) → `clearAdminOrderCache()` HARD: the very next read waits for new numbers;
 *  - order events (`CustomerOrderEventService.emit`: pushed / held / unheld / cancelled / production_completed)
 *    → `invalidateAdminOrderCache()` SOFT: the next read gets the OLD numbers at once (documented trade-off,
 *    LegacyClone-Orders.md), a single background refresh per key runs, and a following read sees the new ones.
 *
 * Only the API (the hub page lives in `apps/seller`, not in this harness). Each run uses its own seller, and
 * `/counts?customerId=<seller>` is a cache key nobody else reads, so the first read is a cold cache.
 *
 * Seeding: staging rows (`customer_orders`) and the linked production row (`orders`) go straight into the e2e
 * database in the shapes the service reads (`placeOrder` would need a priced catalog); every action under test
 * (trash, hold, unhold, reads) is a real HTTP call.
 *
 * The legacy sync (run before every admin read, throttled 60 s, + a 5-minute cron) also hard-clears the cache
 * when it stages NEW rows. The production row seeded here is already staged (its productionId is on a staging
 * item), so it adds nothing; run alone, this file never triggers it. Running next to specs that seed unstaged
 * `orders` rows could, in a rare timing, turn the "first read after the event is the old value" check into a
 * fresh value.
 *
 * Timings are logged as annotations only: the e2e database holds a handful of rows, so they say nothing about
 * production (where a full scan is the ~5 s the cache exists for).
 */
import { expect, test } from '@playwright/test';

import { as } from '../support/api';
import { db, newId, uniq } from '../support/db';
import { seedOrder, seedSeller } from '../support/seed';

interface Counts {
  all: number;
  pending: number;
  inProduction: number;
  held: number;
  trashed?: number;
  [k: string]: unknown;
}

const BASE = '/admin/customer-orders';

/** One timed read. Fails the test on anything but 200. */
async function timed(path: string): Promise<{ ms: number; data: any }> {
  const t0 = performance.now();
  const res = await as('admin', 'GET', path);
  const ms = performance.now() - t0;
  expect(res.status, `GET ${path} → ${res.status} ${JSON.stringify(res.body).slice(0, 300)}`).toBe(200);
  return { ms, data: res.body?.data };
}

/** Reads until `pick(data)` equals `want` (each read must be 200); returns the reads made. */
async function pollUntil(path: string, pick: (d: any) => unknown, want: unknown, timeoutMs = 10_000) {
  const seen: unknown[] = [];
  const end = Date.now() + timeoutMs;
  for (;;) {
    const { data } = await timed(path);
    seen.push(pick(data));
    if (JSON.stringify(pick(data)) === JSON.stringify(want)) return seen;
    if (Date.now() > end) throw new Error(`${path}: never reached ${JSON.stringify(want)}; saw ${JSON.stringify(seen)}`);
    await new Promise((r) => setTimeout(r, 200));
  }
}

const note = (type: string, description: string) => {
  test.info().annotations.push({ type, description });
  console.log(`[hub-counts] ${type}: ${description}`);
};
const pick = (c: Counts) => ({ all: c.all, pending: c.pending, inProduction: c.inProduction, held: c.held, trashed: c.trashed });

/** A staging row of `seller` (one item). `pushed` = linked production row exists. */
async function seedStaging(seller: { _id: string; userSku: string; userEmail: string }, productionId: string, pushed: boolean) {
  const _id = newId();
  const now = new Date();
  await (await db()).collection('customer_orders').insertOne({
    _id,
    customerId: seller._id,
    userSku: seller.userSku,
    userEmail: seller.userEmail,
    orderKey: `e2e-${productionId.toLowerCase()}`,
    orderId: productionId.split('-').slice(0, 2).join('-'),
    source: 'form',
    status: 'pending',
    items: [{ type: 'E2E Heavyweight Tee', color: 'Black', size: 'L', quantity: 1, productionId }],
    pushedAt: pushed ? now : null,
    pushingAt: null,
    cancelledAt: null,
    refundedAt: null,
    trashedAt: null,
    createdAt: now,
    updatedAt: now,
    e2eSeed: true,
  });
  return _id;
}

test.describe.serial('@api hub counts after invalidation (F9)', () => {
  let countsPath = '';
  /** Staging rows: two pending (one gets trashed), one pushed with a live production row. */
  let pendingA = '';
  let prodOrderId = '';
  let coldMs = 0;
  let before: Counts;

  test.beforeAll(async () => {
    const s = await seedSeller();
    const c = await (await db()).collection('customers').findOne({ _id: s._id });
    const seller = { _id: s._id, userSku: s.userSku, userEmail: c.userEmail as string };
    const tag = uniq();
    pendingA = await seedStaging(seller, `HC-${tag}-00001`, false);
    await seedStaging(seller, `HC-${tag}-00002`, false);
    const pid = `HC-${tag}-00003`;
    // Production row of the pushed staging order: same seller keys, not held, not cancelled, not fulfilled.
    const prod = await seedOrder({ pid, userSku: seller.userSku, userEmail: seller.userEmail });
    prodOrderId = prod._id;
    await seedStaging(seller, pid, true);
    countsPath = `${BASE}/counts?customerId=${seller._id}`;
  });

  test('@api 1) cold cache: /counts returns the right numbers', async () => {
    const { ms, data } = await timed(countsPath);
    coldMs = ms;
    before = data;
    note('timing', `cold /counts ${ms.toFixed(1)} ms (includes awaitLegacySync, ≤ 3 s by design)`);
    expect(pick(data)).toEqual({ all: 3, pending: 2, inProduction: 1, held: 0, trashed: 0 });
  });

  test('@api 2) immediate re-read: same numbers from the cache', async () => {
    const { ms, data } = await timed(countsPath);
    note('timing', `cached /counts ${ms.toFixed(1)} ms vs cold ${coldMs.toFixed(1)} ms`);
    expect(data).toEqual(before);
  });

  test('@api 3) trash (HARD clear): the very next read already shows it', async () => {
    const res = await as('admin', 'POST', `${BASE}/trash`, { ids: [pendingA] });
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    expect(res.body.data).toEqual({ ok: 1, skipped: [] });
    const { ms, data } = await timed(countsPath);
    note('timing', `first /counts after trash ${ms.toFixed(1)} ms (waits for a recompute by design)`);
    expect(pick(data)).toEqual({ all: 2, pending: 1, inProduction: 1, held: 0, trashed: 1 });
  });

  test('@api 4) hold (order event, SOFT): first read answers at once with the old numbers, then converges', async () => {
    // Warm both keys AFTER the hard clear of test 3, so they hold numbers computed from the current DB.
    const warm = await timed(countsPath);
    expect(warm.data.held).toBe(0);
    const statsBefore = (await timed(`${BASE}/stats`)).data;
    const heldBefore: number = statsBefore.counts.held;

    const hold = await as('admin', 'POST', `/orders/${prodOrderId}/hold`, { reason: 'e2e hub counts' });
    expect(hold.status, JSON.stringify(hold.body).slice(0, 300)).toBe(200);
    expect((await (await db()).collection('orders').findOne({ _id: prodOrderId })).heldAt).toBeTruthy();

    const first = await timed(countsPath);
    note('timing', `first /counts after hold ${first.ms.toFixed(1)} ms (stale value served, no scan) vs cold ${coldMs.toFixed(1)} ms`);
    // Design trade-off (admin-order-cache.ts, LegacyClone-Orders.md): the event only marks the value stale.
    expect(first.data.held, 'first read after an order event should hand back the cached (old) numbers').toBe(0);

    const t0 = performance.now();
    const seen = await pollUntil(countsPath, (d) => d.held, 1);
    note('timing', `/counts converged to held=1 in ${(performance.now() - t0).toFixed(0)} ms, reads: ${JSON.stringify(seen)}`);
    const after = (await timed(countsPath)).data;
    expect(pick(after)).toEqual({ all: 2, pending: 1, inProduction: 1, held: 1, trashed: 1 });

    const statsSeen = await pollUntil(`${BASE}/stats`, (d) => d.counts.held, heldBefore + 1);
    note('info', `/stats held ${heldBefore} → ${heldBefore + 1}, reads: ${JSON.stringify(statsSeen)}`);
  });

  test('@api 5) unhold + concurrent reads: all 200, old-or-new only, final numbers right', async () => {
    // Make the cached value fresh (held = 1) before the event.
    await pollUntil(countsPath, (d) => d.held, 1);
    const unhold = await as('admin', 'POST', `/orders/${prodOrderId}/unhold`, {});
    expect(unhold.status, JSON.stringify(unhold.body).slice(0, 300)).toBe(200);

    const N = 12;
    const t0 = performance.now();
    const results = await Promise.all(
      Array.from({ length: N }, async () => {
        const s = performance.now();
        const res = await as('admin', 'GET', countsPath);
        return { status: res.status, held: res.body?.data?.held, ms: performance.now() - s };
      }),
    );
    const wall = performance.now() - t0;
    const slowest = Math.max(...results.map((r) => r.ms));
    note('timing', `${N} concurrent /counts after unhold: wall ${wall.toFixed(1)} ms, slowest ${slowest.toFixed(1)} ms; held values ${JSON.stringify(results.map((r) => r.held))}`);
    expect(results.map((r) => r.status)).toEqual(Array(N).fill(200));
    for (const r of results) expect([0, 1]).toContain(r.held);

    // Concurrent stats reads too (one global key, one background refresh).
    const stats = await Promise.all(Array.from({ length: 6 }, () => as('admin', 'GET', `${BASE}/stats`)));
    expect(stats.map((r) => r.status)).toEqual(Array(6).fill(200));

    await pollUntil(countsPath, (d) => d.held, 0);
    expect(pick((await timed(countsPath)).data)).toEqual({ all: 2, pending: 1, inProduction: 1, held: 0, trashed: 1 });
  });
});
