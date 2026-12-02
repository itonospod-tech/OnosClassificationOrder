/* eslint-disable @typescript-eslint/no-explicit-any */
/**
 * Fulfillment state machine (FulfillmentWorkflow.md, `fulfillment-task.service.ts`) through the real API:
 * one Fulfillment worker per (factory, stage) in the E2E factory (standard flow: In → Ép → QC sau ép →
 * May vào → May ra → Đóng hàng) plus an In worker of a SECOND factory. Orders are seeded at "In waiting"
 * exactly as `buildFulfillmentEntrySet()` leaves them after the tool check says 'ok'.
 *
 * API-only: every test carries `@api` (run against another build with `-g @api`).
 */
import { expect, test } from '@playwright/test';

import { call, must, tokenFor } from '../support/api';
import { db, order, uniq } from '../support/db';
import { factoryId, seedOrder } from '../support/seed';
import { otherFactoryId, STAGES, worker, type Stage, type Worker } from '../support/workers';

// ─── helpers (local to this file) ────────────────────────────────────────────

/** Order at "In waiting", the shape `buildFulfillmentEntrySet()` writes when the tool check says 'ok'. */
async function seedAtPrint(over: Record<string, unknown> = {}) {
  return seedOrder({
    toolResultNote: 'ok',
    toolCheckedAt: new Date(),
    readyForFulfill: true,
    currentFulfillmentStage: 'print',
    fulfillmentStages: { print: { status: 'waiting', reworkCount: 0, workMs: 0, waitingAt: new Date() } },
    ...over,
  });
}

const transition = (w: Worker | string, id: string, stage: Stage, action: string, extra: Record<string, unknown> = {}) =>
  call(typeof w === 'string' ? w : w.token, 'POST', `/orders/${id}/fulfillment-transition`, { stage, action, ...extra });

async function ok(w: Worker, id: string, stage: Stage, action: string, extra: Record<string, unknown> = {}) {
  const r = await transition(w, id, stage, action, extra);
  expect(r.status, `${stage} ${action} → ${JSON.stringify(r.body).slice(0, 300)}`).toBe(200);
  return r.body.data;
}

/** Ids listed in a worker's My Tasks tab (own stage + factory, default 7-day window). */
async function myTaskIds(w: Worker, tab: string, query = ''): Promise<string[]> {
  const r = await call(w.token, 'GET', `/fulfillment/my-tasks?tab=${tab}&size=5000${query}`);
  expect(r.status, `my-tasks ${tab} → ${JSON.stringify(r.body).slice(0, 200)}`).toBe(200);
  return (r.body.data as any[]).map((o) => String(o._id));
}

const logsOf = async (orderId: string) =>
  (await db()).collection('orderLogs').find({ orderId }).sort({ createdAt: 1 }).toArray();

/** Walk an order from In waiting to `stage` waiting with the right worker at each step. */
async function advanceTo(id: string, stage: Stage) {
  for (const s of STAGES) {
    if (s === stage) return;
    const w = await worker(s);
    await ok(w, id, s, 'start');
    await ok(w, id, s, 'complete');
  }
}

test.beforeAll(async () => {
  // Every worker up front: the unique (factoryId, fulfillmentStage) index must accept one user per stage.
  for (const s of STAGES) await worker(s);
  await worker('print', 'other');
  await worker('press', 'other');
});

// ─── tests ───────────────────────────────────────────────────────────────────

test('@api the E2E factory runs the standard flow with the tool-check target off', async () => {
  const f: any = await (await db()).collection('factories').findOne({ _id: await factoryId() });
  expect(f.flowType ?? 'standard').toBe('standard');
  expect(f.autoCompletePack ?? false).toBe(false);
  expect(f.allowToolCheckRework ?? false).toBe(false);
});

test('@api In worker: start → in-progress, complete → In done and Ép waiting (standard flow)', async () => {
  const print = await worker('print');
  const press = await worker('press');
  const o = await seedAtPrint();
  expect(await myTaskIds(print, 'waiting')).toContain(o._id);

  const started = await ok(print, o._id, 'print', 'start');
  expect(started.fulfillmentStages.print.status).toBe('in-progress');
  expect(started.fulfillmentStages.print.assignee).toBe(print._id);
  expect(started.fulfillmentStages.print.firstStartedAt).toBeTruthy();
  expect(started.currentFulfillmentStage).toBe('print');
  expect(await myTaskIds(print, 'in-progress')).toContain(o._id);
  expect(await myTaskIds(print, 'waiting')).not.toContain(o._id);

  // Start twice → 400 (start only from waiting/rework).
  expect((await transition(print, o._id, 'print', 'start')).status).toBe(400);

  const done = await ok(print, o._id, 'print', 'complete');
  expect(done.fulfillmentStages.print.status).toBe('done');
  expect(done.fulfillmentStages.print.completedAt).toBeTruthy();
  expect(done.currentFulfillmentStage).toBe('press');
  expect(done.fulfillmentStages.press.status).toBe('waiting');
  expect(done.fulfillmentStages.press.waitingAt).toBeTruthy();
  expect(done.fulfillmentCompletedAt ?? null).toBeNull();

  const db1 = await order(o._id);
  expect(db1.fulfillmentTimeline.map((e: any) => `${e.stage}:${e.fromStatus}>${e.toStatus}`)).toEqual([
    'print:waiting>in-progress',
    'print:in-progress>done',
  ]);
  expect(db1.fulfillmentTimeline.every((e: any) => e.byUserId === print._id)).toBe(true);

  // The Ép worker now has it; In has it in "done".
  expect(await myTaskIds(press, 'waiting')).toContain(o._id);
  expect(await myTaskIds(print, 'done')).toContain(o._id);

  // One order-log row per status change.
  await expect
    .poll(async () => (await logsOf(o._id)).filter((l: any) => l.field === 'fulfillmentStages.print.status').map((l: any) => `${l.before}>${l.after}`))
    .toEqual(['waiting>in-progress', 'in-progress>done']);
});

test('@api a worker of another stage or another factory cannot move the order and does not see it', async () => {
  const print = await worker('print');
  const press = await worker('press');
  const otherPrint = await worker('print', 'other');
  const o = await seedAtPrint();

  // Wrong stage parameter for this worker → 403; right stage parameter but the order is not at it → 400.
  const r1 = await transition(press, o._id, 'print', 'start');
  expect(r1.status).toBe(403);
  const r2 = await transition(press, o._id, 'press', 'start');
  expect(r2.status).toBe(400);
  // Same stage, other factory → 403.
  const r3 = await transition(otherPrint, o._id, 'print', 'start');
  expect(r3.status).toBe(403);
  expect(JSON.stringify(r3.body)).toMatch(/factory/i);

  const after = await order(o._id);
  expect(after.fulfillmentStages.print.status).toBe('waiting');
  expect(after.fulfillmentTimeline ?? []).toHaveLength(0);

  expect(await myTaskIds(print, 'waiting')).toContain(o._id);
  expect(await myTaskIds(press, 'waiting')).not.toContain(o._id);
  for (const tab of ['waiting', 'in-progress', 'rework', 'done', 'watching']) {
    expect(await myTaskIds(otherPrint, tab), `other factory, tab ${tab}`).not.toContain(o._id);
  }

  // And the other factory's own order is not in the E2E worker's list.
  const theirs = await seedAtPrint({ factoryId: await otherFactoryId(), originalFactoryId: await otherFactoryId() });
  expect(await myTaskIds(otherPrint, 'waiting')).toContain(theirs._id);
  expect(await myTaskIds(print, 'waiting')).not.toContain(theirs._id);
  expect((await transition(print, theirs._id, 'print', 'start')).status).toBe(403);
});

test('@api a worker cannot widen My Tasks to another factory with ?factoryId (override is Manager/Admin only)', async () => {
  // FulfillmentWorkflow.md §API: "Stage + factoryId tự suy từ user (Manager có thể override)";
  // DTO: "Override (Manager/Admin). User Fulfillment không cần set."
  const otherPrint = await worker('print', 'other');
  const press = await worker('press');
  const o = await seedAtPrint();
  const list = (tok: string, query: string) => call(tok, 'GET', `/fulfillment/my-tasks?tab=waiting&size=5000${query}`);

  // Another factory, or another stage of the own factory → refused (D1), not silently re-scoped.
  expect((await list(otherPrint.token, `&factoryId=${await factoryId()}`)).status).toBe(403);
  expect((await list(press.token, '&stage=print')).status).toBe(403);

  // Repeating the own values is still accepted and lists the own queue only.
  const own = await myTaskIds(otherPrint, 'waiting', `&factoryId=${await otherFactoryId()}&stage=print`);
  expect(own, 'E2E order listed for the second factory worker').not.toContain(o._id);

  // Admin keeps the override: the E2E factory's In queue.
  const admin = await list(await tokenFor('admin'), `&factoryId=${await factoryId()}&stage=print`);
  expect(admin.status).toBe(200);
  expect((admin.body.data as any[]).map((x) => String(x._id))).toContain(o._id);
});

test('@api rework-back from Ép sends the order back to In (rework) and Ép watches it', async () => {
  const print = await worker('print');
  const press = await worker('press');
  const o = await seedAtPrint();
  await advanceTo(o._id, 'press');
  await ok(press, o._id, 'press', 'start');

  // Validation: reason required, target must be BEFORE the reporter stage.
  expect((await transition(press, o._id, 'press', 'rework-back', { target: 'print' })).status).toBe(400);
  expect((await transition(press, o._id, 'press', 'rework-back', { target: 'press', reason: 'x' })).status).toBe(400);
  expect((await transition(press, o._id, 'press', 'rework-back', { target: 'qc-post-press', reason: 'x' })).status).toBe(400);

  const back = await ok(press, o._id, 'press', 'rework-back', { target: 'print', reason: 'e2e: print smudged' });
  expect(back.currentFulfillmentStage).toBe('print');
  expect(back.fulfillmentStages.print).toMatchObject({
    status: 'rework',
    reworkCount: 1,
    reworkFromStage: 'press',
    reworkReason: 'e2e: print smudged',
  });
  expect(back.fulfillmentStages.print.reworkAt).toBeTruthy();
  expect(back.fulfillmentStages.press.status).toBe('waiting');
  expect(back.fulfillmentStages.press.reworkCount).toBe(1);

  expect(await myTaskIds(print, 'rework')).toContain(o._id);
  expect(await myTaskIds(press, 'waiting')).not.toContain(o._id);
  expect(await myTaskIds(press, 'watching')).toContain(o._id);

  await expect
    .poll(async () => (await logsOf(o._id)).filter((l: any) => l.action === 'rework_back').map((l: any) => [l.field, l.before, l.after]))
    .toEqual([['print', 'press', 'e2e: print smudged']]);

  // In redoes it (rework → in-progress → done) and it flows to Ép again.
  await ok(print, o._id, 'print', 'start');
  const again = await ok(print, o._id, 'print', 'complete');
  expect(again.currentFulfillmentStage).toBe('press');
  expect(again.fulfillmentStages.press.status).toBe('waiting');
  expect(await myTaskIds(press, 'waiting')).toContain(o._id);
});

test('@api rework-back to "tool-check" is refused while the factory flag is off', async () => {
  const print = await worker('print');
  const o = await seedAtPrint();
  await ok(print, o._id, 'print', 'start');
  const r = await transition(print, o._id, 'print', 'rework-back', { target: 'tool-check', reason: 'e2e: missing file' });
  expect(r.status).toBe(400);
  const after = await order(o._id);
  expect(after.toolResultNote).toBe('ok');
  expect(after.readyForFulfill).toBe(true);
  expect(after.productionErrorSource ?? null).toBeNull();
  expect(after.fulfillmentStages.print.status).toBe('in-progress');
});

test('@api the whole standard flow to Đóng hàng sets fulfillmentCompletedAt', async () => {
  const o = await seedAtPrint();
  for (const s of STAGES) {
    const w = await worker(s);
    expect(await myTaskIds(w, 'waiting'), `${s} waiting`).toContain(o._id);
    await ok(w, o._id, s, 'start');
    const d = await ok(w, o._id, s, 'complete');
    if (s !== 'pack') {
      const next = STAGES[STAGES.indexOf(s) + 1];
      expect(d.currentFulfillmentStage).toBe(next);
      expect(d.fulfillmentCompletedAt ?? null).toBeNull();
    }
  }
  const fin = await order(o._id);
  expect(fin.currentFulfillmentStage ?? null).toBeNull();
  expect(fin.fulfillmentCompletedAt).toBeInstanceOf(Date);
  for (const s of STAGES) expect(fin.fulfillmentStages[s].status, s).toBe('done');
  expect(fin.fulfillmentTimeline).toHaveLength(STAGES.length * 2);

  const pack = await worker('pack');
  expect(await myTaskIds(pack, 'done')).toContain(o._id);
  // Nothing left to do: the order is at no stage any more.
  expect((await transition(pack, o._id, 'pack', 'start')).status).toBe(400);
  // In "start" self-heal must not pull a finished order back to In.
  expect((await transition(await worker('print'), o._id, 'print', 'start')).status).toBe(400);
  expect((await order(o._id)).currentFulfillmentStage ?? null).toBeNull();
});

test('@api bulk-transition start-complete: moves the In orders, reports held / wrong-stage ones', async () => {
  const print = await worker('print');
  const a = await seedAtPrint();
  const b = await seedAtPrint();
  const c = await seedAtPrint();
  const held = await seedAtPrint();
  await must('admin', 'POST', `/orders/${held._id}/hold`, { reason: 'e2e hold' });
  const atPress = await seedAtPrint();
  await advanceTo(atPress._id, 'press');

  const r = await call(print.token, 'POST', '/fulfillment/bulk-transition', {
    stage: 'print',
    action: 'start-complete',
    orderIds: [a._id, b._id, c._id, held._id, atPress._id, a._id],
  });
  expect(r.status).toBe(200);
  expect(r.body.data.ok).toBe(3);
  expect(r.body.data.fail).toBe(2);
  const failures = Object.fromEntries((r.body.data.failures as any[]).map((f) => [f.orderId, f.message]));
  expect(Object.keys(failures).sort()).toEqual([held._id, atPress._id].sort());
  expect(failures[held._id]).toMatch(/giữ/);

  for (const x of [a, b, c]) {
    const d = await order(x._id);
    expect(d.fulfillmentStages.print.status).toBe('done');
    expect(d.currentFulfillmentStage).toBe('press');
    expect(d.fulfillmentStages.press.status).toBe('waiting');
  }
  expect((await order(held._id)).fulfillmentStages.print.status).toBe('waiting');
  expect((await order(atPress._id)).currentFulfillmentStage).toBe('press');

  // Another factory's worker gets every order as a failure.
  const other = await seedAtPrint();
  const r2 = await call((await worker('print', 'other')).token, 'POST', '/fulfillment/bulk-transition', {
    stage: 'print',
    action: 'start',
    orderIds: [other._id],
  });
  expect(r2.status).toBe(200);
  expect(r2.body.data).toMatchObject({ ok: 0, fail: 1 });
  expect((await order(other._id)).fulfillmentStages.print.status).toBe('waiting');
});

test('@api a held order is blocked for every transition (also for SuperAdmin) until it is released', async () => {
  const print = await worker('print');
  const o = await seedAtPrint();
  await must('admin', 'POST', `/orders/${o._id}/hold`, { reason: 'e2e hold' });

  const r = await transition(print, o._id, 'print', 'start');
  expect(r.status).toBe(400);
  expect(JSON.stringify(r.body)).toMatch(/giữ/);
  const adminTry = await call(await tokenFor('admin'), 'POST', `/orders/${o._id}/fulfillment-transition`, { stage: 'print', action: 'start' });
  expect(adminTry.status).toBe(400);
  expect((await order(o._id)).fulfillmentStages.print.status).toBe('waiting');

  // Held orders leave "waiting" for the "held" tab.
  expect(await myTaskIds(print, 'waiting')).not.toContain(o._id);
  expect(await myTaskIds(print, 'held')).toContain(o._id);

  await must('admin', 'POST', `/orders/${o._id}/unhold`, {});
  expect(await myTaskIds(print, 'waiting')).toContain(o._id);
  await ok(print, o._id, 'print', 'start');
});

test('@api a cancelled order is refused and disappears from My Tasks', async () => {
  const print = await worker('print');
  const o = await seedAtPrint({ cancelledAt: new Date(), pid: `E2E-${uniq()}-${uniq()}` });
  expect((await transition(print, o._id, 'print', 'start')).status).toBe(400);
  expect(await myTaskIds(print, 'waiting')).not.toContain(o._id);
});

test('@api My Tasks rows carry no price for a Fulfillment worker', async () => {
  const print = await worker('print');
  const o = await seedAtPrint({ baseCost: 7.77 });
  const r = await call(print.token, 'GET', '/fulfillment/my-tasks?tab=waiting&size=5000');
  const row = (r.body.data as any[]).find((x) => x._id === o._id);
  expect(row).toBeTruthy();
  expect(row).not.toHaveProperty('baseCost');
  expect(row).not.toHaveProperty('shipCost');
});

test('@api D2: "Soát tool" from the In kanban writes the table\'s error report, once, and Support "ok" sends it back to In', async () => {
  test.setTimeout(150_000);
  // Flag ON for the second factory only (the E2E factory keeps it off — first test). The API reads factory
  // flags through a 60 s cache, so the first accepted transition is polled for.
  const fid = await otherFactoryId();
  await must('admin', 'PATCH', `/factories/${fid}`, { allowToolCheckRework: true });
  const print = await worker('print', 'other');
  const o = await seedAtPrint({ factoryId: fid, originalFactoryId: fid, productionErrorCount: 0 });
  const cfg: any = await (await db()).collection('workshopConfigs').findOne({ category: 'production_error', errorSource: 'tool-check', isActive: true }, { sort: { order: 1 } });

  const send = () => transition(print, o._id, 'print', 'rework-back', { target: 'tool-check', reason: 'e2e: thiếu file mặt sau' });
  let first: any;
  await expect
    .poll(async () => ((first = await send()), first.status), { timeout: 90_000, intervals: [2_000, 5_000] })
    .toBe(200);

  const after = await order(o._id);
  expect(after).toMatchObject({
    productionErrorSource: 'tool-check',
    toolResultNote: 'error',
    productionErrorNote: 'e2e: thiếu file mặt sau',
    readyForFulfill: false,
    productionErrorCount: 1,
    currentFulfillmentStage: 'print',
  });
  if (cfg) expect(after.productionError).toBe(cfg.code);
  expect(after.productionFirstErrorAt).toBeTruthy();
  expect(after.fulfillmentStages.print).toMatchObject({ status: 'waiting', reworkCount: 1 });
  const fields = (await logsOf(o._id)).map((l: any) => `${l.action}:${l.field}`);
  expect(fields).toEqual(expect.arrayContaining(['rework_back:tool-check', 'update:productionErrorSource', 'update:productionErrorNote']));

  // A second press while the order waits for Support is refused and counts nothing more.
  const again = await send();
  expect(again.status).toBe(400);
  expect(JSON.stringify(again.body)).toMatch(/Support/);
  expect((await order(o._id)).productionErrorCount).toBe(1);

  // Support sets the note back to 'ok' → the order runs again from In (no designer ever held it → In "rework").
  await must('admin', 'PATCH', '/orders/bulk-field', { ids: [o._id], field: 'toolResultNote', value: 'ok' });
  const back = await order(o._id);
  expect(back).toMatchObject({ toolResultNote: 'ok', readyForFulfill: true, currentFulfillmentStage: 'print' });
  expect(back.productionErrorSource ?? null).toBeNull();
  expect(back.fulfillmentStages.print.status).toBe('rework');
});

test('@api D13: order detail + history — Fulfillment locked to its factory (current or original), other roles unchanged', async () => {
  const e2e = await factoryId();
  const other = await otherFactoryId();
  const print = await worker('print'); // E2E factory
  const own = await seedAtPrint();
  const movedOut = await seedAtPrint({ factoryId: other, originalFactoryId: e2e }); // transferred E2E → E2EB
  const foreign = await seedAtPrint({ factoryId: other, originalFactoryId: other });

  const status = async (tok: string, id: string) => [
    (await call(tok, 'GET', `/orders/${id}`)).status,
    (await call(tok, 'GET', `/orders/${id}/logs`)).status,
  ];
  expect(await status(print.token, own._id), 'same factory').toEqual([200, 200]);
  expect(await status(print.token, movedOut._id), 'original factory').toEqual([200, 200]);
  expect(await status(print.token, foreign._id), 'other factory').toEqual([403, 403]);

  // The receiving factory's worker sees the transferred order too (current factory).
  const otherPrint = await worker('print', 'other');
  expect(await status(otherPrint.token, movedOut._id)).toEqual([200, 200]);
  expect(await status(otherPrint.token, own._id)).toEqual([403, 403]);

  // Not affected: SuperAdmin reads every order.
  const admin = await tokenFor('admin');
  for (const o of [own, movedOut, foreign]) expect(await status(admin, o._id)).toEqual([200, 200]);
});
