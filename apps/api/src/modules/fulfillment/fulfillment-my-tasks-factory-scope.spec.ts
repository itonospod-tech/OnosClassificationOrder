import { FulfillmentStage } from 'shared';

import { FulfillmentTaskService } from './fulfillment-task.service';

/**
 * My Tasks factory scope (07/12/2026): a worker's work tabs only hold orders CURRENTLY at
 * their factory. An order transferred to another factory has its goods there — listing it
 * at the origin factory too made the two factories' workers see each other's goods. Only
 * the history tabs (`done`/`fixed`) still include orders that originated at the factory.
 */
type Filter = Record<string, unknown>;
const svc = Object.create(FulfillmentTaskService.prototype) as {
  buildMyTaskBase: (stage: FulfillmentStage, factoryId?: string, range?: Record<string, string>) => Filter;
  applyTabFilter: (base: Filter, tab: string, stage: FulfillmentStage, userId: string) => Filter;
};

const STAGE = FulfillmentStage.Pack;
const base = () => svc.buildMyTaskBase(STAGE, 'F1');
const tab = (name: string) => svc.applyTabFilter(base(), name, STAGE, 'u1');
const json = (f: Filter) => JSON.stringify(f);

describe('My Tasks factory scope', () => {
  it('base is factoryId equality — no originalFactoryId', () => {
    const f = base();
    expect(f.factoryId).toBe('F1');
    expect(f.$or).toBeUndefined();
    expect(json(f)).not.toContain('originalFactoryId');
  });

  it.each(['waiting', 'held', 'in-progress', 'rework', 'watching'])(
    'work tab %s only lists orders currently at the factory',
    (name) => {
      const f = tab(name);
      expect(json(f)).toContain('"factoryId":"F1"');
      expect(json(f)).not.toContain('originalFactoryId');
    },
  );

  it.each(['done', 'fixed'])('history tab %s also lists orders that originated at the factory', (name) => {
    const f = tab(name);
    expect(f.factoryId).toBeUndefined();
    const ors = [f.$or, ...((f.$and as Filter[] | undefined) ?? []).map((c) => c.$or)];
    expect(ors).toContainEqual([{ factoryId: 'F1' }, { originalFactoryId: 'F1' }]);
  });

  it('widening for history does not mutate the shared base', () => {
    const b = base();
    svc.applyTabFilter(b, 'done', STAGE, 'u1');
    expect(b.factoryId).toBe('F1');
    expect(b.$or).toBeUndefined();
  });

  it('history tab keeps its own stage conditions alongside the widened scope', () => {
    const f = tab('done');
    expect(f[`fulfillmentStages.${STAGE}.completedAt`]).toEqual({ $exists: true, $ne: null });
    expect(f.readyForFulfill).toBe(true);
  });
});
