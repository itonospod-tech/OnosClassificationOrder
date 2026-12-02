import { ForbiddenException } from '@nestjs/common';
import { RoleType } from 'shared';

import { OrderService } from './order.service';

/**
 * PR #77 debt D13: who may read ONE order — `GET /orders/:id` (getOrderById) and `GET /orders/:id/logs`
 * (getLogs) share `assertCanReadOrder`. Designer: an order they hold. Fulfillment: an order of their factory,
 * now or originally (transferred out) — the scan page's rule. Every other role: unchanged, no per-order check.
 */
const TN = 'F-TN';
const ML = 'F-ML';
const orders: Record<string, Record<string, unknown>> = {
  sameFactory: { _id: 'O1', factoryId: TN, originalFactoryId: TN, assignee: 'D1' },
  transferredOut: { _id: 'O2', factoryId: ML, originalFactoryId: TN, assignee: 'D2' },
  otherFactory: { _id: 'O3', factoryId: ML, originalFactoryId: ML, assignee: 'D2' },
};

function service(doc: Record<string, unknown> | null) {
  const svc = Object.create(OrderService.prototype) as unknown as Record<string, unknown> & {
    getOrderById: OrderService['getOrderById'];
    getLogs: OrderService['getLogs'];
  };
  const chain = { populate: () => chain, lean: () => Promise.resolve(doc) };
  svc.orderModel = { findById: () => chain };
  svc.orderLogService = { listByOrder: () => Promise.resolve({ success: true, data: [], total: 0 }) };
  svc.userModel = { find: () => ({ lean: () => Promise.resolve([]) }) };
  return svc;
}
const LOGS_DTO = { page: 1, limit: 50 } as never;

async function canRead(doc: Record<string, unknown>, role: RoleType, userId?: string, factoryId?: string) {
  const allowed = async (p: Promise<unknown>): Promise<boolean> => {
    try {
      await p;
      return true;
    } catch (e) {
      if (e instanceof ForbiddenException) return false;
      throw e;
    }
  };
  const detail = await allowed(service(doc).getOrderById(String(doc._id), role, userId, factoryId));
  const logs = await allowed(service(doc).getLogs(String(doc._id), LOGS_DTO, role, userId, factoryId));
  expect(logs).toBe(detail); // detail and history always answer the same
  return detail;
}

describe('Fulfillment — locked to its factory (current or original), detail AND history', () => {
  it('order of its factory → allowed', async () => {
    expect(await canRead(orders.sameFactory, RoleType.Fulfillment, 'W1', TN)).toBe(true);
  });
  it('order transferred out of its factory (originalFactoryId = its factory) → allowed', async () => {
    expect(await canRead(orders.transferredOut, RoleType.Fulfillment, 'W1', TN)).toBe(true);
  });
  it('order transferred INTO its factory → allowed (current factory)', async () => {
    expect(await canRead(orders.transferredOut, RoleType.Fulfillment, 'W2', ML)).toBe(true);
  });
  it('order of another factory → 403', async () => {
    expect(await canRead(orders.otherFactory, RoleType.Fulfillment, 'W1', TN)).toBe(false);
  });
  it('Fulfillment account without a factory → 403 (never "all factories")', async () => {
    expect(await canRead(orders.sameFactory, RoleType.Fulfillment, 'W1', undefined)).toBe(false);
  });
});

describe('Designer — unchanged rule: only an order they hold', () => {
  it('own order → allowed; someone else’s → 403', async () => {
    expect(await canRead(orders.sameFactory, RoleType.Designer, 'D1')).toBe(true);
    expect(await canRead(orders.otherFactory, RoleType.Designer, 'D1')).toBe(false);
  });
});

describe('other roles — not affected (no per-order check)', () => {
  for (const role of [RoleType.SuperAdmin, RoleType.Admin, RoleType.Manager, RoleType.Support, RoleType.DesignerLeader]) {
    it(`${role}: any order, any factory`, async () => {
      for (const doc of Object.values(orders)) expect(await canRead(doc, role, 'U1', TN)).toBe(true);
    });
  }
});
