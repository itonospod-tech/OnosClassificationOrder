import { BadRequestException } from '@nestjs/common';
import axios from 'axios';

/**
 * Client GraphQL `qc.onospod.com` (`paginateMrpProduct`) dùng chung cho
 * `OnospodImportService` (import đơn To Do/Ready) và `OnospodHoldSyncService`
 * (đồng bộ giữ đơn, Orders.md §9d). CHỈ query đọc — không có mutation nào ở đây.
 */
export type OnospodQcConfig = { apiUrl: string; bearerToken: string };

export type MrpPaginate = {
  total_items?: number | null;
  current_page?: number | null;
  total_pages?: number | null;
};

export type MrpPageRequest = {
  operationName: string;
  query: string;
  variables: Record<string, unknown>;
};

/**
 * Gọi 1 trang `paginateMrpProduct`. Ném `BadRequestException` khi lỗi mạng/HTTP,
 * lỗi GraphQL, hoặc response thiếu `paginateMrpProduct` — message giữ nguyên như
 * bản cũ trong `OnospodImportService.fetchPage()`.
 */
export async function fetchMrpProductPage<T>(
  config: OnospodQcConfig,
  request: MrpPageRequest,
  page: number,
): Promise<{ items: T[]; paginate: MrpPaginate }> {
  let res;
  try {
    res = await axios.post(
      config.apiUrl,
      { operationName: request.operationName, variables: request.variables, query: request.query },
      {
        headers: {
          Authorization: `Bearer ${config.bearerToken}`,
          'Content-Type': 'application/json',
          // Gateway OnosPod (qc.onospod.com lẫn api.onospod.com) chặn 403 nếu
          // THIẾU header `origin` — verify bằng test gọi thật 2026-07-23, xem
          // comment `ONOSPOD_ORIGIN` ở `onospod-order-lookup.service.ts`.
          // KHÔNG liên quan token/password dù message dễ gây nhầm.
          Origin: 'https://qc.onospod.com',
          Referer: 'https://qc.onospod.com/',
        },
        timeout: 30_000,
      },
    );
  } catch (err) {
    const status = axios.isAxiosError(err) ? err.response?.status : undefined;
    const message = axios.isAxiosError(err) ? err.message : 'Unknown error';
    throw new BadRequestException(`Gọi OnosPod (page ${page}) thất bại: ${message}${status ? ` (HTTP ${status})` : ''}`);
  }

  const gqlErrors = res.data?.errors;
  if (Array.isArray(gqlErrors) && gqlErrors.length > 0) {
    throw new BadRequestException(`OnosPod trả lỗi: ${gqlErrors.map((e: { message?: string }) => e.message).join('; ')}`);
  }

  const result = res.data?.data?.paginateMrpProduct;
  if (!result) {
    throw new BadRequestException(`OnosPod không trả dữ liệu (page ${page}).`);
  }

  return { items: (result.items || []) as T[], paginate: result.paginate || {} };
}

const POD_PRODUCT_TYPE_QUERY = `query PodProductType($increment_id: String, $page_size: Int, $page: Int) {
  paginateMrpProduct(increment_id: $increment_id, page: $page, perpage: $page_size) {
    items {
      increment_id
      product_type {
        name
      }
    }
    paginate {
      total_items
      current_page
      total_pages
    }
  }
}`;

/**
 * Tên sản phẩm (`product_type.name` — đúng trường import ghi vào `order.type`)
 * của 1 item MRP bên Pod, tra trực tiếp theo `increment_id` = `productionId`.
 * Dùng làm mốc `podTypeAtChange` khi đổi sản phẩm tay (Orders.md §28).
 * Không có item khớp đúng mã → `null`. Lỗi mạng/token → ném (người gọi tự nuốt).
 */
export async function fetchPodProductType(config: OnospodQcConfig, productionId: string): Promise<string | null> {
  const { items } = await fetchMrpProductPage<{ increment_id?: string | null; product_type?: { name?: string | null } | null }>(
    config,
    {
      operationName: 'PodProductType',
      query: POD_PRODUCT_TYPE_QUERY,
      variables: { increment_id: productionId, page_size: 5, page: 1 },
    },
    1,
  );
  const hit = items.find((i) => (i.increment_id || '').trim() === productionId.trim());

  return hit?.product_type?.name?.trim() || null;
}
