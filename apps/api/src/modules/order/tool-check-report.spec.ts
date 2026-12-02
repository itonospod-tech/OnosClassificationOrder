import { RoleType } from 'shared';

import { OrderService } from './order.service';

/**
 * D2 (PR #77 debt, F7/R4): the Print kanban's "Soát tool" rework-back must write the SAME error report as the
 * table (`setProductionError` with a tool-check code). Before the fix it wrote only the marker: no error code,
 * no counter, no first-error stamp, no log rows, and a second press counted again.
 */
const TOOL_CFG = [
  { code: 'tool-other', order: 20, isActive: true, errorSource: 'tool-check' },
  { code: 'tool-missing-file', order: 10, isActive: true, errorSource: 'tool-check' },
];

function service(before: Record<string, unknown>) {
  const svc = Object.create(OrderService.prototype) as unknown as Record<string, unknown> & {
    buildToolCheckReport: OrderService['buildToolCheckReport'];
    setProductionError: OrderService['setProductionError'];
  };
  const writes: Array<Record<string, unknown>> = [];
  const logs: Array<Record<string, unknown>> = [];
  svc.workshopConfigRepository = {
    findAll: () => Promise.resolve(TOOL_CFG),
    findOne: (f: { code?: string }) => Promise.resolve(TOOL_CFG.find((c) => c.code === f.code) ?? null),
  };
  svc.orderRepository = { findOneById: () => Promise.resolve(before) };
  svc.orderModel = {
    findOneAndUpdate: (_f: unknown, u: Record<string, unknown>) => {
      writes.push(u);
      return Promise.resolve({ _id: before._id });
    },
  };
  svc.orderLogService = { writeMany: (r: Array<Record<string, unknown>>) => void logs.push(...r) };
  svc.invalidateListCache = () => Promise.resolve();
  svc.autoAssignAfterImport = () => Promise.resolve();
  return { svc, writes, logs };
}

const atPrint = {
  _id: 'O1',
  toolResultNote: 'ok',
  readyForFulfill: true,
  productionErrorCount: 0,
  currentFulfillmentStage: 'print',
  fulfillmentStages: { print: { status: 'waiting', reworkCount: 0, workMs: 0, waitingAt: new Date() } },
};
const ctx = { user: { _id: 'U-PRINT', fullName: 'In TN', email: 'in@test.local' } } as never;

/** The error fields both paths own (stage pointer + timeline are each path's own). */
const ERROR_FIELDS = ['productionError', 'productionErrorSource', 'productionErrorNote', 'toolResultNote', 'readyForFulfill', 'errorResolvedAt'];
const pick = (o: Record<string, unknown>) => Object.fromEntries(ERROR_FIELDS.map((k) => [k, o[k]]));

describe('buildToolCheckReport — kanban "Soát tool" = the table\'s tool-check error report', () => {
  it('same code, marker, note, counter and first-error stamp as setProductionError("tool-missing-file")', async () => {
    const table = service({ ...atPrint });
    await table.svc.setProductionError('O1', { code: 'tool-missing-file', note: 'thiếu file mặt sau' } as never, RoleType.SuperAdmin, ctx);
    const tableSet = table.writes[0].$set as Record<string, unknown>;
    const tableInc = table.writes[0].$inc as Record<string, number>;

    const kanban = service({ ...atPrint });
    const report = await kanban.svc.buildToolCheckReport({ ...atPrint }, 'thiếu file mặt sau', ctx);

    expect(pick(report.set)).toEqual(pick(tableSet));
    expect(report.set.productionError).toBe('tool-missing-file');
    expect(report.inc).toEqual({ productionErrorCount: tableInc.productionErrorCount });
    expect(report.set.productionFirstErrorAt).toBeInstanceOf(Date);
    expect(tableSet.productionFirstErrorAt).toBeInstanceOf(Date);
    // Same 3 log rows (field, before, after) as the table writes.
    const shape = (r: Array<Record<string, unknown>>) => r.map((x) => [x.field, x.before, x.after]);
    expect(shape(report.logRows)).toEqual(shape(table.logs));
  });

  it('keeps an earlier first-error stamp (second error of the same cycle)', async () => {
    const first = new Date('2026-11-20T01:00:00Z');
    const { svc } = service({});
    const report = await svc.buildToolCheckReport({ ...atPrint, productionFirstErrorAt: first }, 'x', ctx);
    expect('productionFirstErrorAt' in report.set).toBe(false);
  });

  it('refuses an order already waiting for Support (marker set): a second press does not count twice', async () => {
    const { svc } = service({});
    await expect(
      svc.buildToolCheckReport({ ...atPrint, productionErrorSource: 'tool-check', toolResultNote: 'error' }, 'again', ctx),
    ).rejects.toThrow(/chờ Support/);
  });

  it('no active tool-check code configured → marker + counter only, no code and no code log row', async () => {
    const { svc } = service({});
    svc.workshopConfigRepository = { findAll: () => Promise.resolve([{ code: 'tool-missing-file', isActive: false }]) };
    const report = await svc.buildToolCheckReport({ ...atPrint }, 'x', ctx);
    expect('productionError' in report.set).toBe(false);
    expect(report.set.productionErrorSource).toBe('tool-check');
    expect(report.logRows.map((r) => r.field)).toEqual(['productionErrorSource', 'productionErrorNote']);
  });
});
