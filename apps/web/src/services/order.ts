import type {
  ApplyCuttingFilesDto,
  AutoAssignApplyDto,
  AutoAssignPreviewDto,
  BulkAssignDesignerDto,
  BulkAssignDesignerPreviewDto,
  BulkAssignOrderDto,
  BulkHoldOrderDto,
  BulkTransferOrderDto,
  BulkUpdateOrderFieldDto,
  CancelOrderDto,
  ChangeOrderProductDto,
  ClaimDesignerTasksDto,
  ExportShippingLabelsDto,
  GetBarcodeLabelsDto,
  GetShippingLabelsDto,
  HoldOrderDto,
  ImportFromOnosPodDto,
  ImportProductionOrdersDto,
  ImportReworkOrdersDto,
  PreviewCuttingFilesDto,
  SetProductionErrorDto,
  TransferOrderDto,
  UpdateOrderDesignDto,
  UpdateOrderFieldDto,
} from 'shared';

import { callApi } from '../apis';
import { CONFIG } from '../constants';

const getOrders = (query: string = '') => {
  return callApi(`/${CONFIG.API_VERSION}/orders${query}`, 'get');
};

const getOrdersByIds = (query: string = '') => {
  return callApi(`/${CONFIG.API_VERSION}/orders/by-ids${query}`, 'get');
};

// Dữ liệu tem barcode xưởng — nút "In tem barcode" ở thanh bulk (Orders.md §16.7).
const getBarcodeLabels = (data: GetBarcodeLabelsDto) => {
  return callApi(`/${CONFIG.API_VERSION}/orders/barcode-labels`, 'post', data);
};

// Dữ liệu label giao hàng 4×6in — menu "..." + thanh bulk (Orders.md §16.8).
const getShippingLabels = (data: GetShippingLabelsDto) => {
  return callApi(`/${CONFIG.API_VERSION}/orders/shipping-labels`, 'post', data);
};

// Xuất PDF gộp label THẬT của carrier (VNP/khách cấp) — nút "Xuất PDF label"
// ở thanh bulk (Orders.md §16.9). BE tải file label + ghép, trả base64.
const exportShippingLabelsPdf = (data: ExportShippingLabelsDto) => {
  return callApi(`/${CONFIG.API_VERSION}/orders/shipping-labels/export-pdf`, 'post', data);
};

// Drill-down dashboard — KHÔNG scoping theo role (mọi role thấy cùng tập đơn).
const getOverviewList = (query: string = '') => {
  return callApi(`/${CONFIG.API_VERSION}/orders/overview-list${query}`, 'get');
};

const importOrders = (data: ImportProductionOrdersDto) => {
  return callApi(`/${CONFIG.API_VERSION}/orders/import`, 'post', data);
};

const importRework = (data: ImportReworkOrdersDto) => {
  return callApi(`/${CONFIG.API_VERSION}/orders/import-rework`, 'post', data);
};

const importFromOnosPod = (data: ImportFromOnosPodDto = {}) => {
  return callApi(`/${CONFIG.API_VERSION}/orders/import-from-onospod`, 'post', data);
};

const deleteOrder = (id: string) => {
  return callApi(`/${CONFIG.API_VERSION}/orders/${id}`, 'delete');
};

const getDashboard = (query: string = '') => {
  return callApi(`/${CONFIG.API_VERSION}/orders/dashboard${query}`, 'get');
};

const updateField = (id: string, data: UpdateOrderFieldDto) => {
  return callApi(`/${CONFIG.API_VERSION}/orders/${id}/field`, 'patch', data);
};

const resolveError = (id: string) => {
  return callApi(`/${CONFIG.API_VERSION}/orders/${id}/resolve-error`, 'post');
};

const bulkResolveError = (ids: string[]) => {
  return callApi(`/${CONFIG.API_VERSION}/orders/bulk-resolve-error`, 'post', { ids });
};

const bulkUpdateField = (data: BulkUpdateOrderFieldDto) => {
  return callApi(`/${CONFIG.API_VERSION}/orders/bulk-field`, 'patch', data);
};

const getLogs = (id: string, query: string = '') => {
  return callApi(`/${CONFIG.API_VERSION}/orders/${id}/logs${query}`, 'get');
};

const getStatusOverview = (query: string = '') => {
  return callApi(`/${CONFIG.API_VERSION}/orders/status-overview${query}`, 'get');
};

const getImportSummary = (query: string = '') => {
  return callApi(`/${CONFIG.API_VERSION}/orders/import-summary${query}`, 'get');
};

const getOrdersGrouped = (query: string = '') => {
  return callApi(`/${CONFIG.API_VERSION}/orders/grouped${query}`, 'get');
};

const getWorkshopFilters = (query: string = '') => {
  return callApi(`/${CONFIG.API_VERSION}/orders/workshop-filters${query}`, 'get');
};

// Legacy daily report: items finished + packages handed over per VN day and seller.
const getDailyBySeller = (query: string) => callApi(`/${CONFIG.API_VERSION}/orders/daily-by-seller${query}`, 'get');

// Stale-order cleanup (Orders.md §23b, SuperAdmin).
const getStaleOpen = (query: string = '') => callApi(`/${CONFIG.API_VERSION}/orders/stale-open${query}`, 'get');
const previewStaleCleanup = (ids: string[]) => callApi(`/${CONFIG.API_VERSION}/orders/stale-open/preview`, 'post', { ids });
const runStaleCleanup = (ids: string[], reason: string) =>
  callApi(`/${CONFIG.API_VERSION}/orders/stale-open/complete`, 'post', { ids, reason });

// Return orders to the tool-check queue (ToolCheckWorkflow.md §2.4, SuperAdmin).
const getToolQueueReturn = (query: string = '') => callApi(`/${CONFIG.API_VERSION}/orders/tool-queue-return${query}`, 'get');
/** `includeAwaitingReview` lifts the "waiting for the reviewer" block for this preview/run only (ToolCheckWorkflow.md §2.4). */
const previewToolQueueReturn = (ids: string[], includeAwaitingReview = false) =>
  callApi(`/${CONFIG.API_VERSION}/orders/tool-queue-return/preview`, 'post', { ids, includeAwaitingReview });
const runToolQueueReturn = (ids: string[], reason: string, includeAwaitingReview = false) =>
  callApi(`/${CONFIG.API_VERSION}/orders/tool-queue-return/run`, 'post', { ids, reason, includeAwaitingReview });

const getFulfillmentStatusCounts = (query: string = '') => {
  return callApi(`/${CONFIG.API_VERSION}/orders/fulfillment-status-counts${query}`, 'get');
};

const getFactoryOverview = (query: string = '') => {
  return callApi(`/${CONFIG.API_VERSION}/orders/factory-overview${query}`, 'get');
};

const getLifecycleOverview = (query: string = '') => {
  return callApi(`/${CONFIG.API_VERSION}/orders/lifecycle-overview${query}`, 'get');
};

const getCancelledOrders = (query: string = '') => {
  return callApi(`/${CONFIG.API_VERSION}/orders/cancelled-list${query}`, 'get');
};

const getLifecycleTrack = (code: string) => {
  return callApi(`/${CONFIG.API_VERSION}/orders/lifecycle-track/${encodeURIComponent(code)}`, 'get');
};

const transferOrder = (id: string, data: TransferOrderDto) => {
  return callApi(`/${CONFIG.API_VERSION}/orders/${id}/transfer`, 'patch', data);
};

/** Đổi sản phẩm của 1 đơn đã map (Orders.md §28). */
const changeOrderProduct = (id: string, data: ChangeOrderProductDto) => {
  return callApi(`/${CONFIG.API_VERSION}/orders/${id}/product`, 'patch', data);
};

/** Tên sản phẩm bên Pod lúc mở hộp thoại "Đổi sản phẩm". */
const previewChangeOrderProduct = (id: string) => {
  return callApi(`/${CONFIG.API_VERSION}/orders/${id}/change-product/preview`, 'get');
};

const bulkTransferOrders = (data: BulkTransferOrderDto) => {
  return callApi(`/${CONFIG.API_VERSION}/orders/bulk-transfer`, 'patch', data);
};

const bulkAssignOrders = (data: BulkAssignOrderDto) => {
  return callApi(`/${CONFIG.API_VERSION}/orders/bulk-assign`, 'patch', data);
};

/** Nút "Tự động gán xưởng" trang Không xác định xưởng — re-map toàn bộ đơn unmapped theo Product Config hiện tại. */
const remapUnmappedOrders = () => {
  return callApi(`/${CONFIG.API_VERSION}/orders/remap-unmapped`, 'post');
};

const backfillFabric = () => {
  return callApi(`/${CONFIG.API_VERSION}/orders/backfill-fabric`, 'post');
};

const exportOrders = (query: string = '') => {
  return callApi(`/${CONFIG.API_VERSION}/orders/export${query}`, 'get');
};

const getDesignerBreakdown = (query: string = '') => {
  return callApi(`/${CONFIG.API_VERSION}/orders/designer-breakdown${query}`, 'get');
};

const getDesignerBacklog = () => {
  return callApi(`/${CONFIG.API_VERSION}/orders/designer-backlog`, 'get');
};

const bulkAssignDesignerPreview = (data: BulkAssignDesignerPreviewDto) => {
  return callApi(`/${CONFIG.API_VERSION}/orders/bulk-assign-designer-preview`, 'post', data);
};

const bulkAssignDesigner = (data: BulkAssignDesignerDto) => {
  return callApi(`/${CONFIG.API_VERSION}/orders/bulk-assign-designer`, 'post', data);
};

const claimDesignerTasks = (data: ClaimDesignerTasksDto) => {
  return callApi(`/${CONFIG.API_VERSION}/orders/claim-designer-tasks`, 'post', data);
};

const autoAssignPreview = (data: AutoAssignPreviewDto) => {
  return callApi(`/${CONFIG.API_VERSION}/orders/auto-assign-preview`, 'post', data);
};

const autoAssignApply = (data: AutoAssignApplyDto) => {
  return callApi(`/${CONFIG.API_VERSION}/orders/auto-assign-apply`, 'post', data);
};

const setProductionError = (id: string, data: SetProductionErrorDto) => {
  return callApi(`/${CONFIG.API_VERSION}/orders/${id}/set-production-error`, 'post', data);
};

const getErrorLog = (query: string = '') => {
  return callApi(`/${CONFIG.API_VERSION}/orders/error-log${query}`, 'get');
};

/** Trang "Đơn Làm ngay" (Orders.md §17.6) — `query` dạng `?factoryId=...` hoặc rỗng. */
const getUrgentOrders = (query: string = '') => {
  return callApi(`/${CONFIG.API_VERSION}/orders/urgent${query}`, 'get');
};

const getByProductionId = (code: string) => {
  return callApi(`/${CONFIG.API_VERSION}/orders/by-production-id/${encodeURIComponent(code)}`, 'get');
};

const checkPendingDesigns = (ids: string[]) => {
  return callApi(`/${CONFIG.API_VERSION}/orders/check-pending`, 'post', { ids });
};

const ensurePreview = (sourceUrl: string) => {
  return callApi(`/${CONFIG.API_VERSION}/design-image/ensure-preview`, 'post', { sourceUrl });
};

const previewCuttingFiles = (data: PreviewCuttingFilesDto) => {
  return callApi(`/${CONFIG.API_VERSION}/orders/cutting-files/preview`, 'post', data);
};

const applyCuttingFiles = (data: ApplyCuttingFilesDto) => {
  return callApi(`/${CONFIG.API_VERSION}/orders/cutting-files/apply`, 'post', data);
};

const cancelOrder = (id: string, data: CancelOrderDto) => {
  return callApi(`/${CONFIG.API_VERSION}/orders/${id}/cancel`, 'post', data);
};

/** Chuyển hoàn thành — SuperAdmin ép đơn về đã hoàn thành sản xuất (Orders.md §23). */
const forceCompleteOrder = (id: string) => {
  return callApi(`/${CONFIG.API_VERSION}/orders/${id}/force-complete`, 'post', {});
};

const holdOrder = (id: string, data: HoldOrderDto) => {
  return callApi(`/${CONFIG.API_VERSION}/orders/${id}/hold`, 'post', data);
};

const unholdOrder = (id: string) => {
  return callApi(`/${CONFIG.API_VERSION}/orders/${id}/unhold`, 'post', {});
};

const checkDesignFromOnospod = (id: string) => {
  return callApi(`/${CONFIG.API_VERSION}/orders/${id}/check-design-from-onospod`, 'post', {});
};

/** Báo lỗi file cho khách qua OnosPod (Orders.md §9f) — `form` gồm `description` + `file` (ảnh, tuỳ chọn). */
const createOnospodIssue = (id: string, form: FormData) => {
  return callApi(`/${CONFIG.API_VERSION}/orders/${id}/onospod-issue`, 'post', form, 'upload');
};

const getOnospodIssues = (id: string) => {
  return callApi(`/${CONFIG.API_VERSION}/orders/${id}/onospod-issues`, 'get');
};

const bulkCheckDesignFromOnospod = (ids: string[]) => {
  return callApi(`/${CONFIG.API_VERSION}/orders/bulk-check-design-from-onospod`, 'patch', { ids });
};

const bulkHold = (data: BulkHoldOrderDto) => {
  return callApi(`/${CONFIG.API_VERSION}/orders/bulk-hold`, 'patch', data);
};

/** Soát xong đơn In trả về (tab Soát tool) — đẩy về designer / auto-gán / backlog "Cần gán". */
const markToolCheckDone = (id: string) => {
  return callApi(`/${CONFIG.API_VERSION}/orders/${id}/tool-check-done`, 'post', {});
};

const updateOrderDesign = (id: string, data: UpdateOrderDesignDto) => {
  return callApi(`/${CONFIG.API_VERSION}/orders/${id}/design`, 'patch', data);
};

// Undo of a mistaken bulk edit (Orders.md §27, SuperAdmin).
const previewBulkUndo = (data: object) => callApi(`/${CONFIG.API_VERSION}/orders/bulk-undo/preview`, 'post', data);
const runBulkUndo = (data: object) => callApi(`/${CONFIG.API_VERSION}/orders/bulk-undo/run`, 'post', data);

export const order = {
  getOrders,
  getOrdersByIds,
  getBarcodeLabels,
  getShippingLabels,
  exportShippingLabelsPdf,
  getOverviewList,
  importOrders,
  importRework,
  importFromOnosPod,
  deleteOrder,
  getDashboard,
  updateField,
  resolveError,
  bulkResolveError,
  bulkUpdateField,
  getLogs,
  getStatusOverview,
  getImportSummary,
  getOrdersGrouped,
  getWorkshopFilters,
  getFulfillmentStatusCounts,
  getDailyBySeller,
  getStaleOpen,
  previewStaleCleanup,
  runStaleCleanup,
  getToolQueueReturn,
  previewToolQueueReturn,
  runToolQueueReturn,
  getFactoryOverview,
  getLifecycleOverview,
  getCancelledOrders,
  getLifecycleTrack,
  transferOrder,
  changeOrderProduct,
  previewChangeOrderProduct,
  bulkTransferOrders,
  bulkAssignOrders,
  remapUnmappedOrders,
  backfillFabric,
  exportOrders,
  getDesignerBreakdown,
  getDesignerBacklog,
  bulkAssignDesignerPreview,
  bulkAssignDesigner,
  claimDesignerTasks,
  autoAssignPreview,
  autoAssignApply,
  setProductionError,
  getErrorLog,
  getUrgentOrders,
  getByProductionId,
  checkPendingDesigns,
  ensurePreview,
  previewCuttingFiles,
  applyCuttingFiles,
  cancelOrder,
  forceCompleteOrder,
  holdOrder,
  unholdOrder,
  checkDesignFromOnospod,
  createOnospodIssue,
  getOnospodIssues,
  bulkCheckDesignFromOnospod,
  bulkHold,
  markToolCheckDone,
  updateOrderDesign,
  previewBulkUndo,
  runBulkUndo,
};
