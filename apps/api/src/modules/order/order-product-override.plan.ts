/**
 * Đơn đã ĐỔI SẢN PHẨM TAY trên fac (Orders.md §28) gặp lại import OnosPod.
 * Hàm thuần, spec chạy không cần DB.
 *
 * Pod KHÔNG cho biết sản phẩm đổi lúc nào (`mrp_updated_at` đổi theo mọi cập
 * nhật, `mrp_log` chỉ ghi trạng thái) nên không so giờ được. Thay vào đó lúc
 * sửa tay ta chụp `podTypeAtChange` = tên sản phẩm bên Pod ngay lúc đó, rồi mỗi
 * lượt import so 3 giá trị:
 *
 * | Pod mới                      | Kết luận                        | Xử lý                                    |
 * | ---------------------------- | ------------------------------- | ---------------------------------------- |
 * | trống / = mốc                | Pod chưa đổi                    | `keep` — giữ sản phẩm fac, không log      |
 * | = sản phẩm fac               | Pod đã sửa giống mình           | `converged` — xoá cờ, đồng bộ như thường  |
 * | ≠ mốc, ≠ fac, chưa vào In    | Pod đổi SAU lần sửa tay → mới hơn | `pod-newer-apply` — theo Pod, xoá cờ, log |
 * | ≠ mốc, ≠ fac, đã vào In      | như trên nhưng đơn đang chạy    | `pod-newer-warn` — giữ fac, log 1 lần     |
 */

export type ProductOverrideInput = {
  /** `type` từ dòng import (tên sản phẩm bên Pod lúc này). */
  incomingType?: string | null;
  /** `type` đang lưu trên đơn (sản phẩm đã đổi tay). */
  currentType?: string | null;
  podTypeAtChange?: string | null;
  /** Tên Pod đã cảnh báo ở lượt trước — cùng tên thì không log lại. */
  conflictPodType?: string | null;
  /** Công đoạn In đã bắt đầu / xong. */
  printStarted: boolean;
};

export type ProductOverrideDecision =
  | { kind: 'keep' }
  | { kind: 'converged' }
  | { kind: 'pod-newer-apply' }
  | { kind: 'pod-newer-warn'; alreadyWarned: boolean };

const norm = (s?: string | null): string => (s ?? '').trim().toLowerCase();

export function decideProductOverride(input: ProductOverrideInput): ProductOverrideDecision {
  const incoming = norm(input.incomingType);
  // Dòng import thiếu tên sản phẩm → không có gì để so, giữ bản sửa tay.
  if (!incoming) return { kind: 'keep' };
  if (incoming === norm(input.currentType)) return { kind: 'converged' };
  // Mốc trống (đơn đổi tay trước khi có mốc) → không chứng minh được Pod mới hơn.
  const base = norm(input.podTypeAtChange);
  if (!base || incoming === base) return { kind: 'keep' };
  if (!input.printStarted) return { kind: 'pod-newer-apply' };

  return { kind: 'pod-newer-warn', alreadyWarned: incoming === norm(input.conflictPodType) };
}

/**
 * Trường sản phẩm mà import KHÔNG được ghi khi giữ bản sửa tay (`keep` /
 * `pod-newer-warn`). `baseCost` chỉ giữ khi lần sửa tay có đổi giá vốn.
 */
export const PRODUCT_OVERRIDE_FIELDS = [
  'type',
  'isMapped',
  'productConfigId',
  'factoryId',
  'machineTypeId',
  'productLine',
] as const;

export function stripOverriddenFields(data: Record<string, unknown>, baseCostChanged?: boolean): void {
  for (const k of PRODUCT_OVERRIDE_FIELDS) delete data[k];
  if (baseCostChanged) delete data.baseCost;
}

/** Công đoạn In đã chạm tới chưa — cùng luật `printStarted` của đồng bộ đơn §9e. */
export function isPrintStarted(print?: { firstStartedAt?: unknown; startedAt?: unknown; completedAt?: unknown } | null): boolean {
  return !!(print?.firstStartedAt || print?.startedAt || print?.completedAt);
}

/**
 * Đồng bộ đơn theo app (§9e) bỏ qua đơn có tên Pod ≠ tên fac (`product-changed`).
 * Đơn đổi tay mà Pod vẫn giữ tên lúc sửa (= mốc) KHÔNG phải lệch thật — coi như
 * cùng sản phẩm để design/size vẫn được đồng bộ.
 */
export function sameProductForResync(podType?: string | null, facType?: string | null, podTypeAtChange?: string | null): boolean {
  const p = norm(podType);
  if (p === norm(facType)) return true;

  return !!p && p === norm(podTypeAtChange);
}
