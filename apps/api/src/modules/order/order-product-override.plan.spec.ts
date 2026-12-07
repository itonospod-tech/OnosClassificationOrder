import {
  decideProductOverride,
  isPrintStarted,
  sameProductForResync,
  stripOverriddenFields,
} from './order-product-override.plan';

const LONG = 'All-Over Print Satin Long-Sleeve Pajama Set';
const SHORT = 'All-Over Print Satin Short-Sleeve Pajama Set';
const THIRD = "All-over Print Men's Satin Short-sleeve Pajamas Set";

describe('decideProductOverride (Orders.md §28)', () => {
  const base = { currentType: SHORT, podTypeAtChange: LONG, printStarted: false };

  it('Pod chưa đổi (= mốc) → giữ sản phẩm fac', () => {
    expect(decideProductOverride({ ...base, incomingType: LONG })).toEqual({ kind: 'keep' });
  });

  it('dòng import thiếu tên sản phẩm → giữ', () => {
    expect(decideProductOverride({ ...base, incomingType: '  ' })).toEqual({ kind: 'keep' });
  });

  it('Pod đã sửa giống fac (khác hoa thường/khoảng trắng) → converged', () => {
    expect(decideProductOverride({ ...base, incomingType: ` ${SHORT.toUpperCase()} ` })).toEqual({ kind: 'converged' });
  });

  it('Pod đổi sang tên thứ ba, đơn chưa vào In → theo Pod', () => {
    expect(decideProductOverride({ ...base, incomingType: THIRD })).toEqual({ kind: 'pod-newer-apply' });
  });

  it('Pod đổi sang tên thứ ba, đơn đã vào In → cảnh báo, giữ fac', () => {
    expect(decideProductOverride({ ...base, incomingType: THIRD, printStarted: true })).toEqual({
      kind: 'pod-newer-warn',
      alreadyWarned: false,
    });
  });

  it('đã cảnh báo đúng tên này rồi → không log lại', () => {
    expect(decideProductOverride({ ...base, incomingType: THIRD, printStarted: true, conflictPodType: THIRD })).toEqual({
      kind: 'pod-newer-warn',
      alreadyWarned: true,
    });
  });

  it('không có mốc → không chứng minh được Pod mới hơn → giữ', () => {
    expect(decideProductOverride({ ...base, podTypeAtChange: null, incomingType: THIRD })).toEqual({ kind: 'keep' });
  });
});

describe('stripOverriddenFields', () => {
  const row = () => ({
    productionId: 'MT-1',
    type: LONG,
    isMapped: true,
    productConfigId: 'A',
    factoryId: 'ML',
    machineTypeId: 'M',
    productLine: '3d',
    baseCost: 12.09,
    designs: { front: 'x' },
  });

  it('bỏ nhóm trường sản phẩm, giữ phần còn lại', () => {
    const d: Record<string, unknown> = row();
    stripOverriddenFields(d);
    expect(d).toEqual({ productionId: 'MT-1', baseCost: 12.09, designs: { front: 'x' } });
  });

  it('giá vốn đổi tay → bỏ luôn baseCost', () => {
    const d: Record<string, unknown> = row();
    stripOverriddenFields(d, true);
    expect(d).not.toHaveProperty('baseCost');
  });
});

describe('isPrintStarted', () => {
  it.each([
    [undefined, false],
    [{}, false],
    [{ firstStartedAt: new Date() }, true],
    [{ completedAt: new Date() }, true],
  ])('%p → %p', (print, expected) => {
    expect(isPrintStarted(print)).toBe(expected);
  });
});

describe('sameProductForResync', () => {
  it('Pod giữ tên lúc sửa tay → không coi là đổi sản phẩm', () => {
    expect(sameProductForResync(LONG, SHORT, LONG)).toBe(true);
  });

  it('Pod khớp tên fac → cùng sản phẩm', () => {
    expect(sameProductForResync(SHORT, SHORT, LONG)).toBe(true);
  });

  it('Pod ra tên thứ ba → khác', () => {
    expect(sameProductForResync(THIRD, SHORT, LONG)).toBe(false);
  });

  it('đơn không đổi tay → so như cũ', () => {
    expect(sameProductForResync(LONG, SHORT, null)).toBe(false);
  });
});
