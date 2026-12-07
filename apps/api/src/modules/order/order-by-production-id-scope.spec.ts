import { NotFoundException } from '@nestjs/common';
import { RoleType } from 'shared';

import { OrderService } from './order.service';

/**
 * Barcode scan lookup (`GET /orders/by-production-id/:code`) for a Fulfillment worker:
 * only orders CURRENTLY at the worker's factory (07/12/2026). An order transferred to the
 * other factory has its goods there, so the origin factory gets the same 404 as any order
 * outside its factory.
 */
const make = (doc: Record<string, unknown> | null) => {
  const svc = Object.create(OrderService.prototype) as {
    orderModel: unknown;
    getByProductionId: (code: string, role?: RoleType, userId?: string, factoryId?: string) => Promise<unknown>;
  };
  const chain = {
    populate: () => chain,
    lean: () => Promise.resolve(doc),
  };
  svc.orderModel = { findOne: () => chain };
  return svc;
};

describe('getByProductionId factory scope for Fulfillment', () => {
  it('finds an order currently at the worker factory', async () => {
    const svc = make({ productionId: 'AB-1', factoryId: 'F1', originalFactoryId: 'F2' });
    await expect(svc.getByProductionId('AB-1', RoleType.Fulfillment, 'u1', 'F1')).resolves.toMatchObject({
      success: true,
    });
  });

  it('rejects an order transferred away from the worker factory', async () => {
    const svc = make({ productionId: 'AB-1', factoryId: 'F2', originalFactoryId: 'F1' });
    await expect(svc.getByProductionId('AB-1', RoleType.Fulfillment, 'u1', 'F1')).rejects.toBeInstanceOf(
      NotFoundException,
    );
  });

  it('rejects when the worker has no factory', async () => {
    const svc = make({ productionId: 'AB-1', factoryId: 'F1', originalFactoryId: 'F1' });
    await expect(svc.getByProductionId('AB-1', RoleType.Fulfillment, 'u1', undefined)).rejects.toBeInstanceOf(
      NotFoundException,
    );
  });

  it('other roles are not factory-locked', async () => {
    const svc = make({ productionId: 'AB-1', factoryId: 'F2', originalFactoryId: 'F1' });
    await expect(svc.getByProductionId('AB-1', RoleType.Admin)).resolves.toMatchObject({ success: true });
  });
});
