/* eslint-disable @typescript-eslint/no-explicit-any */
/**
 * Core Designer flow: assign → designer kanban (my-tasks) → start/complete (+ fulfillment Entry A) → rework
 * (error from the workshop: `set-production-error` source designer, or a press worker's rework-back to the
 * designer) → redo → unassign. Every action is a REAL HTTP call (or a click on the kanban in the UI test);
 * the database is read only to assert what the API wrote. The one seeded thing without an API is the
 * Fulfillment press worker (users are created by the e2e setup the same way, directly in the e2e DB).
 *
 * Tests tagged `@api` open no browser, so they can be re-run against another build with `-g @api`.
 * Expectations follow the code (designer-task.service.ts, order.service.ts bulkAssignDesigner / updateField /
 * setProductionError, fulfillment-task.service.ts rework-back) and DesignerTaskWorkflow.md / OrderLog.md.
 */
import { expect, test, type Page } from '@playwright/test';

import { as, call, must } from '../support/api';
import { db, order } from '../support/db';
import { USERS } from '../support/env';
import { factoryId, seedOrder, user } from '../support/seed';
import { loginAs, toast } from '../support/ui';
import { worker } from '../support/workers';

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const ms = (d: unknown) => (d ? new Date(d as string).getTime() : NaN);

let D = ''; // [E2E] Designer A
let D2 = ''; // [E2E] Designer B
let PRESS = { email: '' }; // the press worker of the e2e factory (support/workers, shared with the other specs)
let pressToken = '';

test.beforeAll(async () => {
  D = String((await user('designer'))._id);
  D2 = String((await user('designer2'))._id);
  const w = await worker('press');
  PRESS = { email: w.email };
  pressToken = w.token;
});

// ─── helpers (local to this spec) ───────────────────────────────────────────

const assign = (ids: string[], userId: string, extra: Record<string, unknown> = {}) =>
  must('admin', 'POST', '/orders/bulk-assign-designer', { ids, userId, ...extra });

const transition = (who: 'designer' | 'designer2' | 'admin', id: string, action: string) =>
  as(who, 'POST', `/orders/${id}/designer-transition`, { action });

async function mustTransition(who: 'designer' | 'designer2' | 'admin', id: string, action: string) {
  const r = await transition(who, id, action);
  expect(r.status, `${action} by ${who}: ${JSON.stringify(r.body).slice(0, 300)}`).toBe(200);
  return r.body.data;
}

async function myTasks(who: 'designer' | 'designer2', query = ''): Promise<any> {
  return (await must(who, 'GET', '/designer/my-tasks' + query)).data;
}
const ids = (cards: any[]) => cards.map((c) => c._id);

async function logRows(orderId: string, filter: Record<string, unknown> = {}): Promise<any[]> {
  return (await db()).collection('orderLogs').find({ orderId, ...filter }).sort({ createdAt: 1 }).toArray();
}
/** Order-log writes are fire-and-forget (`void write(...)`) — wait until the row is there. */
async function waitLog(orderId: string, filter: Record<string, unknown>): Promise<any> {
  await expect.poll(async () => (await logRows(orderId, filter)).length, { timeout: 10_000 }).toBeGreaterThan(0);
  return (await logRows(orderId, filter))[0];
}

/** assigned → in-progress → done for designer A, through the API. */
async function toDone(id: string) {
  await assign([id], D);
  await mustTransition('designer', id, 'start');
  await sleep(30);
  await mustTransition('designer', id, 'complete');
}

// ─── 1. assign ──────────────────────────────────────────────────────────────

test('@api assign: bulk-assign-designer sets assignee, status assigned, designerAssignedAt and writes an order log', async () => {
  const o = await seedOrder();
  const t0 = Date.now();
  const res = await assign([o._id], D);
  expect(res.data).toMatchObject({ matched: 1, modified: 1, skipped: [] });

  const after = await order(o._id);
  expect(after).toMatchObject({ assignee: D, designerStatus: 'assigned', designerRejectedReason: null });
  expect(ms(after.designerAssignedAt)).toBeGreaterThanOrEqual(t0 - 1000);
  expect(ms(after.designerAssignedAt)).toBeLessThanOrEqual(Date.now() + 1000);

  const log = await waitLog(o._id, { field: 'assignee' });
  expect(log).toMatchObject({ action: 'bulk_update', after: D, userEmail: USERS.admin.email });
});

test('@api assign: an order held by another designer is skipped without reassignOthers; in-progress / ok / rework-held stay skipped even with it', async () => {
  const held = await seedOrder();
  await assign([held._id], D2);

  // No reassignOthers → skipped, untouched.
  const r1 = await assign([held._id], D);
  expect(r1.data.modified).toBe(0);
  expect(r1.data.skipped).toEqual([expect.objectContaining({ orderId: held._id, reason: expect.stringMatching(/Đã gán cho designer khác/) })]);
  expect(await order(held._id)).toMatchObject({ assignee: D2, designerStatus: 'assigned' });

  // Orders that may never be re-assigned, even with the override.
  const inProgress = await seedOrder();
  await assign([inProgress._id], D2);
  await mustTransition('designer2', inProgress._id, 'start');
  const ok = await seedOrder({ toolResultNote: 'ok' });
  const reworkHeld = await seedOrder({ assignee: D2, designerStatus: 'rework', designerReworkCount: 1, designerReworkAt: new Date() });

  const r2 = await assign([held._id, inProgress._id, ok._id, reworkHeld._id], D, { reassignOthers: true });
  expect(r2.data).toMatchObject({ matched: 4, modified: 1 });
  const reasons = Object.fromEntries(r2.data.skipped.map((s: any) => [s.orderId, s.reason]));
  expect(Object.keys(reasons).sort()).toEqual([inProgress._id, ok._id, reworkHeld._id].sort());
  expect(reasons[inProgress._id]).toMatch(/in-progress/);
  expect(reasons[ok._id]).toMatch(/'ok'/);
  expect(reasons[reworkHeld._id]).toMatch(/Cần làm lại đang có người ôm/);

  expect(await order(held._id)).toMatchObject({ assignee: D, designerStatus: 'assigned' });
  expect(await order(inProgress._id)).toMatchObject({ assignee: D2, designerStatus: 'in-progress' });
  expect(await order(ok._id)).toMatchObject({ designerStatus: 'unassigned' });
  expect((await order(ok._id)).assignee ?? null).toBeNull();
  expect(await order(reworkHeld._id)).toMatchObject({ assignee: D2, designerStatus: 'rework' });
});

test('@api assign: re-assigning A → B with reassignOthers logs the previous designer as "before"', async () => {
  const o = await seedOrder();
  await assign([o._id], D2);
  await waitLog(o._id, { field: 'assignee', after: D2 });
  await assign([o._id], D, { reassignOthers: true });
  const log = await waitLog(o._id, { field: 'assignee', after: D });
  // OrderLog.md: bulk_update rows carry each order's own before/after (the undo tool restores "before").
  expect(log.before, 'order log of the re-assign must say who had the order before').toBe(D2);
});

// ─── 2. my-tasks scope / ownership ─────────────────────────────────────────

test('@api my-tasks: a designer sees only own tasks; transitions on another designer\'s order are refused', async () => {
  const mine = await seedOrder();
  const theirs = await seedOrder();
  await assign([mine._id], D);
  await assign([theirs._id], D2);

  const a = await myTasks('designer');
  expect(a.userId).toBe(D);
  expect(ids(a.columns.assigned)).toContain(mine._id);
  const allA = [...Object.values(a.columns).flat(), ...a.rejected].map((c: any) => c._id);
  expect(allA).not.toContain(theirs._id);

  const b = await myTasks('designer2');
  expect(ids(b.columns.assigned)).toContain(theirs._id);
  expect(ids(b.columns.assigned)).not.toContain(mine._id);

  // A plain designer may not open another designer's kanban.
  expect((await as('designer', 'GET', `/designer/my-tasks?viewUserId=${D2}`)).status).toBe(403);
  // …nor move their card, single or bulk.
  const single = await transition('designer', theirs._id, 'start');
  expect(single.status).toBe(403);
  const bulk = await must('designer', 'POST', '/designer/bulk-transition', { ids: [theirs._id], action: 'start' });
  expect(bulk.data).toMatchObject({ matched: 1, modified: 0 });
  expect(bulk.data.skipped[0]).toMatchObject({ orderId: theirs._id, reason: 'Task không thuộc bạn.' });
  expect(await order(theirs._id)).toMatchObject({ assignee: D2, designerStatus: 'assigned' });
  expect((await order(theirs._id)).designerStartedAt ?? null).toBeNull();
});

// ─── 3. start / complete + Entry A ─────────────────────────────────────────

test('@api transitions: start → in-progress, complete → done and the order enters Print (Entry A)', async () => {
  const o = await seedOrder();
  await assign([o._id], D);

  // Illegal moves are refused by the state machine.
  expect((await transition('designer', o._id, 'complete')).status).toBe(400);

  const t0 = Date.now();
  await mustTransition('designer', o._id, 'start');
  const started = await order(o._id);
  expect(started.designerStatus).toBe('in-progress');
  expect(ms(started.designerStartedAt)).toBeGreaterThanOrEqual(t0 - 1000);
  expect(ms(started.designerFirstStartedAt)).toBe(ms(started.designerStartedAt));
  expect(ids((await myTasks('designer')).columns.inProgress)).toContain(o._id);
  expect((await transition('designer', o._id, 'start')).status).toBe(400);

  await sleep(50);
  const t1 = Date.now();
  await mustTransition('designer', o._id, 'complete');
  const done = await order(o._id);
  expect(done).toMatchObject({
    designerStatus: 'done',
    toolResultNote: 'ok',
    readyForFulfill: true,
    productionFirstErrorAt: null,
    currentFulfillmentStage: 'print',
  });
  expect(ms(done.designerCompletedAt)).toBeGreaterThanOrEqual(t1 - 1000);
  expect(done.designerWorkMs).toBeGreaterThan(0);
  expect(done.fulfillmentStages.print).toMatchObject({ status: 'waiting', reworkCount: 0, workMs: 0 });
  expect(ms(done.fulfillmentStages.print.waitingAt)).toBeGreaterThanOrEqual(t1 - 1000);

  const cols = (await myTasks('designer')).columns;
  expect(ids(cols.done)).toContain(o._id);
  expect(ids(cols.fixed)).not.toContain(o._id);

  await waitLog(o._id, { field: 'designerStatus', before: 'assigned', after: 'in-progress' });
  await waitLog(o._id, { field: 'designerStatus', before: 'in-progress', after: 'done' });
  await waitLog(o._id, { field: 'toolResultNote', after: 'ok' });
});

test('@api transitions: completing a design late does not pull an order that already finished fulfillment back to Print', async () => {
  const finishedAt = new Date(Date.now() - 3600_000);
  const o = await seedOrder({
    currentFulfillmentStage: null,
    fulfillmentCompletedAt: finishedAt,
    fulfillmentStages: { pack: { status: 'done', reworkCount: 0, workMs: 1000, completedAt: finishedAt } },
  });
  await assign([o._id], D);
  await mustTransition('designer', o._id, 'start');
  await mustTransition('designer', o._id, 'complete');
  const after = await order(o._id);
  expect(after.designerStatus).toBe('done');
  expect(after.currentFulfillmentStage).toBeNull();
  expect(after.fulfillmentStages.print).toBeUndefined();
  expect(ms(after.fulfillmentCompletedAt)).toBe(finishedAt.getTime());
});

// ─── 4. rework ──────────────────────────────────────────────────────────────

test('@api rework (set-production-error, source designer): done → rework, count++, the same designer redoes it and Print flips to rework', async () => {
  const o = await seedOrder();
  await toDone(o._id);
  const before = await order(o._id);

  const t0 = Date.now();
  await must('admin', 'POST', `/orders/${o._id}/set-production-error`, { code: 'wrong-design', note: 'e2e: sai design' });
  const rw = await order(o._id);
  expect(rw).toMatchObject({
    assignee: D,
    designerStatus: 'rework',
    designerReworkCount: 1,
    productionError: 'wrong-design',
    productionErrorSource: 'designer',
    toolResultNote: 'error',
    readyForFulfill: false,
    currentFulfillmentStage: 'print',
  });
  expect(ms(rw.designerReworkAt)).toBeGreaterThanOrEqual(t0 - 1000);
  expect(rw.fulfillmentTimeline.at(-1)).toMatchObject({ action: 'rework-back', reworkTarget: 'designer', stage: 'print' });
  expect(ids((await myTasks('designer')).columns.rework)).toContain(o._id);

  // A rework someone holds cannot be handed to another designer, even with the override.
  const steal = await assign([o._id], D2, { reassignOthers: true });
  expect(steal.data.modified).toBe(0);
  expect((await order(o._id)).assignee).toBe(D);

  await sleep(30);
  await mustTransition('designer', o._id, 'start');
  const redo = await order(o._id);
  expect(redo.designerStatus).toBe('in-progress');
  expect(ms(redo.designerStartedAt)).toBeGreaterThan(ms(before.designerStartedAt));
  expect(ms(redo.designerFirstStartedAt)).toBe(ms(before.designerFirstStartedAt));

  await sleep(30);
  const t1 = Date.now();
  await mustTransition('designer', o._id, 'complete');
  const fixed = await order(o._id);
  expect(fixed).toMatchObject({ designerStatus: 'done', designerReworkCount: 1, toolResultNote: 'ok', readyForFulfill: true, currentFulfillmentStage: 'print' });
  expect(fixed.fulfillmentStages.print.status).toBe('rework');
  expect(ms(fixed.fulfillmentStages.print.reworkAt)).toBeGreaterThanOrEqual(t1 - 1000);
  expect(fixed.designerWorkMs).toBeGreaterThan(before.designerWorkMs);

  const cols = (await myTasks('designer')).columns;
  expect(ids(cols.fixed)).toContain(o._id);
  expect(ids(cols.done)).not.toContain(o._id);
});

test('@api rework (fulfillment rework-back from Press to designer): designer redoes it and the order comes back to Press as rework', async () => {
  const o = await seedOrder();
  await toDone(o._id);
  // Print done (admin override) → order waits at Press.
  for (const action of ['start', 'complete']) {
    await must('admin', 'POST', `/orders/${o._id}/fulfillment-transition`, { stage: 'print', action });
  }
  expect(await order(o._id)).toMatchObject({ currentFulfillmentStage: 'press' });
  expect((await order(o._id)).fulfillmentStages.press.status).toBe('waiting');

  // The real press worker of the factory pushes it back to the designer.
  const t0 = Date.now();
  const rb = await call(pressToken, 'POST', `/orders/${o._id}/fulfillment-transition`, {
    stage: 'press',
    action: 'rework-back',
    target: 'designer',
    reason: 'e2e: design lệch khi ép',
  });
  expect(rb.status, JSON.stringify(rb.body).slice(0, 300)).toBe(200);

  const rw = await order(o._id);
  expect(rw).toMatchObject({
    assignee: D,
    designerStatus: 'rework',
    designerReworkCount: 1,
    productionErrorSource: 'designer',
    productionErrorNote: 'e2e: design lệch khi ép',
    readyForFulfill: false,
    currentFulfillmentStage: 'press',
  });
  expect(ms(rw.designerReworkAt)).toBeGreaterThanOrEqual(t0 - 1000);
  expect(rw.fulfillmentStages.press).toMatchObject({ status: 'waiting', reworkCount: 1 });
  expect(rw.fulfillmentTimeline.at(-1)).toMatchObject({ action: 'rework-back', reworkTarget: 'designer', stage: 'press' });
  const log = await waitLog(o._id, { action: 'rework_back' });
  expect(log).toMatchObject({ field: 'designer', before: 'press', userEmail: PRESS.email });
  expect(ids((await myTasks('designer')).columns.rework)).toContain(o._id);

  await mustTransition('designer', o._id, 'start');
  await sleep(30);
  await mustTransition('designer', o._id, 'complete');
  const fixed = await order(o._id);
  expect(fixed).toMatchObject({ designerStatus: 'done', designerReworkCount: 1, readyForFulfill: true, toolResultNote: 'ok', currentFulfillmentStage: 'press' });
  expect(fixed.fulfillmentStages.press.status).toBe('rework');
  expect(fixed.fulfillmentStages.press.reworkAt).toBeTruthy();
  expect(fixed.fulfillmentStages.print.status).toBe('done');
});

// ─── 5. unassign ────────────────────────────────────────────────────────────

test('@api unassign: clearing assignee via PATCH /orders/:id/field resets the designer status and its timestamps', async () => {
  // An in-progress task and a done-after-rework task (the hardest states to unassign).
  const wip = await seedOrder();
  await assign([wip._id], D);
  await mustTransition('designer', wip._id, 'start');
  const reworked = await seedOrder();
  await toDone(reworked._id);
  await must('admin', 'POST', `/orders/${reworked._id}/set-production-error`, { code: 'wrong-design', note: 'e2e' });
  expect(await order(reworked._id)).toMatchObject({ designerStatus: 'rework', designerReworkCount: 1 });

  for (const o of [wip, reworked]) {
    const r = await as('admin', 'PATCH', `/orders/${o._id}/field`, { field: 'assignee', value: null });
    expect(r.status, JSON.stringify(r.body).slice(0, 300)).toBe(200);
    const after = await order(o._id);
    expect(after).toMatchObject({
      assignee: null,
      designerStatus: 'unassigned',
      designerAssignedAt: null,
      designerStartedAt: null,
      designerCompletedAt: null,
      designerRejectedAt: null,
      designerReworkAt: null,
      designerRejectedReason: null,
      designerReworkCount: 0,
    });
    const log = await waitLog(o._id, { field: 'assignee', action: 'update', after: null });
    expect(log.before).toBe(D);
  }

  const all = Object.values((await myTasks('designer')).columns).flat().map((c: any) => c._id);
  expect(all).not.toContain(wip._id);
  expect(all).not.toContain(reworked._id);
  // The former designer can no longer move it.
  expect((await transition('designer', wip._id, 'complete')).status).toBe(403);
  // A designer may not unassign (field edit is Leader/Admin only).
  const again = await seedOrder();
  await assign([again._id], D);
  expect((await as('designer', 'PATCH', `/orders/${again._id}/field`, { field: 'assignee', value: null })).status).toBe(403);
  expect(await order(again._id)).toMatchObject({ assignee: D, designerStatus: 'assigned' });
});

// ─── 6. UI kanban ───────────────────────────────────────────────────────────

/** Kanban column by its header label (desktop layout). */
const column = (page: Page, label: string) =>
  page.locator(`div.border-2:has(> div.font-semibold > span:text-is("${label}"))`);
const card = (scope: ReturnType<typeof column>, pid: string) =>
  scope.locator('div.space-y-2 > div').filter({ hasText: pid }); // card wrapper (checkbox + TaskCard)

test('UI kanban: the designer sees own card in "To do", starts and completes it from the bulk toolbar', async ({ page }) => {
  const mine = await seedOrder();
  const theirs = await seedOrder();
  await assign([mine._id], D);
  await assign([theirs._id], D2);

  await loginAs(page, 'designer');
  await page.goto('/ffm/my-tasks');
  const todo = column(page, 'To do');
  await expect(card(todo, mine.productionId)).toBeVisible();
  await expect(page.getByText(theirs.productionId)).toHaveCount(0);

  // Start
  await card(todo, mine.productionId).locator('input[type="checkbox"]').check();
  await page.getByRole('button', { name: 'Start', exact: true }).click();
  await expect(toast(page, 'Updated 1/1').first()).toBeVisible();
  await expect.poll(async () => (await order(mine._id)).designerStatus).toBe('in-progress');
  const inProgress = column(page, 'In progress');
  await expect(card(inProgress, mine.productionId)).toBeVisible();

  // Complete
  await card(inProgress, mine.productionId).locator('input[type="checkbox"]').check();
  await page.getByRole('button', { name: 'Complete', exact: true }).click();
  await expect.poll(async () => (await order(mine._id)).designerStatus).toBe('done');
  await expect(card(column(page, 'Done'), mine.productionId)).toBeVisible();
  const after = await order(mine._id);
  expect(after).toMatchObject({ toolResultNote: 'ok', readyForFulfill: true, currentFulfillmentStage: 'print' });
  expect(after.designerCompletedAt).toBeTruthy();
  // The other designer's order was never touched.
  expect(await order(theirs._id)).toMatchObject({ assignee: D2, designerStatus: 'assigned' });
});
