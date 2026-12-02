/* eslint-disable @typescript-eslint/no-explicit-any */
/**
 * Order list (`GET /orders` → `OrderService.getOrders` / `buildOrderListFilter` / `buildVisibilityFilter`) and the
 * bulk endpoints (`PATCH /orders/bulk-field`, `PATCH /orders/bulk-hold`) through the real API, plus the classic
 * order list page (/ffm/orders/classic) in the browser.
 *
 * Each test gives its orders a product `type` of its own (one token, no spaces) and filters with `type=` so it
 * only counts its own rows. Tests that only use the API carry `@api` in the title (`-g @api`).
 */
import { expect, test } from '@playwright/test';

import { as, call, must } from '../support/api';
import { db, order, uniq } from '../support/db';
import { ago, factoryId, H, seedOrder, user } from '../support/seed';
import { loginAs } from '../support/ui';
import { otherFactoryId, worker } from '../support/workers';

// ─── helpers (local to this file) ────────────────────────────────────────────

/** Token of the Fulfillment user of (factory, stage) — shared with the other specs (support/workers). */
const workerToken = async (stage: 'print' | 'press', factory: 'e2e' | 'other' = 'e2e') => (await worker(stage, factory)).token;

const tag = (p: string) => `${p}${uniq()}`;

async function list(who: 'admin' | 'designer' | string, query: string): Promise<{ ids: string[]; rows: any[]; total: number }> {
  const r = who === 'admin' || who === 'designer' ? await as(who, 'GET', `/orders?${query}`) : await call(who, 'GET', `/orders?${query}`);
  expect(r.status, `GET /orders?${query} → ${JSON.stringify(r.body).slice(0, 300)}`).toBe(200);
  return { ids: (r.body.data as any[]).map((o) => String(o._id)), rows: r.body.data, total: r.body.total };
}
const sorted = (a: string[]) => [...a].sort();

const logsOf = async (orderId: string) => (await db()).collection('orderLogs').find({ orderId }).toArray();

// ─── list: search / filters / pagination / sort ──────────────────────────────

test('@api GET /orders: search by productionId (whole, partial, lower case) and exact productionIds', async () => {
  const type = tag('E2EORDS');
  const a = await seedOrder({ type });
  const b = await seedOrder({ type });
  await seedOrder({ type });

  const whole = await list('admin', `type=${type}&search=${b.productionId}`);
  expect(whole.ids).toEqual([b._id]);
  expect(whole.total).toBe(1);

  // Substring, case-insensitive (`buildSearchOr` regex).
  const part = b.productionId.split('-').slice(1).join('-').toLowerCase();
  expect((await list('admin', `search=${encodeURIComponent(part)}`)).ids).toEqual([b._id]);

  // Several codes separated by comma → any of them.
  expect(sorted((await list('admin', `search=${a.productionId},${b.productionId}`)).ids)).toEqual(sorted([a._id, b._id]));

  // productionIds = exact match per code (a prefix is not enough).
  expect((await list('admin', `productionIds=${a.productionId}`)).ids).toEqual([a._id]);
  expect((await list('admin', `productionIds=${a.productionId.slice(0, -1)}`)).total).toBe(0);
});

test('@api GET /orders: filters factoryId / designerStatus / held / toolResult / toolResultNote / cancelled', async () => {
  const type = tag('E2EORDF');
  const designer = await user('designer');
  const other = await otherFactoryId();
  const plain = await seedOrder({ type });
  const assigned = await seedOrder({ type, assignee: String(designer._id), designerStatus: 'assigned', designerAssignedAt: ago(H), toolResultNote: 'no-pdf' });
  const inOther = await seedOrder({ type, factoryId: other, originalFactoryId: other });
  const noTool = await seedOrder({ type, toolResult: 'no-tool', toolResultNote: 'ok' });
  const held = await seedOrder({ type });
  await must('admin', 'POST', `/orders/${held._id}/hold`, { reason: 'e2e filter' });
  const cancelled = await seedOrder({ type, cancelledAt: new Date(), cancelReason: 'e2e' });

  const all = await list('admin', `type=${type}`);
  // Cancelled orders are left out by default.
  expect(sorted(all.ids)).toEqual(sorted([plain._id, assigned._id, inOther._id, noTool._id, held._id]));
  expect(all.total).toBe(5);
  expect((await list('admin', `type=${type}&cancelled=true`)).ids).toEqual([cancelled._id]);

  expect(sorted((await list('admin', `type=${type}&factoryId=${await factoryId()}`)).ids)).toEqual(
    sorted([plain._id, assigned._id, noTool._id, held._id]),
  );
  expect((await list('admin', `type=${type}&factoryId=${other}`)).ids).toEqual([inOther._id]);

  expect((await list('admin', `type=${type}&designerStatus=assigned`)).ids).toEqual([assigned._id]);
  // "unassigned" alone also drops orders already checked 'ok' (Orders.md, KPI panel parity).
  expect(sorted((await list('admin', `type=${type}&designerStatus=unassigned`)).ids)).toEqual(sorted([plain._id, inOther._id, held._id]));

  expect((await list('admin', `type=${type}&held=true`)).ids).toEqual([held._id]);
  expect(sorted((await list('admin', `type=${type}&held=false`)).ids)).toEqual(sorted([plain._id, assigned._id, inOther._id, noTool._id]));

  expect((await list('admin', `type=${type}&toolResult=no-tool`)).ids).toEqual([noTool._id]);
  expect((await list('admin', `type=${type}&toolResult=has-tool`)).total).toBe(4);

  expect((await list('admin', `type=${type}&toolResultNote=ok`)).ids).toEqual([noTool._id]);
  expect((await list('admin', `type=${type}&toolResultNote=__none__`)).total).toBe(3);
  expect(sorted((await list('admin', `type=${type}&toolResultNote=__error__`)).ids)).toEqual([assigned._id]);
});

test('@api GET /orders: pagination — total right, pages disjoint, last page short, union = all', async () => {
  const type = tag('E2EORDP');
  const seeded: string[] = [];
  for (let i = 0; i < 23; i++) seeded.push((await seedOrder({ type, inProductionAt: new Date(Date.now() - (i + 1) * 60_000) }))._id);

  const pages = [];
  for (const p of [1, 2, 3]) pages.push(await list('admin', `type=${type}&limit=10&page=${p}&sort=inProductionAt&order=desc`));
  expect(pages.map((p) => p.total)).toEqual([23, 23, 23]);
  expect(pages.map((p) => p.ids.length)).toEqual([10, 10, 3]);
  const flat = pages.flatMap((p) => p.ids);
  expect(new Set(flat).size).toBe(23);
  expect(sorted(flat)).toEqual(sorted(seeded));
  // desc by inProductionAt: seeded[0] is the newest.
  expect(flat).toEqual(seeded);
  expect((await list('admin', `type=${type}&limit=10&page=4`)).ids).toHaveLength(0);
});

test('@api GET /orders: sort — priority first, then the chosen field asc / desc', async () => {
  const type = tag('E2EORDO');
  const t = (m: number) => new Date(Date.now() - m * 60_000);
  const oldest = await seedOrder({ type, inProductionAt: t(50) });
  const mid = await seedOrder({ type, inProductionAt: t(30) });
  const newest = await seedOrder({ type, inProductionAt: t(10) });
  const urgent = await seedOrder({ type, inProductionAt: t(40), priority: 3 });

  expect((await list('admin', `type=${type}&sort=inProductionAt&order=asc`)).ids).toEqual([urgent._id, oldest._id, mid._id, newest._id]);
  expect((await list('admin', `type=${type}&sort=inProductionAt&order=desc`)).ids).toEqual([urgent._id, newest._id, mid._id, oldest._id]);
  // Another field: productionId asc.
  const byPid = (await list('admin', `type=${type}&sort=productionId&order=asc`)).rows;
  const rest = byPid.slice(1).map((r: any) => r.productionId);
  expect(byPid[0]._id).toBe(urgent._id);
  expect(rest).toEqual([...rest].sort());
});

// ─── bulk-field ──────────────────────────────────────────────────────────────

test('@api PATCH /orders/bulk-field priority: writes the open orders, skips held + cancelled, logs each write', async () => {
  const type = tag('E2EORDB');
  const a = await seedOrder({ type });
  const b = await seedOrder({ type });
  const held = await seedOrder({ type });
  await must('admin', 'POST', `/orders/${held._id}/hold`, { reason: 'e2e bulk' });
  const cancelled = await seedOrder({ type, cancelledAt: new Date() });

  const bad = await as('admin', 'PATCH', '/orders/bulk-field', { ids: [a._id], field: 'priority', value: '7' });
  expect(bad.status).toBe(400);

  const r = await as('admin', 'PATCH', '/orders/bulk-field', { ids: [a._id, b._id, held._id, cancelled._id], field: 'priority', value: '2' });
  expect(r.status, JSON.stringify(r.body)).toBe(200);
  expect(r.body.data).toEqual({ matched: 2, modified: 2 });
  expect((await order(a._id)).priority).toBe(2);
  expect((await order(b._id)).priority).toBe(2);
  expect((await order(held._id)).priority).toBe(0);
  expect((await order(cancelled._id)).priority).toBe(0);

  for (const x of [a, b]) {
    await expect
      .poll(async () => (await logsOf(x._id)).filter((l: any) => l.action === 'bulk_update' && l.field === 'priority').map((l: any) => [l.before, String(l.after)]))
      .toEqual([[0, '2']]);
  }
  const admin = await user('admin');
  expect((await logsOf(a._id)).find((l: any) => l.field === 'priority')?.userId).toBe(String(admin._id));
  expect((await logsOf(held._id)).filter((l: any) => l.field === 'priority')).toHaveLength(0);
  expect((await logsOf(cancelled._id)).filter((l: any) => l.field === 'priority')).toHaveLength(0);

  // The filter sees the new value.
  expect(sorted((await list('admin', `type=${type}&priority=2`)).ids)).toEqual(sorted([a._id, b._id]));
});

test('@api PATCH /orders/bulk-field toolResultNote (per-order path): held order skipped, cascade written + logged', async () => {
  const type = tag('E2EORDN');
  const a = await seedOrder({ type, toolResultNote: 'no-pdf' });
  const held = await seedOrder({ type, toolResultNote: 'no-pdf' });
  await must('admin', 'POST', `/orders/${held._id}/hold`, { reason: 'e2e bulk' });

  const r = await as('admin', 'PATCH', '/orders/bulk-field', { ids: [a._id, held._id], field: 'toolResultNote', value: null });
  expect(r.status, JSON.stringify(r.body)).toBe(200);
  expect(r.body.data).toEqual({ matched: 1, modified: 1 });
  expect((await order(a._id)).toolResultNote ?? null).toBeNull();
  expect((await order(held._id)).toolResultNote).toBe('no-pdf');
  await expect
    .poll(async () => (await logsOf(a._id)).filter((l: any) => l.field === 'toolResultNote').map((l: any) => [l.before, l.after ?? null]))
    .toEqual([['no-pdf', null]]);
  expect((await logsOf(held._id)).filter((l: any) => l.field === 'toolResultNote')).toHaveLength(0);
});

test('@api PATCH /orders/bulk-field is refused for a Designer on priority', async () => {
  const type = tag('E2EORDR');
  const a = await seedOrder({ type });
  const r = await as('designer', 'PATCH', '/orders/bulk-field', { ids: [a._id], field: 'priority', value: '1' });
  expect(r.status).toBe(403);
  expect((await order(a._id)).priority).toBe(0);
});

// ─── bulk-hold ───────────────────────────────────────────────────────────────

test('@api PATCH /orders/bulk-hold: hold then unhold, cancelled order untouched, one log row per batch', async () => {
  const type = tag('E2EORDH');
  const a = await seedOrder({ type });
  const b = await seedOrder({ type });
  const cancelled = await seedOrder({ type, cancelledAt: new Date() });
  const ids = [a._id, b._id, cancelled._id];

  const h = await as('admin', 'PATCH', '/orders/bulk-hold', { ids, hold: true, reason: 'e2e bulk hold' });
  expect(h.status, JSON.stringify(h.body)).toBe(200);
  expect(h.body.data).toEqual({ matched: 2, modified: 2 });
  for (const x of [a, b]) expect(await order(x._id)).toMatchObject({ holdReason: 'e2e bulk hold', holdSource: 'manual' });
  expect((await order(a._id)).heldAt).toBeInstanceOf(Date);
  expect((await order(cancelled._id)).heldAt).toBeUndefined();
  expect(sorted((await list('admin', `type=${type}&held=true`)).ids)).toEqual(sorted([a._id, b._id]));

  // Holding again changes nothing.
  expect((await as('admin', 'PATCH', '/orders/bulk-hold', { ids, hold: true, reason: 'again' })).body.data).toEqual({ matched: 0, modified: 0 });
  // A held order refuses single-field edits.
  expect((await as('admin', 'PATCH', `/orders/${a._id}/field`, { field: 'priority', value: '1' })).status).toBe(400);

  const u = await as('admin', 'PATCH', '/orders/bulk-hold', { ids, hold: false });
  expect(u.body.data).toEqual({ matched: 2, modified: 2 });
  for (const x of [a, b]) {
    const d = await order(x._id);
    expect(d.heldAt).toBeUndefined();
    expect(d.holdReason).toBeUndefined();
    expect(d.holdSource).toBeUndefined();
  }
  expect((await list('admin', `type=${type}&held=true`)).total).toBe(0);

  // Orders.md: "Log vẫn gộp 1 dòng" — the batch is logged as rows whose orderId = the ids joined by ','.
  await expect
    .poll(async () => (await (await db()).collection('orderLogs').find({ orderId: ids.join(',') }).toArray()).map((l: any) => l.action))
    .toEqual(expect.arrayContaining(['hold', 'unhold']));
});

// ─── visibility ──────────────────────────────────────────────────────────────

test('@api price: a Designer gets list rows without baseCost / shipCost, SuperAdmin gets them', async () => {
  const type = tag('E2EORDC');
  const designer = await user('designer');
  const mine = await seedOrder({ type, assignee: String(designer._id), designerStatus: 'assigned', toolResultNote: 'no-pdf', baseCost: 6.25, shipCost: 1.5 });
  const notMine = await seedOrder({ type, assignee: String((await user('designer2'))._id), designerStatus: 'assigned', toolResultNote: 'no-pdf' });

  const d = await list('designer', `type=${type}`);
  expect(d.ids).toEqual([mine._id]); // only own tasks
  expect(d.ids).not.toContain(notMine._id);
  expect(d.rows[0]).not.toHaveProperty('baseCost');
  expect(d.rows[0]).not.toHaveProperty('shipCost');
  expect(JSON.stringify(d.rows[0])).not.toContain('6.25');

  const a = await list('admin', `type=${type}&search=${mine.productionId}`);
  expect(a.rows[0].baseCost).toBe(6.25);
  expect(a.rows[0].shipCost).toBe(1.5);
});

test('@api Fulfillment sees only its own factory (and orders transferred out of it), without prices', async () => {
  const type = tag('E2EORDV');
  const e2e = await factoryId();
  const other = await otherFactoryId();
  const ready = { readyForFulfill: true, toolResultNote: 'ok', currentFulfillmentStage: 'print', fulfillmentStages: { print: { status: 'waiting', reworkCount: 0, workMs: 0, waitingAt: new Date() } } };
  const ownReady = await seedOrder({ type, ...ready });
  const ownNotReady = await seedOrder({ type });
  const otherReady = await seedOrder({ type, ...ready, factoryId: other, originalFactoryId: other });
  const movedOut = await seedOrder({ type, ...ready, factoryId: other, originalFactoryId: e2e });

  // Ép worker (not In): own factory OR transferred from it, ready for fulfillment only.
  const press = await workerToken('press');
  const p = await list(press, `type=${type}`);
  expect(sorted(p.ids)).toEqual(sorted([ownReady._id, movedOut._id]));
  for (const row of p.rows) expect(row).not.toHaveProperty('baseCost');
  // An explicit other factory only narrows the lock (never opens another factory).
  expect((await list(press, `type=${type}&factoryId=${other}`)).ids).toEqual([movedOut._id]);

  // In worker: every status, but only orders currently in its factory (no originalFactoryId).
  const print = await workerToken('print');
  expect(sorted((await list(print, `type=${type}`)).ids)).toEqual(sorted([ownReady._id, ownNotReady._id]));
  expect((await list(print, `type=${type}&factoryId=${other}`)).total).toBe(0);

  // The other factory's In worker sees only its own order.
  const otherPrint = await workerToken('print', 'other');
  expect(sorted((await list(otherPrint, `type=${type}`)).ids)).toEqual(sorted([otherReady._id, movedOut._id]));
  expect((await list(otherPrint, `type=${type}&factoryId=${e2e}`)).total).toBe(0);
});

// ─── UI ──────────────────────────────────────────────────────────────────────

test('classic order list: SuperAdmin finds a productionId and pages through 25 orders', async ({ page }) => {
  const prefix = tag('E2EUI');
  const made: string[] = [];
  for (let i = 0; i < 25; i++) {
    const pid = `${prefix}-${String(i).padStart(2, '0')}-${uniq()}`;
    made.push((await seedOrder({ pid, inProductionAt: new Date(Date.now() - (i + 1) * 60_000) })).productionId);
  }
  await loginAs(page, 'admin');
  await page.goto('/ffm/orders/classic');
  const search = page.getByPlaceholder(/Search Production ID/);

  // One code → exactly that row.
  const target = made[7];
  await search.fill(target);
  await search.press('Enter');
  await expect(page.getByRole('row').filter({ hasText: target })).toHaveCount(1);
  await expect(page.getByRole('row').filter({ hasText: made[8] })).toHaveCount(0);
  await expect(page.getByText(/Showing 1–1 \/ 1/).first()).toBeVisible();

  // The shared prefix → 25 orders, 20 per page.
  await search.fill(prefix);
  await search.press('Enter');
  const rows = page.getByRole('row').filter({ hasText: prefix });
  await expect(page.getByText(/Showing 1–20 \/ 25/).first()).toBeVisible();
  await expect(rows).toHaveCount(20);
  const first = await rows.allInnerTexts();
  expect(first.some((t) => t.includes(made[0]))).toBe(true); // newest first

  await page.getByRole('button', { name: '2', exact: true }).first().click();
  await expect(page.getByText(/Showing 21–25 \/ 25/).first()).toBeVisible();
  await expect(rows).toHaveCount(5);
  const second = await rows.allInnerTexts();
  const pidsOf = (texts: string[]) => made.filter((m) => texts.some((t) => t.includes(m)));
  expect(pidsOf(second)).toEqual(made.slice(20));
  expect(pidsOf(first).filter((m) => pidsOf(second).includes(m))).toHaveLength(0);
});
