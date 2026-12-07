import { OrderService } from './order.service';

jest.mock('../../utils/excluded-factory', () => ({
  ...jest.requireActual('../../utils/excluded-factory'),
  getExcludedFactoryIdSync: () => null,
}));
jest.mock('../../utils/merged-flow-factory', () => ({
  ...jest.requireActual('../../utils/merged-flow-factory'),
  getFactorySkipToolCheckSync: () => false,
}));

/**
 * Nút "Đổi sản phẩm" + import gặp đơn đã đổi tay (Orders.md §28).
 * Ca thật 02/12/2026: MT-63743-24537 Satin Long-Sleeve (LPJM, ML) → Short-Sleeve (SPJM, TN).
 */
const ML = 'ML-FACTORY';
const TN = 'TN-FACTORY';
const LONG = 'All-Over Print Satin Long-Sleeve Pajama Set';
const SHORT = 'All-Over Print Satin Short-Sleeve Pajama Set';
const THIRD = "All-over Print Men's Satin Short-sleeve Pajamas Set";

const LONG_PC = {
  _id: 'PC-LONG',
  fullName: LONG,
  factoryId: ML,
  machineTypeId: 'MT-1',
  fabricType: 'lua-van-go',
  machineNumber: 'machine-27',
  designReviewCode: 'LPJM',
  sku: 'PIMA-LNG-BORDER',
  variations: [{ sku: 'PIMA-LNG-BORDER-L', cost: 12.09 }],
};
const SHORT_PC = {
  _id: 'PC-SHORT',
  fullName: SHORT,
  factoryId: TN,
  machineTypeId: 'MT-1',
  fabricType: 'lua-van-go',
  machineNumber: 'machine-27',
  productLine: '3d',
  designReviewCode: 'SPJM',
  sku: 'PIMA-SHORT-BOR',
  variations: [
    { sku: 'PIMA-SHORT-BOR-XL', cost: 11.99 },
    { sku: 'PIMA-SHORT-BOR-L', cost: 11.49 },
  ],
};
const THIRD_PC = { ...SHORT_PC, _id: 'PC-THIRD', fullName: THIRD, factoryId: ML, designReviewCode: 'SPJMNAM' };
const CONFIGS = [LONG_PC, SHORT_PC, THIRD_PC];

type Doc = Record<string, unknown>;

/** Promise có thêm `.lean()` — service lúc `await` thẳng, lúc gọi `.lean()`. */
const q = <T>(v: T) => Object.assign(Promise.resolve(v), { lean: () => Promise.resolve(v), select: () => q(v) });

function makeSvc(order: Doc, opts: { podType?: string | null; podOk?: boolean } = {}) {
  const updates: Array<{ filter: Doc; update: Doc }> = [];
  const logs: Doc[] = [];
  let current: Doc = { ...order };
  const byName = (name: string) => CONFIGS.find((c) => c.fullName.toLowerCase() === name.trim().toLowerCase());
  const svc = Object.create(OrderService.prototype) as unknown as Record<string, unknown> &
    Pick<OrderService, 'changeOrderProduct' | 'importOrders'>;
  svc.orderModel = {
    db: {},
    findById: () => q({ ...current }),
    findOne: () => q({ ...current }),
    findOneAndUpdate: (filter: Doc, update: Doc) => {
      updates.push({ filter, update });
      const set = (update.$set ?? {}) as Doc;
      current = { ...current };
      for (const [k, v] of Object.entries(set)) {
        if (k.includes('.')) {
          const [a, b] = k.split('.');
          current[a] = { ...((current[a] as Doc) ?? {}), [b]: v };
        } else current[k] = v;
      }
      for (const k of Object.keys((update.$unset ?? {}) as Doc)) delete current[k];
      return q({ ...current });
    },
  };
  svc.productConfigRepository = {
    findOne: (f: Doc) =>
      Promise.resolve(
        f._id ? CONFIGS.find((c) => c._id === f._id) ?? null : byName(String((f.fullName as { $regex: string }).$regex).replace(/^\^|\$$/g, '').replace(/\\/g, '')) ?? null,
      ),
    findAll: (f: Doc) => {
      const name = String((f.fullName as { $regex: string }).$regex).replace(/^\^|\$$/g, '').replace(/\\/g, '');
      const pc = byName(name);
      return Promise.resolve(pc ? [pc] : []);
    },
  };
  svc.onospodOrderLookupService = {
    lookupPodProductType: jest.fn(() =>
      Promise.resolve(opts.podOk === false ? { ok: false } : { ok: true, podType: opts.podType ?? null }),
    ),
  };
  svc.customerAssignmentService = {
    getImportOverride: () => Promise.resolve({ enabled: false, map: new Map() }),
    getPriorityImportOverride: () => Promise.resolve({ enabled: false, map: new Map() }),
  };
  svc.orderLogService = {
    write: (r: Doc) => logs.push(r),
    writeMany: (rs: Doc[]) => logs.push(...rs),
  };
  svc.invalidateListCache = () => Promise.resolve();
  svc.toolQueueContext = () => Promise.resolve({ excludedId: null, skipIds: new Set(), gate: { includeAwaitingReview: true } });
  svc.clearToolResultIfStillEligible = jest.fn(() => {
    current = { ...current, toolResult: null };
    return Promise.resolve(true);
  });
  svc.logger = { info: () => undefined };

  return { svc, updates, logs, current: () => current };
}

const MT_ORDER: Doc = {
  _id: 'IBALEKYGRNQM35MX',
  productionId: 'MT-63743-24537',
  onospodOrderId: 'POD-1',
  type: LONG,
  productConfigId: 'PC-LONG',
  factoryId: ML,
  originalFactoryId: ML,
  machineTypeId: 'MT-1',
  fabricType: 'lua-van-go',
  machineNumber: 'machine-27',
  size: 'L',
  baseCost: 12.09,
  designerStatus: 'unassigned',
  toolResult: 'has-tool',
};

const DTO = { productConfigId: 'PC-SHORT', reason: 'khách đổi sku', moveFactory: true, updateBaseCost: false };

describe('changeOrderProduct', () => {
  it('đổi đủ nhóm trường sản phẩm + xưởng, chụp mốc Pod, ghi log change_product', async () => {
    const { svc, updates, logs, current } = makeSvc(MT_ORDER, { podType: LONG });
    const res = await svc.changeOrderProduct('IBALEKYGRNQM35MX', DTO);

    expect(updates[0].filter).toEqual({ _id: 'IBALEKYGRNQM35MX', type: LONG });
    const after = current();
    expect(after).toMatchObject({
      type: SHORT,
      productConfigId: 'PC-SHORT',
      isMapped: true,
      factoryId: TN,
      originalFactoryId: TN,
      productLine: '3d',
      baseCost: 12.09,
    });
    expect(after.productOverride).toMatchObject({ podTypeAtChange: LONG, baseCostChanged: false, conflictPodType: null });
    expect(logs[0]).toMatchObject({
      action: 'change_product',
      field: 'product',
      before: { type: LONG, productConfigId: 'PC-LONG', factoryId: ML, originalFactoryId: ML },
      after: { type: SHORT, productConfigId: 'PC-SHORT', factoryId: TN, reason: 'khách đổi sku', podTypeAtChange: LONG },
    });
    expect(res).toMatchObject({ toolCodeBefore: 'LPJM', toolCodeAfter: 'SPJM', podType: LONG });
  });

  it('mã tool đổi + đơn còn trả về tool được → xoá kết quả tool', async () => {
    const { svc } = makeSvc(MT_ORDER, { podType: LONG });
    const res = await svc.changeOrderProduct('IBALEKYGRNQM35MX', DTO);
    expect(svc.clearToolResultIfStillEligible).toHaveBeenCalled();
    expect(res).toMatchObject({ toolReset: true, toolBlock: null });
  });

  it('mã tool đổi nhưng đơn đã giao designer → không đụng tool, báo toolBlock', async () => {
    const { svc } = makeSvc({ ...MT_ORDER, designerStatus: 'assigned' }, { podType: LONG });
    const res = await svc.changeOrderProduct('IBALEKYGRNQM35MX', DTO);
    expect(svc.clearToolResultIfStillEligible).not.toHaveBeenCalled();
    expect(res).toMatchObject({ toolReset: false, toolBlock: 'designer-assigned' });
  });

  it('tool chưa soát (toolResult trống) → không cần làm gì, không báo', async () => {
    const { svc } = makeSvc({ ...MT_ORDER, toolResult: '' }, { podType: LONG });
    const res = await svc.changeOrderProduct('IBALEKYGRNQM35MX', DTO);
    expect(res).toMatchObject({ toolReset: false, toolBlock: null });
  });

  it('không tick chuyển xưởng → giữ factoryId; tick giá vốn → giá biến thể size L (không nhầm XL)', async () => {
    const { svc, current } = makeSvc(MT_ORDER, { podType: LONG });
    await svc.changeOrderProduct('IBALEKYGRNQM35MX', { ...DTO, moveFactory: false, updateBaseCost: true });
    expect(current()).toMatchObject({ factoryId: ML, originalFactoryId: TN, baseCost: 11.49 });
    expect(current().productOverride).toMatchObject({ baseCostChanged: true });
  });

  it('tra Pod lỗi → mốc lấy tên đang lưu trên đơn', async () => {
    const { svc, current } = makeSvc(MT_ORDER, { podOk: false });
    const res = await svc.changeOrderProduct('IBALEKYGRNQM35MX', DTO);
    expect(res.podType).toBeNull();
    expect(current().productOverride).toMatchObject({ podTypeAtChange: LONG });
  });

  it('đơn không từ Pod → không tra Pod', async () => {
    const { svc } = makeSvc({ ...MT_ORDER, onospodOrderId: undefined });
    await svc.changeOrderProduct('IBALEKYGRNQM35MX', DTO);
    expect((svc.onospodOrderLookupService as { lookupPodProductType: jest.Mock }).lookupPodProductType).not.toHaveBeenCalled();
  });

  it.each([
    [{ cancelledAt: new Date() }, /hủy/],
    [{ fulfillmentCompletedAt: new Date() }, /hoàn thành/],
    [{ type: SHORT, productConfigId: 'PC-SHORT' }, /đã là sản phẩm này/],
  ])('chặn %p', async (patch, msg) => {
    const { svc, updates } = makeSvc({ ...MT_ORDER, ...patch });
    await expect(svc.changeOrderProduct('IBALEKYGRNQM35MX', DTO)).rejects.toThrow(msg);
    expect(updates).toHaveLength(0);
  });
});

describe('importOrders gặp đơn đã đổi sản phẩm tay', () => {
  const OVERRIDDEN: Doc = {
    ...MT_ORDER,
    type: SHORT,
    productConfigId: 'PC-SHORT',
    factoryId: TN,
    originalFactoryId: TN,
    productOverride: { changedAt: new Date(), podTypeAtChange: LONG, baseCostChanged: false, conflictPodType: null },
  };
  const row = (type: string) => ({ productionId: 'MT-63743-24537', type, size: 'L', baseCost: 12.09, onospodOrderId: 'POD-1' });
  const importSet = (u: Array<{ update: Doc }>) => u[0].update.$set as Doc;

  it('Pod chưa đổi → không ghi đè sản phẩm/xưởng, không log lệch', async () => {
    const { svc, updates, current, logs } = makeSvc(OVERRIDDEN);
    await svc.importOrders({ rows: [row(LONG)] } as never);
    expect(importSet(updates)).not.toHaveProperty('type');
    expect(importSet(updates)).not.toHaveProperty('factoryId');
    expect(importSet(updates)).not.toHaveProperty('productConfigId');
    expect(current()).toMatchObject({ type: SHORT, factoryId: TN, productConfigId: 'PC-SHORT' });
    expect(current().productOverride).toBeTruthy();
    expect(logs.filter((l) => l.field === 'type' || l.field === 'product')).toHaveLength(0);
  });

  it('Pod đã sửa giống fac → xoá cờ', async () => {
    const { svc, updates, current } = makeSvc(OVERRIDDEN);
    await svc.importOrders({ rows: [row(SHORT)] } as never);
    expect(updates[0].update.$unset).toEqual({ productOverride: '' });
    expect(current().productOverride).toBeUndefined();
    expect(current().type).toBe(SHORT);
  });

  it('Pod đổi SAU lần sửa tay, đơn chưa vào In → theo Pod + log change_product', async () => {
    const { svc, current, logs } = makeSvc(OVERRIDDEN);
    await svc.importOrders({ rows: [row(THIRD)] } as never);
    expect(current()).toMatchObject({ type: THIRD, productConfigId: 'PC-THIRD', factoryId: ML });
    expect(current().productOverride).toBeUndefined();
    expect(logs).toEqual(expect.arrayContaining([expect.objectContaining({ action: 'change_product', field: 'product' })]));
  });

  it('Pod đổi SAU lần sửa tay, đơn đã vào In → giữ fac, log cảnh báo đúng 1 lần', async () => {
    const printed = { ...OVERRIDDEN, fulfillmentStages: { print: { firstStartedAt: new Date() } } };
    const { svc, current, logs } = makeSvc(printed);
    await svc.importOrders({ rows: [row(THIRD)] } as never);
    expect(current()).toMatchObject({ type: SHORT, factoryId: TN });
    expect((current().productOverride as Doc).conflictPodType).toBe(THIRD);
    await svc.importOrders({ rows: [row(THIRD)] } as never);
    expect(logs.filter((l) => l.field === 'product')).toHaveLength(1);
  });

  it('đơn thường (không cờ) vẫn import như cũ', async () => {
    const { svc, current } = makeSvc(MT_ORDER);
    await svc.importOrders({ rows: [row(THIRD)] } as never);
    expect(current()).toMatchObject({ type: THIRD, productConfigId: 'PC-THIRD', factoryId: ML });
  });
});
