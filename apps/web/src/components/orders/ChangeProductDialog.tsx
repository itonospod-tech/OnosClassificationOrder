import React, { useEffect, useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { AlertTriangle, Search } from 'lucide-react';
import type { ChangeOrderProductPreview, ChangeOrderProductResult } from 'shared';
import { toast } from 'sonner';

import { useFactoryOptionsStore } from '@/store/factoryOptionsStore';

import { RepositoryRemote } from '@/services';

import type { WorkshopOrderRow } from '@/components/orders/workshopTableConfig';
import { Button } from '@/components/ui/button';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { Switch } from '@/components/ui/switch';
import { Textarea } from '@/components/ui/textarea';

import { cn, handleAxiosError } from '@/utils';

interface Props {
  order: WorkshopOrderRow | null;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** Nhận order đã cập nhật từ BE → caller patch local (không refetch). */
  onDone: (updated: WorkshopOrderRow) => void;
}

/** Field sản phẩm cần cho hộp thoại — đọc từ `GET /product-configs`. */
type ProductOption = {
  _id: string;
  fullName: string;
  factoryId?: string;
  designReviewCode?: string;
  variations?: Array<{ sku?: string; cost?: number }>;
};

const MAX = 200;
const sameText = (a?: string | null, b?: string | null) =>
  (a ?? '').trim().toLowerCase() === (b ?? '').trim().toLowerCase();

/** Giá biến thể khớp size — chỉ để XEM TRƯỚC; số thật do BE tính (`matchVariationBySize`). */
function previewCost(p: ProductOption | null, size?: string): number | undefined {
  if (!p || !size) return undefined;
  const tail = `-${size.trim().toUpperCase()}`;
  return p.variations?.find((v) => (v.sku ?? '').toUpperCase().endsWith(tail))?.cost;
}

/**
 * "Đổi sản phẩm" (Orders.md §28) — map lại 1 đơn ĐÃ MAP sang sản phẩm khác.
 * Mở lên tra tên sản phẩm bên Pod lúc này: khác tên trên fac → cảnh báo Pod vừa
 * đổi mà lượt import chưa kéo về (đừng đè lên thay đổi mới của khách).
 */
export function ChangeProductDialog({ order, open, onOpenChange, onDone }: Props) {
  const { t } = useTranslation('orders');
  const factories = useFactoryOptionsStore((s) => s.factories);
  const loadFactories = useFactoryOptionsStore((s) => s.load);
  const [query, setQuery] = useState('');
  const [options, setOptions] = useState<ProductOption[]>([]);
  const [searching, setSearching] = useState(false);
  const [current, setCurrent] = useState<ProductOption | null>(null);
  const [selected, setSelected] = useState<ProductOption | null>(null);
  const [preview, setPreview] = useState<ChangeOrderProductPreview | null>(null);
  const [moveFactory, setMoveFactory] = useState(true);
  const [updateBaseCost, setUpdateBaseCost] = useState(false);
  const [reason, setReason] = useState('');
  const [saving, setSaving] = useState(false);

  const factoryName = (id?: string) => (id ? factories.find((f) => f._id === id)?.shortName ?? id : '—');

  const reset = () => {
    setQuery('');
    setOptions([]);
    setCurrent(null);
    setSelected(null);
    setPreview(null);
    setMoveFactory(true);
    setUpdateBaseCost(false);
    setReason('');
  };

  // Mở hộp thoại: tên Pod lúc này + sản phẩm hiện tại (để so mã tool / giá).
  useEffect(() => {
    if (!open || !order) return;
    void loadFactories();
    let alive = true;
    (async () => {
      try {
        const [pv, pc] = await Promise.all([
          RepositoryRemote.order.previewChangeOrderProduct(order._id),
          order.productConfigId ? RepositoryRemote.productConfig.getProductConfig(order.productConfigId) : null,
        ]);
        if (!alive) return;
        setPreview((pv.data?.data as ChangeOrderProductPreview) ?? null);
        setCurrent((pc?.data?.data as ProductOption) ?? null);
      } catch (err) {
        handleAxiosError(err);
      }
    })();
    return () => {
      alive = false;
    };
  }, [open, order, loadFactories]);

  // Tìm sản phẩm theo tên — trễ 300ms giữa các lần gõ.
  useEffect(() => {
    if (!open) return;
    const q = query.trim();
    if (q.length < 2) {
      setOptions([]);
      return;
    }
    let alive = true;
    const timer = setTimeout(async () => {
      try {
        setSearching(true);
        const res = await RepositoryRemote.productConfig.getProductConfigs(
          `?page=1&limit=20&fullName=${encodeURIComponent(q)}`,
        );
        if (alive) setOptions((res.data?.data || []) as ProductOption[]);
      } catch (err) {
        handleAxiosError(err);
      } finally {
        if (alive) setSearching(false);
      }
    }, 300);
    return () => {
      alive = false;
      clearTimeout(timer);
    };
  }, [open, query]);

  const podChanged = !!preview?.podType && !sameText(preview.podType, order?.type);
  const newCost = useMemo(() => previewCost(selected, order?.size), [selected, order?.size]);
  const oldCost = (order as { baseCost?: number } | null)?.baseCost;

  const submit = async () => {
    if (!order || !selected || !reason.trim()) return;
    try {
      setSaving(true);
      const res = await RepositoryRemote.order.changeOrderProduct(order._id, {
        productConfigId: selected._id,
        reason: reason.trim(),
        moveFactory,
        updateBaseCost,
      });
      const data = res.data?.data as ChangeOrderProductResult | undefined;
      toast.success(t('dialogs.changeProduct.success'));
      if (data?.toolReset) toast.info(t('dialogs.changeProduct.toolReset', { code: data.toolCodeAfter ?? '—' }));
      if (data?.toolBlock) {
        toast.warning(t('dialogs.changeProduct.toolBlocked', { code: data.toolCodeAfter ?? '—' }), { duration: 10000 });
      }
      reset();
      onOpenChange(false);
      onDone((data?.order as unknown as WorkshopOrderRow) ?? order);
    } catch (err) {
      handleAxiosError(err);
    } finally {
      setSaving(false);
    }
  };

  const rows: Array<{ label: string; before: React.ReactNode; after: React.ReactNode }> = selected
    ? [
        { label: t('dialogs.changeProduct.rowProduct'), before: order?.type || '—', after: selected.fullName },
        {
          label: t('dialogs.changeProduct.rowFactory'),
          before: factoryName(order?.factoryId),
          after: moveFactory ? factoryName(selected.factoryId) : factoryName(order?.factoryId),
        },
        {
          label: t('dialogs.changeProduct.rowToolCode'),
          before: current?.designReviewCode || '—',
          after: selected.designReviewCode || '—',
        },
        {
          label: t('dialogs.changeProduct.rowBaseCost'),
          before: oldCost ?? '—',
          after: updateBaseCost ? newCost ?? t('dialogs.changeProduct.noCost') : oldCost ?? '—',
        },
      ]
    : [];

  return (
    <Dialog open={open} onOpenChange={(o) => (o ? onOpenChange(o) : (reset(), onOpenChange(false)))}>
      <DialogContent className="sm:max-w-lg">
        <DialogHeader>
          <DialogTitle>{t('dialogs.changeProduct.title')}</DialogTitle>
          <DialogDescription>
            {order ? (
              <span className="text-xs">
                <span className="font-mono font-semibold text-foreground">{order.productionId}</span>
                {order.type ? ` · ${order.type}` : ''}
                {order.size ? ` · ${order.size}` : ''}
              </span>
            ) : null}
          </DialogDescription>
        </DialogHeader>

        {podChanged && (
          <div className="flex gap-2 rounded-md border border-amber-300 bg-amber-50 px-3 py-2 text-xs text-amber-800 dark:border-amber-500/40 dark:bg-amber-500/10 dark:text-amber-200">
            <AlertTriangle size={16} className="mt-0.5 shrink-0" />
            <span>{t('dialogs.changeProduct.podDiffers', { podType: preview?.podType })}</span>
          </div>
        )}
        {preview?.podLookupFailed && (
          <p className="text-[11px] text-muted-foreground">{t('dialogs.changeProduct.podLookupFailed')}</p>
        )}

        <div className="space-y-1.5">
          <label className="text-xs font-medium text-foreground">
            {t('dialogs.changeProduct.productLabel')} <span className="text-rose-600">*</span>
          </label>
          <div className="relative">
            <Search size={14} className="absolute left-2.5 top-1/2 -translate-y-1/2 text-muted-foreground" />
            <Input
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder={t('dialogs.changeProduct.searchPlaceholder')}
              className="pl-8"
              autoFocus
            />
          </div>
          {query.trim().length >= 2 && (
            <div className="max-h-48 overflow-y-auto rounded-md border border-border">
              {searching && <p className="px-3 py-2 text-xs text-muted-foreground">{t('dialogs.changeProduct.searching')}</p>}
              {!searching && options.length === 0 && (
                <p className="px-3 py-2 text-xs text-muted-foreground">{t('dialogs.changeProduct.noResult')}</p>
              )}
              {options.map((p) => {
                const isCurrent = p._id === order?.productConfigId;
                return (
                  <button
                    key={p._id}
                    type="button"
                    disabled={isCurrent}
                    onClick={() => setSelected(p)}
                    className={cn(
                      'flex w-full items-center justify-between gap-2 px-3 py-1.5 text-left text-xs transition-colors hover:bg-muted disabled:opacity-50',
                      selected?._id === p._id && 'bg-primary/10',
                    )}
                  >
                    <span className="truncate">{p.fullName}</span>
                    <span className="shrink-0 text-[11px] text-muted-foreground">
                      {factoryName(p.factoryId)}
                      {p.designReviewCode ? ` · ${p.designReviewCode}` : ''}
                      {isCurrent ? ` · ${t('dialogs.changeProduct.current')}` : ''}
                    </span>
                  </button>
                );
              })}
            </div>
          )}
        </div>

        {selected && (
          <div className="overflow-hidden rounded-md border border-border text-xs">
            {rows.map((r) => (
              <div key={r.label} className="grid grid-cols-[96px_1fr] gap-2 border-b border-border px-3 py-1.5 last:border-b-0">
                <span className="text-muted-foreground">{r.label}</span>
                <span className="break-words">
                  <span className="text-destructive line-through">{r.before}</span>
                  <span className="mx-1 text-muted-foreground">→</span>
                  <span className="text-emerald-600 dark:text-emerald-400">{r.after}</span>
                </span>
              </div>
            ))}
          </div>
        )}

        <div className="space-y-2">
          <label className="flex items-center justify-between gap-3 text-xs">
            <span>{t('dialogs.changeProduct.moveFactory')}</span>
            <Switch checked={moveFactory} onCheckedChange={setMoveFactory} />
          </label>
          <label className="flex items-center justify-between gap-3 text-xs">
            <span>{t('dialogs.changeProduct.updateBaseCost')}</span>
            <Switch checked={updateBaseCost} onCheckedChange={setUpdateBaseCost} />
          </label>
        </div>

        <div className="space-y-1.5">
          <label className="text-xs font-medium text-foreground">
            {t('dialogs.changeProduct.reasonLabel')} <span className="text-rose-600">*</span>
          </label>
          <Textarea
            value={reason}
            onChange={(e) => setReason(e.target.value.slice(0, MAX))}
            placeholder={t('dialogs.changeProduct.reasonPlaceholder')}
            rows={2}
          />
        </div>

        <DialogFooter>
          <Button variant="ghost" onClick={() => onOpenChange(false)} disabled={saving}>
            {t('common:actions.close')}
          </Button>
          <Button onClick={submit} disabled={saving || !selected || !reason.trim()}>
            {saving ? t('dialogs.changeProduct.saving') : t('dialogs.changeProduct.submitBtn')}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
