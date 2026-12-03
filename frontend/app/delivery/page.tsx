"use client";

import React, { useState, useEffect, useCallback } from 'react';
import { 
  Truck, Package, Search, Plus, Trash2, RefreshCw, CheckCircle2, 
  Clock, ArrowRight, MapPin, AlertCircle, Sparkles, ChevronRight, X, Info, Radio,
  AlertTriangle, RotateCcw
} from 'lucide-react';
import { motion, AnimatePresence } from 'framer-motion';
import { useAuth } from '../../context/AuthContext';
import { normalizeApiNumbers } from '../../lib/normalizeApiNumbers';
import { formatQty } from '../../lib/formatQuantity';

type TrackingStep = {
  timeString?: string;
  time?: string;
  where: string;
  kind: string;
  tel?: string;
};

type DeliveryLineItem = {
  itemId: string;
  itemName: string;
  quantity: number;
  unit: string;
};

type InventoryOption = {
  id: string;
  name: string;
  current: number;
  unit: string;
  barcode?: string | null;
};

type DeliveryItem = {
  id: string;
  invoice_no: string;
  carrier_code: string;
  carrier_name: string;
  item_name: string;
  sender_name: string;
  receiver_name: string;
  status: string;
  status_code: 'PREPARING' | 'AT_PICKUP' | 'IN_TRANSIT' | 'OUT_FOR_DELIVERY' | 'DELIVERED';
  current_location: string;
  delivered_at: string | null;
  ordered_at?: string | null;
  promised_at?: string | null;
  dispatched_at?: string | null;
  deduct_stock?: boolean;
  line_items?: DeliveryLineItem[] | string | null;
  tracking_details: TrackingStep[] | string | null;
  created_at: string;
  updated_at: string;
  minutes_until_expiration: number | null;
};

function toLocalDateTimeInput(date = new Date()): string {
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}T${pad(date.getHours())}:${pad(date.getMinutes())}`;
}

function computePromisedDispatchKst(orderedAtInput: string): Date | null {
  const parsed = new Date(orderedAtInput);
  if (Number.isNaN(parsed.getTime())) return null;
  const kstMs = parsed.getTime() + 9 * 3600_000;
  const kstDate = new Date(kstMs);
  const weekday = kstDate.getUTCDay(); // 0 Sun .. 6 Sat
  const hour = kstDate.getUTCHours();
  let addDays = 0;
  if (weekday === 6) {
    addDays = 2;
  } else if (weekday === 0) {
    addDays = 1;
  } else if (hour >= 14) {
    addDays = weekday === 5 ? 3 : 1;
  }
  const promisedKstMs = Date.UTC(
    kstDate.getUTCFullYear(),
    kstDate.getUTCMonth(),
    kstDate.getUTCDate() + addDays,
    18,
    0,
    0,
    0
  );
  return new Date(promisedKstMs - 9 * 3600_000);
}

function formatKstDateTime(value: string | Date): string {
  const dt = typeof value === 'string' ? new Date(value) : value;
  if (Number.isNaN(dt.getTime())) return '-';
  return dt.toLocaleString('ko-KR', {
    timeZone: 'Asia/Seoul',
    month: 'numeric',
    day: 'numeric',
    weekday: 'short',
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  });
}

function parseLineItems(raw: DeliveryItem['line_items']): DeliveryLineItem[] {
  if (Array.isArray(raw)) return normalizeApiNumbers(raw);
  if (typeof raw === 'string') {
    try {
      const parsed = JSON.parse(raw);
      return Array.isArray(parsed) ? normalizeApiNumbers(parsed) : [];
    } catch {
      return [];
    }
  }
  return [];
}

const STEPS = [
  { key: 'AT_PICKUP', label: '상품인수' },
  { key: 'IN_TRANSIT', label: '허브이동' },
  { key: 'OUT_FOR_DELIVERY', label: '배달출발' },
  { key: 'DELIVERED', label: '배송완료' },
];

function getStepIndex(statusCode: string): number {
  switch (statusCode) {
    case 'PREPARING': return 0;
    case 'AT_PICKUP': return 1;
    case 'IN_TRANSIT': return 2;
    case 'OUT_FOR_DELIVERY': return 3;
    case 'DELIVERED': return 4;
    default: return 2;
  }
}

export default function DeliveryManagementPage() {
  const { user } = useAuth();
  const isAdmin =
    user?.role === '관리자' || user?.role === '총괄' || user?.role === '서버 관리자';

  const [deliveries, setDeliveries] = useState<DeliveryItem[]>([]);
  const [loading, setLoading] = useState(true);
  const [listError, setListError] = useState('');
  const [search, setSearch] = useState('');
  const [filterStatus, setFilterStatus] = useState<string>('전체');

  // 등록 폼 상태
  const [showAddModal, setShowAddModal] = useState(false);
  const [invoiceInput, setInvoiceInput] = useState('');
  const [carrierInput, setCarrierInput] = useState('04');
  const [itemNameInput, setItemNameInput] = useState('');
  const [receiverInput, setReceiverInput] = useState('');
  const [orderedAtInput, setOrderedAtInput] = useState(() => toLocalDateTimeInput());
  const [deductStockInput, setDeductStockInput] = useState(true);
  const [inventoryItems, setInventoryItems] = useState<InventoryOption[]>([]);
  const [inventoryLoading, setInventoryLoading] = useState(false);
  const [itemSearchInput, setItemSearchInput] = useState('');
  const [selectedLineQuantities, setSelectedLineQuantities] = useState<Record<string, string>>({});
  const [submitting, setSubmitting] = useState(false);
  const [trackingId, setTrackingId] = useState<string | null>(null);
  const [trackingError, setTrackingError] = useState<{ id: string; message: string } | null>(null);

  // 상세 모달 & 취소/삭제 모달
  const [selectedItem, setSelectedItem] = useState<DeliveryItem | null>(null);
  const [cancelTarget, setCancelTarget] = useState<DeliveryItem | null>(null);
  const [canceling, setCanceling] = useState(false);
  const [cancelError, setCancelError] = useState<string | null>(null);
  const [cancelNotice, setCancelNotice] = useState<string | null>(null);

  const fetchInventoryOptions = useCallback(async () => {
    setInventoryLoading(true);
    try {
      const wid = encodeURIComponent(user?.warehouseId || 'wh_wjmals');
      const res = await fetch(`/api/inventory?warehouseId=${wid}`);
      if (!res.ok) return;
      const data = await res.json();
      if (Array.isArray(data)) {
        setInventoryItems(normalizeApiNumbers(data) as InventoryOption[]);
      }
    } catch {
      // ignore background option load errors
    } finally {
      setInventoryLoading(false);
    }
  }, [user?.warehouseId]);

  // Refresh the locally stored delivery records.
  const fetchDeliveries = useCallback(async (showLoading = true) => {
    if (showLoading) setLoading(true);
    try {
      const res = await fetch('/api/delivery');
      const data = await res.json();
      if (!res.ok) {
        setListError(data?.error || '배송 목록을 불러오지 못했습니다.');
        return;
      }
      setListError('');
      setDeliveries(Array.isArray(data) ? normalizeApiNumbers(data) : []);
    } catch (e) {
      console.error(e);
      setListError('배송 서버에 연결할 수 없습니다. 잠시 후 다시 시도해주세요.');
    } finally {
      if (showLoading) setLoading(false);
    }
  }, []);

  const refreshCarrierTracking = async (item: DeliveryItem) => {
    setTrackingId(String(item.id));
    setTrackingError(null);
    try {
      const response = await fetch('/api/delivery/track', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ id: item.id }),
      });
      const result = await response.json();
      if (!response.ok) {
        const reason = String(result.error || '택배사 배송 조회에 실패했습니다.');
        if (reason.includes('SWEET_TRACKER_API_KEY')) {
          throw new Error('백엔드가 이전 SweetTracker 설정으로 실행 중입니다. tracker.delivery를 사용하는 최신 Rust API를 배포해야 합니다.');
        }
        throw new Error(reason);
      }
      await fetchDeliveries(false);
      if (selectedItem?.id === item.id) {
        setSelectedItem((current) => current ? { ...current, status: result.status, status_code: result.statusCode, tracking_details: result.trackingDetails, current_location: result.currentLocation } : null);
      }
    } catch (error) {
      setTrackingError({ id: String(item.id), message: error instanceof Error ? error.message : '택배사 배송 조회에 실패했습니다.' });
    } finally {
      setTrackingId(null);
    }
  };

  useEffect(() => {
    fetchDeliveries();
    fetchInventoryOptions();
    // Keep shipment records current without polling the database excessively.
    const autoSyncTimer = setInterval(() => {
      fetchDeliveries(false);
    }, 30000);
    return () => clearInterval(autoSyncTimer);
  }, [fetchDeliveries, fetchInventoryOptions]);

  const selectedCarrier = ({ '01': '우체국택배', '04': 'CJ대한통운', '05': '한진택배', '06': '로젠택배', '08': '롯데택배', '11': '일양로지스', '22': '대신택배', '23': '경동택배' } as Record<string, string>)[carrierInput] || 'CJ대한통운';

  const openAddModal = () => {
    setOrderedAtInput(toLocalDateTimeInput());
    setItemSearchInput('');
    setSelectedLineQuantities({});
    setDeductStockInput(true);
    setShowAddModal(true);
    void fetchInventoryOptions();
  };

  const toggleLineItem = (itemId: string) => {
    setSelectedLineQuantities((prev) => {
      if (itemId in prev) {
        const next = { ...prev };
        delete next[itemId];
        return next;
      }
      return { ...prev, [itemId]: '1' };
    });
  };

  const updateLineQuantity = (itemId: string, val: string) => {
    setSelectedLineQuantities((prev) => ({ ...prev, [itemId]: val }));
  };

  const selectedItemsList = Object.entries(selectedLineQuantities)
    .map(([itemId, qtyStr]) => ({
      itemId,
      quantity: Number(qtyStr),
      item: inventoryItems.find((entry) => entry.id === itemId),
    }))
    .filter((entry) => entry.item != null);

  const promisedPreview = computePromisedDispatchKst(orderedAtInput);

  // Create a shipment using the carrier selected by the user.
  const handleAddSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!invoiceInput.trim()) return;

    const linePayload = selectedItemsList.map((entry) => ({
      itemId: entry.itemId,
      quantity: entry.quantity,
    }));

    if (deductStockInput && linePayload.length === 0) {
      alert('재고 출고 연동이 켜져 있습니다. 출고할 재고 품목과 수량을 선택하거나, 바코드로 이미 출고한 경우 재고 연동 체크를 해제하세요.');
      return;
    }
    if (linePayload.some((entry) => !Number.isFinite(entry.quantity) || entry.quantity <= 0)) {
      alert('선택한 모든 품목의 출고 수량은 0보다 커야 합니다.');
      return;
    }

    const orderedIso = orderedAtInput ? new Date(orderedAtInput).toISOString() : new Date().toISOString();

    setSubmitting(true);
    try {
      const res = await fetch('/api/delivery', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          warehouseId: user?.warehouseId || 'wh_wjmals',
          invoice_no: invoiceInput.trim(),
          carrier_code: carrierInput,
          carrier_name: selectedCarrier,
          item_name: itemNameInput.trim() || undefined,
          receiver_name: receiverInput.trim() || '고객님',
          orderedAt: orderedIso,
          deductStock: deductStockInput && linePayload.length > 0,
          items: linePayload,
        }),
      });

      if (res.ok) {
        const newDoc = normalizeApiNumbers(await res.json());
        if (newDoc && newDoc.invoice_no) {
          setDeliveries(prev => [newDoc, ...prev]);
        }
        setInvoiceInput('');
        setItemNameInput('');
        setReceiverInput('');
        setSelectedLineQuantities({});
        setShowAddModal(false);
        fetchDeliveries(false);
        void fetchInventoryOptions();
      } else {
        const errorText = await res.text();
        let errorMessage = errorText;
        try {
          const parsed = JSON.parse(errorText);
          errorMessage = parsed?.error || errorText;
        } catch {}
        alert(errorMessage || '운송장 등록에 실패했습니다.');
      }
    } catch (err) {
      alert(err instanceof Error ? err.message : '등록 중 오류 발생');
    } finally {
      setSubmitting(false);
    }
  };

  const handleOpenCancelModal = (item: DeliveryItem) => {
    setCancelError(null);
    setCancelTarget(item);
  };

  // 운송장 취소(재고 복원) 또는 목록 삭제
  const handleConfirmDelete = async (restoreStock: boolean) => {
    if (!cancelTarget || canceling) return;
    const target = cancelTarget;
    const targetLineItems = parseLineItems(target.line_items);
    setCanceling(true);
    setCancelError(null);

    try {
      const qs = restoreStock
        ? `id=${encodeURIComponent(target.id)}&restoreStock=true`
        : `id=${encodeURIComponent(target.id)}`;
      const res = await fetch(`/api/delivery?${qs}`, { method: 'DELETE' });
      const rawText = await res.text();
      let parsed: Record<string, unknown> | null = null;
      try {
        parsed = JSON.parse(rawText);
      } catch {}

      if (!res.ok) {
        const msg =
          (parsed && typeof parsed.error === 'string' && parsed.error) ||
          rawText ||
          '운송장 삭제에 실패했습니다.';
        setCancelError(msg);
        return;
      }

      setDeliveries((prev) => prev.filter((item) => item.id !== target.id));
      if (selectedItem?.id === target.id) {
        setSelectedItem(null);
      }
      setCancelTarget(null);

      if (restoreStock) {
        const summary = targetLineItems
          .map((entry) => `${entry.itemName} +${formatQty(entry.quantity)}${entry.unit || ''}`)
          .join(', ');
        setCancelNotice(
          summary
            ? `운송장 [${target.invoice_no}] 취소 및 재고 복원이 완료되었습니다. (${summary})`
            : `운송장 [${target.invoice_no}] 취소 및 재고 복원이 완료되었습니다.`
        );
        void fetchInventoryOptions();
      } else {
        setCancelNotice(
          `운송장 [${target.invoice_no}] 배송건이 목록에서 삭제되었습니다. (재고 변동 없음)`
        );
      }
      fetchDeliveries(false);
    } catch (e) {
      setCancelError(e instanceof Error ? e.message : '운송장 삭제 중 오류가 발생했습니다.');
    } finally {
      setCanceling(false);
    }
  };

  const [sortOrder, setSortOrder] = useState<'stage' | 'newest'>('stage');

  // 필터링 및 첫 번째 진행상태부터 순서대로 정렬
  const filtered = deliveries
    .filter(item => {
      const matchesSearch = 
        item.invoice_no.includes(search) || 
        item.item_name.includes(search) || 
        item.carrier_name.includes(search) ||
        item.receiver_name.includes(search);

      if (!matchesSearch) return false;
      if (filterStatus === '전체') return true;
      if (filterStatus === '1. 상품인수') return item.status_code === 'AT_PICKUP' || item.status_code === 'PREPARING';
      if (filterStatus === '2. 허브이동') return item.status_code === 'IN_TRANSIT';
      if (filterStatus === '3. 배달출발') return item.status_code === 'OUT_FOR_DELIVERY';
      if (filterStatus === '4. 배송완료') return item.status_code === 'DELIVERED';
      return true;
    })
    .sort((a, b) => {
      if (sortOrder === 'stage') {
        // 첫 번째 진행상태부터 순서대로 (1.상품인수 -> 2.허브이동 -> 3.배달출발 -> 4.배송완료)
        const stepA = getStepIndex(a.status_code);
        const stepB = getStepIndex(b.status_code);
        if (stepA !== stepB) return stepA - stepB;
        return new Date(a.created_at).getTime() - new Date(b.created_at).getTime();
      } else {
        return new Date(b.updated_at).getTime() - new Date(a.updated_at).getTime();
      }
    });

  const totalCount = deliveries.length;
  const inTransitCount = deliveries.filter(d => d.status_code !== 'DELIVERED').length;
  const deliveredCount = deliveries.filter(d => d.status_code === 'DELIVERED').length;
  const slaMeasured = deliveries.filter(d => d.promised_at && (d.dispatched_at || d.created_at));
  const slaOnTimeCount = slaMeasured.filter(d => {
    const dispatched = new Date(d.dispatched_at || d.created_at).getTime();
    const promised = new Date(d.promised_at as string).getTime();
    return dispatched <= promised;
  }).length;
  const slaRateText = slaMeasured.length > 0 ? `${((slaOnTimeCount / slaMeasured.length) * 100).toFixed(1)}%` : '미측정';

  return (
    <div className="flex flex-col gap-8 font-sans pb-16">
      
      {/* 헤더 & 통계 배너 */}
      <div className="flex flex-col md:flex-row justify-between items-start md:items-end gap-4 border-b border-gray-200 pb-6">
        <div>
          <div className="flex items-center gap-2 text-primary font-bold text-xs tracking-wider uppercase mb-1">
            <Truck size={16} />
            DELIVERY TRACKING & WMS LOGISTICS
          </div>
          <h1 className="text-3xl font-bold tracking-tight text-textMain dark:text-white">
            배송 기록 및 상태 관리
          </h1>
          <p className="text-sm text-textMuted mt-1">
            같은 창고의 배송 건을 공유합니다. 완료 건은 24시간 후 목록에서 숨겨집니다.
          </p>
        </div>

        <div className="flex items-center gap-2.5 flex-wrap">
          <button
            onClick={() => fetchDeliveries()}
            className="flex items-center gap-2 bg-white dark:bg-gray-800 border border-gray-200 dark:border-gray-700 hover:bg-gray-50 text-textMain dark:text-gray-200 px-4 py-2.5 rounded-xl shadow-sm text-sm font-medium transition-all"
          >
            <RefreshCw size={16} className={loading ? 'animate-spin' : ''} />
            즉시 조회
          </button>
          <button
            onClick={openAddModal}
            className="flex items-center gap-2 bg-primary hover:bg-blue-600 text-white px-5 py-2.5 rounded-xl shadow-sm text-sm font-semibold transition-all"
          >
            <Plus size={16} />
            운송장 등록
          </button>
        </div>
      </div>

      {listError && <div role="alert" className="rounded-xl border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-800">{listError}</div>}

      {/* KPI 통계 카드 */}
      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
        <div className="bg-white dark:bg-gray-900 border border-gray-100 dark:border-gray-800 p-5 rounded-2xl shadow-sm flex items-center justify-between">
          <div>
            <p className="text-xs font-semibold text-textMuted uppercase">전체 배송 추적</p>
            <h3 className="text-2xl font-bold text-textMain dark:text-white mt-1">{totalCount}건</h3>
          </div>
          <div className="w-12 h-12 rounded-xl bg-blue-50 dark:bg-blue-900/30 flex items-center justify-center text-primary">
            <Package size={24} />
          </div>
        </div>

        <div className="bg-white dark:bg-gray-900 border border-gray-100 dark:border-gray-800 p-5 rounded-2xl shadow-sm flex items-center justify-between">
          <div>
            <p className="text-xs font-semibold text-textMuted uppercase">실시간 이동/배송중</p>
            <h3 className="text-2xl font-bold text-blue-600 mt-1">{inTransitCount}건</h3>
          </div>
          <div className="w-12 h-12 rounded-xl bg-blue-50 dark:bg-blue-900/30 flex items-center justify-center text-blue-600">
            <Truck size={24} />
          </div>
        </div>

        <div className="bg-white dark:bg-gray-900 border border-gray-100 dark:border-gray-800 p-5 rounded-2xl shadow-sm flex items-center justify-between">
          <div>
            <p className="text-xs font-semibold text-textMuted uppercase">배송 완료</p>
            <h3 className="text-2xl font-bold text-green-600 mt-1">{deliveredCount}건</h3>
          </div>
          <div className="w-12 h-12 rounded-xl bg-green-50 dark:bg-green-900/30 flex items-center justify-center text-green-600">
            <CheckCircle2 size={24} />
          </div>
        </div>

        <div className="bg-white dark:bg-gray-900 border border-gray-100 dark:border-gray-800 p-5 rounded-2xl shadow-sm flex items-center justify-between">
          <div>
            <p className="text-xs font-semibold text-textMuted uppercase">적시 출고율 (SLA)</p>
            <h3 className="text-2xl font-bold text-blue-600 mt-1">{slaRateText}</h3>
            <span className="text-[11px] text-textMuted">
              {slaMeasured.length > 0 ? `${slaOnTimeCount}/${slaMeasured.length}건 컷오프 준수` : '평일 14시 이전 당일 18시 마감'}
            </span>
          </div>
          <div className="w-12 h-12 rounded-xl bg-blue-50 dark:bg-blue-900/30 flex items-center justify-center text-primary">
            <Sparkles size={24} />
          </div>
        </div>
      </div>

      {/* 필터 & 정렬 & 검색 바 */}
      <div className="bg-white dark:bg-gray-900 rounded-2xl p-4 border border-gray-100 dark:border-gray-800 shadow-sm flex flex-col lg:flex-row items-center justify-between gap-4">
        {/* 진행 단계 순서대로 정렬된 필터 탭 */}
        <div className="flex gap-2 w-full lg:w-auto overflow-x-auto pb-1 lg:pb-0">
          {[
            { label: '전체', count: totalCount },
            { label: '1. 상품인수', count: deliveries.filter(d => d.status_code === 'AT_PICKUP' || d.status_code === 'PREPARING').length },
            { label: '2. 허브이동', count: deliveries.filter(d => d.status_code === 'IN_TRANSIT').length },
            { label: '3. 배달출발', count: deliveries.filter(d => d.status_code === 'OUT_FOR_DELIVERY').length },
            { label: '4. 배송완료', count: deliveredCount },
          ].map((item) => (
            <button
              key={item.label}
              onClick={() => setFilterStatus(item.label)}
              className={`px-3.5 py-2 rounded-xl text-xs sm:text-sm font-semibold whitespace-nowrap transition-all ${
                filterStatus === item.label
                  ? 'bg-primary text-white shadow-sm'
                  : 'bg-gray-100 dark:bg-gray-800 text-textMuted hover:bg-gray-200'
              }`}
            >
              {item.label} ({item.count})
            </button>
          ))}
        </div>

        <div className="flex items-center gap-3 w-full lg:w-auto">
          {/* 정렬 순서 선택 토글 */}
          <div className="flex items-center bg-gray-100 dark:bg-gray-800 p-1 rounded-xl text-xs font-semibold shrink-0">
            <button
              onClick={() => setSortOrder('stage')}
              className={`px-3 py-1.5 rounded-lg transition-all ${
                sortOrder === 'stage'
                  ? 'bg-white dark:bg-gray-700 text-primary shadow-sm font-bold'
                  : 'text-textMuted hover:text-textMain'
              }`}
              title="첫 번째 단계(상품인수)부터 순서대로 정렬"
            >
              진행단계 순
            </button>
            <button
              onClick={() => setSortOrder('newest')}
              className={`px-3 py-1.5 rounded-lg transition-all ${
                sortOrder === 'newest'
                  ? 'bg-white dark:bg-gray-700 text-primary shadow-sm font-bold'
                  : 'text-textMuted hover:text-textMain'
              }`}
            >
              최신순
            </button>
          </div>

          {/* 검색창 */}
          <div className="relative flex-1 lg:w-64">
            <Search className="absolute left-3.5 top-1/2 -translate-y-1/2 text-gray-400" size={16} />
            <input
              type="text"
              placeholder="운송장, 품목, 수령인..."
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              className="w-full pl-10 pr-4 py-2 rounded-xl bg-gray-50 dark:bg-gray-800 border border-gray-200 dark:border-gray-700 text-xs sm:text-sm focus:outline-none focus:ring-2 focus:ring-primary/20"
            />
          </div>
        </div>
      </div>

      {/* 취소/삭제 결과 알림 배너 */}
      {cancelNotice && (
        <div
          role="status"
          className="flex items-center justify-between gap-3 rounded-2xl border border-emerald-200 dark:border-emerald-800 bg-emerald-50/90 dark:bg-emerald-950/30 px-4 py-3 text-xs sm:text-sm text-emerald-800 dark:text-emerald-200"
        >
          <div className="flex items-center gap-2">
            <CheckCircle2 size={16} className="shrink-0 text-emerald-600 dark:text-emerald-400" />
            <span className="font-medium">{cancelNotice}</span>
          </div>
          <button
            type="button"
            onClick={() => setCancelNotice(null)}
            className="p-1 text-emerald-700 dark:text-emerald-300 hover:bg-emerald-100 dark:hover:bg-emerald-900/50 rounded-lg"
            aria-label="알림 닫기"
          >
            <X size={15} />
          </button>
        </div>
      )}

      {/* 배송 목록 카드 리스트 */}
      <div className="flex flex-col gap-4">
        {loading ? (
          <div className="py-20 flex flex-col items-center justify-center text-textMuted gap-2">
            <RefreshCw size={24} className="animate-spin text-primary" />
            <p className="text-sm">배송 현황을 조회하는 중입니다...</p>
          </div>
        ) : filtered.length === 0 ? (
          <div className="py-20 bg-white dark:bg-gray-900 rounded-2xl border border-dashed border-gray-200 dark:border-gray-800 flex flex-col items-center justify-center text-textMuted gap-3">
            <Truck size={48} className="text-gray-300 dark:text-gray-700" />
            <p className="text-base font-medium">등록된 배송 정보가 없습니다.</p>
            <button
              onClick={openAddModal}
              className="px-4 py-2 bg-primary text-white rounded-xl text-sm font-semibold hover:bg-blue-600 transition-colors"
            >
              신규 운송장 등록하기
            </button>
          </div>
        ) : (
          filtered.map((item) => {
            const currentStep = getStepIndex(item.status_code);
            const isDelivered = item.status_code === 'DELIVERED';
            const remainingHours = item.minutes_until_expiration 
              ? Math.max(0, Math.floor(item.minutes_until_expiration / 60)) 
              : null;
            const remainingMinutes = item.minutes_until_expiration 
              ? Math.max(0, item.minutes_until_expiration % 60) 
              : null;

            return (
              <motion.div
                key={item.id}
                initial={{ opacity: 0, y: 8 }}
                animate={{ opacity: 1, y: 0 }}
                className="bg-white dark:bg-gray-900 border border-gray-100 dark:border-gray-800 rounded-2xl p-6 shadow-sm hover:shadow-md transition-all flex flex-col gap-5"
              >
                {/* 상단 메타 바 */}
                <div className="flex flex-col md:flex-row justify-between md:items-center gap-3 border-b border-gray-100 dark:border-gray-800 pb-4">
                  <div className="flex items-center gap-3 flex-wrap">
                    <span className="px-2.5 py-1 rounded-lg text-xs font-bold bg-blue-50 dark:bg-blue-900/30 text-primary border border-blue-100 dark:border-blue-800">
                      {item.carrier_name}
                    </span>
                    <span className="font-mono text-sm font-semibold text-textMain dark:text-white">
                      운송장: {item.invoice_no}
                    </span>
                    <span className="text-xs text-textMuted">
                      수령인: <strong className="text-textMain dark:text-gray-200">{item.receiver_name}</strong>
                    </span>
                    <span className="text-xs text-textMuted">
                      발송처: {item.sender_name}
                    </span>
                    {item.deduct_stock && (
                      <span className="px-2 py-0.5 rounded-md text-[11px] font-bold bg-emerald-50 dark:bg-emerald-950/30 text-emerald-700 dark:text-emerald-300 border border-emerald-200 dark:border-emerald-800">
                        재고 출고 연동
                      </span>
                    )}
                    {item.promised_at && (() => {
                      const dispatched = new Date(item.dispatched_at || item.created_at).getTime();
                      const promised = new Date(item.promised_at).getTime();
                      const onTime = dispatched <= promised;
                      return (
                        <span className={`px-2 py-0.5 rounded-md text-[11px] font-bold border ${
                          onTime
                            ? 'bg-emerald-50 dark:bg-emerald-950/30 text-emerald-700 dark:text-emerald-300 border-emerald-200 dark:border-emerald-800'
                            : 'bg-amber-50 dark:bg-amber-950/30 text-amber-700 dark:text-amber-300 border-amber-200 dark:border-amber-800'
                        }`}>
                          {onTime ? '적시 출고' : '마감 초과'} · 약속 {formatKstDateTime(item.promised_at)}
                        </span>
                      );
                    })()}
                  </div>

                  {/* 배송완료 24시간 자동 정리 알림 뱃지 */}
                  {isDelivered && (
                    <div className="flex items-center gap-1.5 px-3 py-1 bg-amber-50 dark:bg-amber-950/30 border border-amber-200 dark:border-amber-800 text-amber-700 dark:text-amber-400 rounded-xl text-xs font-semibold">
                      <Clock size={14} className="animate-pulse" />
                      <span>
                        배송완료 후 자동 정리까지{' '}
                        {remainingHours !== null ? `${remainingHours}시간 ${remainingMinutes}분 남음` : '대기중'}
                      </span>
                    </div>
                  )}
                </div>

                {/* 본문: 상품정보 & 진행상황 */}
                <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-center">
                  <div className="lg:col-span-4 min-w-0">
                    <h3 className="text-lg font-bold text-textMain dark:text-white truncate">
                      {item.item_name}
                    </h3>
                    {(() => {
                      const lines = parseLineItems(item.line_items);
                      if (lines.length === 0) return null;
                      return (
                        <div className="flex flex-wrap gap-1.5 mt-1.5">
                          {lines.map((line) => (
                            <span
                              key={line.itemId}
                              className="px-2 py-0.5 rounded-md bg-gray-100 dark:bg-gray-800 text-[11px] font-medium text-textMain dark:text-gray-200"
                            >
                              {line.itemName} × {formatQty(line.quantity)}{line.unit}
                            </span>
                          ))}
                        </div>
                      );
                    })()}
                    <div className="flex items-center gap-2 text-xs text-textMuted mt-1">
                      <MapPin size={14} className="text-primary shrink-0" />
                      <span className="truncate">현재 위치: <strong className="text-textMain dark:text-gray-200">{item.current_location}</strong></span>
                    </div>
                    <p className="text-[11px] text-gray-400 mt-0.5">
                      최근 업데이트: {new Date(item.updated_at).toLocaleString('ko-KR', { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' })}
                    </p>
                  </div>

                  {/* 4단계 프로그레스 바 */}
                  <div className="lg:col-span-8 flex flex-col gap-2">
                    <div className="grid grid-cols-4 gap-2 text-center text-xs font-semibold">
                      {STEPS.map((s, idx) => {
                        const stepNum = idx + 1;
                        const isDone = currentStep >= stepNum;
                        const isCurrent = currentStep === stepNum;
                        return (
                          <div 
                            key={s.key} 
                            className={`flex flex-col items-center gap-1 ${
                              isCurrent 
                                ? 'text-primary font-bold' 
                                : isDone 
                                ? 'text-gray-700 dark:text-gray-300' 
                                : 'text-gray-300 dark:text-gray-700'
                            }`}
                          >
                            <div className="relative flex items-center justify-center">
                              <div className={`w-8 h-8 rounded-full flex items-center justify-center text-xs font-bold transition-all ${
                                isCurrent 
                                  ? 'bg-primary text-white ring-4 ring-blue-100 dark:ring-blue-900/40 shadow-sm' 
                                  : isDone 
                                  ? 'bg-green-500 text-white' 
                                  : 'bg-gray-100 dark:bg-gray-800 text-gray-400'
                              }`}>
                                {isDone && !isCurrent ? <CheckCircle2 size={16} /> : stepNum}
                              </div>
                            </div>
                            <span className="text-[11px] whitespace-nowrap">{s.label}</span>
                          </div>
                        );
                      })}
                    </div>

                    {/* 프로그레스 바 라인 */}
                    <div className="w-full bg-gray-100 dark:bg-gray-800 h-2 rounded-full overflow-hidden mt-1">
                      <div 
                        className="bg-gradient-to-r from-blue-500 to-green-500 h-full transition-all duration-500 rounded-full"
                        style={{ width: `${Math.min(100, Math.max(10, (currentStep / 4) * 100))}%` }}
                      />
                    </div>
                  </div>
                </div>

                {/* 하단 액션 버튼 */}
                {trackingError?.id === String(item.id) && (
                  <p role="alert" className="text-xs text-red-700 bg-red-50 border border-red-200 rounded-lg px-3 py-2">{trackingError.message}</p>
                )}
                <div className="flex justify-between items-center pt-3 border-t border-gray-100 dark:border-gray-800">
                  <div className="flex items-center gap-2">
                    <span className={`px-2.5 py-0.5 rounded-full text-xs font-bold ${
                      isDelivered 
                        ? 'bg-green-100 text-green-700 dark:bg-green-900/30 dark:text-green-400' 
                        : 'bg-blue-100 text-blue-700 dark:bg-blue-900/30 dark:text-blue-400'
                    }`}>
                      ● {item.status}
                    </span>
                    <span className="text-xs text-textMuted hidden sm:inline">
                      등록일시: {item.created_at && !isNaN(new Date(item.created_at).getTime()) && new Date(item.created_at).getFullYear() > 2000 ? new Date(item.created_at).toLocaleDateString('ko-KR') : new Date().toLocaleDateString('ko-KR')}
                    </span>
                  </div>

                  <div className="flex items-center gap-2">
                    <button
                      onClick={() => refreshCarrierTracking(item)}
                      disabled={trackingId !== null}
                      className="px-3.5 py-1.5 bg-emerald-50 text-emerald-800 hover:bg-emerald-100 border border-emerald-200 rounded-xl text-xs font-semibold disabled:opacity-50 flex items-center gap-1"
                    >
                      <Radio size={14} className={trackingId === String(item.id) ? 'animate-pulse' : ''} />
                      {trackingId === String(item.id) ? '조회 중...' : '택배사 실시간 조회'}
                    </button>
                    <button
                      onClick={() => setSelectedItem(item)}
                      className="px-3.5 py-1.5 bg-gray-50 dark:bg-gray-800 hover:bg-gray-100 border border-gray-200 dark:border-gray-700 text-textMain dark:text-gray-200 rounded-xl text-xs font-semibold transition-colors flex items-center gap-1"
                    >
                      상세 타임라인
                      <ChevronRight size={14} />
                    </button>

                    {isAdmin && (
                      <button
                        onClick={() => handleOpenCancelModal(item)}
                        className="px-2.5 py-1.5 text-red-600 hover:text-red-700 hover:bg-red-50 dark:hover:bg-red-950/30 border border-transparent hover:border-red-200 rounded-xl text-xs font-semibold transition-colors flex items-center gap-1"
                        title={item.deduct_stock ? '운송장 취소 (재고 복원) / 삭제' : '배송건 삭제'}
                      >
                        <Trash2 size={14} />
                        {item.deduct_stock ? '취소/삭제' : ''}
                      </button>
                    )}
                  </div>
                </div>
              </motion.div>
            );
          })
        )}
      </div>

      {/* 신규 운송장 등록 모달 */}
      <AnimatePresence>
        {showAddModal && (
          <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 backdrop-blur-sm p-4">
            <motion.div
              initial={{ opacity: 0, scale: 0.95 }}
              animate={{ opacity: 1, scale: 1 }}
              exit={{ opacity: 0, scale: 0.95 }}
              className="bg-white dark:bg-gray-900 rounded-2xl max-w-xl w-full max-h-[90vh] overflow-y-auto p-6 shadow-2xl border border-gray-100 dark:border-gray-800"
            >
              <div className="flex justify-between items-center pb-4 border-b border-gray-100 dark:border-gray-800">
                <div className="flex items-center gap-2">
                  <div className="w-8 h-8 rounded-lg bg-blue-50 text-primary flex items-center justify-center">
                    <Truck size={18} />
                  </div>
                  <h3 className="text-lg font-bold text-textMain dark:text-white">신규 운송장 배송 등록</h3>
                </div>
                <button 
                  onClick={() => setShowAddModal(false)}
                  className="p-1 text-gray-400 hover:text-gray-600 rounded-lg"
                >
                  <X size={20} />
                </button>
              </div>

              <form onSubmit={handleAddSubmit} className="flex flex-col gap-4 mt-5">
                <div>
                  <label className="text-xs font-bold text-textMuted uppercase mb-1.5 block">
                    운송장 번호 * (숫자만 입력)
                  </label>
                  <input
                    type="text"
                    required
                    placeholder="예: 658291048210 (CJ대한통운), 120485930219 (롯데)"
                    value={invoiceInput}
                    onChange={(e) => setInvoiceInput(e.target.value)}
                    className="w-full px-4 py-2.5 rounded-xl bg-gray-50 dark:bg-gray-800 border border-gray-200 dark:border-gray-700 text-sm font-mono focus:outline-none focus:ring-2 focus:ring-primary/20"
                  />
                  
                  <div className="mt-2">
                    <label className="text-xs font-semibold text-textMuted block mb-1">택배사 선택</label>
                    <select value={carrierInput} onChange={(event) => setCarrierInput(event.target.value)} className="w-full px-3.5 py-2.5 rounded-xl border border-gray-200 dark:border-gray-700 bg-white dark:bg-gray-800 text-sm font-semibold">
                      <option value="01">우체국택배</option>
                      <option value="04">CJ대한통운</option>
                      <option value="05">한진택배</option>
                      <option value="06">로젠택배</option>
                      <option value="08">롯데택배</option>
                      <option value="11">일양로지스</option>
                      <option value="22">대신택배</option>
                      <option value="23">경동택배</option>
                    </select>
                    <p className="text-[11px] text-textMuted mt-1">운송장 번호만으로 택배사를 신뢰성 있게 판별할 수 없어 직접 선택합니다.</p>
                  </div>
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                  <div>
                    <label className="text-xs font-bold text-textMuted uppercase mb-1.5 block">
                      주문 접수 시각 (SLA 기준)
                    </label>
                    <input
                      type="datetime-local"
                      value={orderedAtInput}
                      onChange={(e) => setOrderedAtInput(e.target.value)}
                      className="w-full px-3 py-2.5 rounded-xl bg-gray-50 dark:bg-gray-800 border border-gray-200 dark:border-gray-700 text-xs font-mono focus:outline-none focus:ring-2 focus:ring-primary/20"
                    />
                    <p className="text-[11px] text-primary font-semibold mt-1">
                      자동 약속 출고: {promisedPreview ? formatKstDateTime(promisedPreview) : '계산 불가'}
                    </p>
                  </div>
                  <div>
                    <label className="text-xs font-bold text-textMuted uppercase mb-1.5 block">
                      수령인 (고객명)
                    </label>
                    <input
                      type="text"
                      placeholder="예: 홍길동 고객님"
                      value={receiverInput}
                      onChange={(e) => setReceiverInput(e.target.value)}
                      className="w-full px-3 py-2.5 rounded-xl bg-gray-50 dark:bg-gray-800 border border-gray-200 dark:border-gray-700 text-sm focus:outline-none focus:ring-2 focus:ring-primary/20"
                    />
                    <p className="text-[11px] text-textMuted mt-1">
                      평일 14:00 이전 → 당일 18:00 · 이후/주말 → 익영업일 18:00
                    </p>
                  </div>
                </div>

                <div>
                  <div className="flex items-center justify-between gap-2 mb-1.5">
                    <label className="text-xs font-bold text-textMuted uppercase">
                      출고 품목 &amp; 수량 선택 ({selectedItemsList.length}개 선택)
                    </label>
                    {inventoryItems.length > 4 && (
                      <input
                        type="text"
                        placeholder="품목 검색..."
                        value={itemSearchInput}
                        onChange={(e) => setItemSearchInput(e.target.value)}
                        className="w-40 px-2.5 py-1 rounded-lg bg-gray-50 dark:bg-gray-800 border border-gray-200 dark:border-gray-700 text-xs focus:outline-none focus:ring-2 focus:ring-primary/20"
                      />
                    )}
                  </div>

                  <div className="max-h-48 overflow-y-auto rounded-xl border border-gray-200 dark:border-gray-700 bg-gray-50 dark:bg-gray-800 p-2 space-y-1.5">
                    {inventoryLoading ? (
                      <p className="text-xs text-textMuted px-2 py-3">재고 품목 목록을 불러오는 중...</p>
                    ) : inventoryItems.length === 0 ? (
                      <p className="text-xs text-textMuted px-2 py-3">창고에 등록된 활성 재고 품목이 없습니다.</p>
                    ) : (
                      inventoryItems
                        .filter((inv) => !itemSearchInput.trim() || inv.name.toLowerCase().includes(itemSearchInput.trim().toLowerCase()))
                        .map((inv) => {
                          const isChecked = inv.id in selectedLineQuantities;
                          const qtyVal = selectedLineQuantities[inv.id] ?? '1';
                          const qtyNum = Number(qtyVal);
                          const isShortfall = isChecked && deductStockInput && Number.isFinite(qtyNum) && qtyNum > inv.current;
                          return (
                            <div
                              key={inv.id}
                              className={`flex flex-wrap items-center justify-between gap-2 rounded-lg p-2 border transition-colors ${
                                isChecked
                                  ? 'bg-blue-50/70 dark:bg-blue-950/30 border-blue-200 dark:border-blue-800'
                                  : 'bg-white dark:bg-gray-900 border-gray-200 dark:border-gray-700'
                              }`}
                            >
                              <button
                                type="button"
                                onClick={() => toggleLineItem(inv.id)}
                                className="flex items-center gap-2 text-left min-w-0 flex-1"
                              >
                                <span className={`text-sm font-bold ${isChecked ? 'text-primary' : 'text-gray-400'}`}>
                                  {isChecked ? '☑' : '☐'}
                                </span>
                                <span className="text-xs font-semibold text-textMain dark:text-white truncate">
                                  {inv.name}
                                </span>
                                <span className="text-[11px] font-mono text-textMuted shrink-0">
                                  (현재 {formatQty(inv.current)}{inv.unit})
                                </span>
                              </button>
                              {isChecked && (
                                <div className="flex items-center gap-1.5 shrink-0">
                                  <input
                                    type="number"
                                    min="0.000001"
                                    step="any"
                                    value={qtyVal}
                                    onChange={(e) => updateLineQuantity(inv.id, e.target.value)}
                                    className="w-20 px-2 py-1 rounded-lg border border-gray-300 dark:border-gray-600 bg-white dark:bg-gray-800 text-xs font-mono text-right focus:outline-none focus:ring-2 focus:ring-primary/30"
                                  />
                                  <span className="text-xs text-textMuted">{inv.unit}</span>
                                </div>
                              )}
                              {isShortfall && (
                                <p className="w-full text-[11px] text-amber-700 dark:text-amber-300 font-medium pl-6">
                                  재고 부족: 등록 시 품절(미충족) 기록으로 저장되며 운송장은 출고되지 않습니다.
                                </p>
                              )}
                            </div>
                          );
                        })
                    )}
                  </div>

                  <label className="mt-2.5 flex items-start gap-2 rounded-xl border border-gray-200 dark:border-gray-700 bg-gray-50/70 dark:bg-gray-800/50 p-2.5 cursor-pointer">
                    <input
                      type="checkbox"
                      checked={deductStockInput}
                      onChange={(e) => setDeductStockInput(e.target.checked)}
                      className="mt-0.5 rounded border-gray-300 text-primary focus:ring-primary"
                    />
                    <span className="text-xs text-textMain dark:text-gray-200 leading-relaxed">
                      <strong>운송장 등록과 동시에 재고 자동 출고(-) 및 장부 기록</strong>
                      <span className="block text-[11px] text-textMuted">
                        이미 바코드 화면에서 출고 처리한 건이면 체크를 해제하세요(이중 차감 방지).
                      </span>
                    </span>
                  </label>

                  {selectedItemsList.length === 0 && !deductStockInput && (
                    <div className="mt-2.5">
                      <label className="text-xs font-bold text-textMuted uppercase mb-1 block">
                        상품명 메모 (품목 직접 입력)
                      </label>
                      <input
                        type="text"
                        placeholder="예: 구스다운 숏패딩 1ea"
                        value={itemNameInput}
                        onChange={(e) => setItemNameInput(e.target.value)}
                        className="w-full px-3.5 py-2 rounded-xl bg-gray-50 dark:bg-gray-800 border border-gray-200 dark:border-gray-700 text-xs focus:outline-none focus:ring-2 focus:ring-primary/20"
                      />
                    </div>
                  )}
                </div>

                <div className="p-3 bg-blue-50 dark:bg-blue-950/30 rounded-xl flex items-start gap-2.5 text-xs text-blue-800 dark:text-blue-300 mt-1">
                  <Info size={16} className="shrink-0 mt-0.5" />
                  <span>
                    등록 즉시 스마트 배송 추적 API 조회가 수행되며, <strong>배송완료</strong> 시점부터 <strong>1일(24시간) 후 자동으로 데이터가 정리</strong>됩니다.
                  </span>
                </div>

                <div className="flex gap-2 justify-end pt-3 border-t border-gray-100 dark:border-gray-800 mt-2">
                  <button
                    type="button"
                    onClick={() => setShowAddModal(false)}
                    className="px-4 py-2.5 rounded-xl border border-gray-200 text-sm font-medium hover:bg-gray-50"
                  >
                    취소
                  </button>
                  <button
                    type="submit"
                    disabled={submitting}
                    className="px-5 py-2.5 rounded-xl bg-primary text-white text-sm font-semibold hover:bg-blue-600 disabled:opacity-50"
                  >
                    {submitting ? '조회 및 등록 중...' : '운송장 등록'}
                  </button>
                </div>
              </form>
            </motion.div>
          </div>
        )}
      </AnimatePresence>

      {/* 상세 타임라인 모달 */}
      <AnimatePresence>
        {selectedItem && (
          <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 backdrop-blur-sm p-4">
            <motion.div
              initial={{ opacity: 0, scale: 0.95 }}
              animate={{ opacity: 1, scale: 1 }}
              exit={{ opacity: 0, scale: 0.95 }}
              className="bg-white dark:bg-gray-900 rounded-2xl max-w-lg w-full p-6 shadow-2xl border border-gray-100 dark:border-gray-800 max-h-[85vh] flex flex-col"
            >
              <div className="flex justify-between items-center pb-4 border-b border-gray-100 dark:border-gray-800">
                <div>
                  <span className="text-xs font-bold text-primary">{selectedItem.carrier_name}</span>
                  <h3 className="text-lg font-bold text-textMain dark:text-white">
                    운송장: {selectedItem.invoice_no}
                  </h3>
                  <p className="text-xs text-textMuted">{selectedItem.item_name} • 수령인: {selectedItem.receiver_name}</p>
                </div>
                <button 
                  onClick={() => setSelectedItem(null)}
                  className="p-1 text-gray-400 hover:text-gray-600 rounded-lg"
                >
                  <X size={20} />
                </button>
              </div>

              <div className="flex-1 overflow-y-auto py-5 pr-1 space-y-4">
                <div className="flex items-center justify-between p-3 bg-gray-50 dark:bg-gray-800 rounded-xl">
                  <span className="text-xs text-textMuted font-semibold">현재 진행 상태</span>
                  <span className="text-sm font-bold text-primary">{selectedItem.status}</span>
                </div>
                {selectedItem.promised_at && (
                  <div className="grid grid-cols-3 gap-2 p-3 bg-blue-50/60 dark:bg-blue-950/20 border border-blue-100 dark:border-blue-900 rounded-xl text-[11px]">
                    <div>
                      <span className="text-textMuted block">주문 접수</span>
                      <strong className="text-textMain dark:text-white">{selectedItem.ordered_at ? formatKstDateTime(selectedItem.ordered_at) : '-'}</strong>
                    </div>
                    <div>
                      <span className="text-textMuted block">약속 마감</span>
                      <strong className="text-primary">{formatKstDateTime(selectedItem.promised_at)}</strong>
                    </div>
                    <div>
                      <span className="text-textMuted block">실제 출고</span>
                      <strong className="text-textMain dark:text-white">{formatKstDateTime(selectedItem.dispatched_at || selectedItem.created_at)}</strong>
                    </div>
                  </div>
                )}

                <div className="space-y-4 relative before:absolute before:left-3.5 before:top-2 before:bottom-2 before:w-0.5 before:bg-gray-200 dark:before:bg-gray-700">
                  {(() => {
                    let steps: TrackingStep[] = [];
                    if (typeof selectedItem.tracking_details === 'string') {
                      try { steps = JSON.parse(selectedItem.tracking_details); } catch {}
                    } else if (Array.isArray(selectedItem.tracking_details)) {
                      steps = selectedItem.tracking_details;
                    }
                    if (steps.length === 0) {
                      return <p className="text-xs text-textMuted pl-8">등록된 상세 이력이 없습니다.</p>;
                    }
                    return steps.map((s, idx) => (
                      <div key={idx} className="relative flex items-start gap-4 pl-8">
                        <div className={`absolute left-1.5 top-1.5 w-4 h-4 rounded-full border-2 border-white dark:border-gray-900 flex items-center justify-center text-[9px] font-bold text-white ${
                          idx === steps.length - 1 ? 'bg-primary ring-4 ring-blue-100' : 'bg-gray-400 dark:bg-gray-600'
                        }`}>
                          {idx + 1}
                        </div>
                        <div className="flex-1 min-w-0 bg-gray-50/50 dark:bg-gray-800/40 p-3 rounded-xl border border-gray-100 dark:border-gray-800">
                          <div className="flex justify-between items-baseline gap-2">
                            <span className="text-[10px] font-bold text-primary uppercase">
                              STEP 0{idx + 1} • {s.kind}
                            </span>
                            <span className="text-[11px] text-gray-400 whitespace-nowrap">{s.timeString || s.time || ''}</span>
                          </div>
                          <p className="text-xs text-textMuted mt-1">{s.where} {s.tel && `(${s.tel})`}</p>
                        </div>
                      </div>
                    ));
                  })()}
                </div>
              </div>

              <div className="pt-4 border-t border-gray-100 dark:border-gray-800 flex justify-end">
                <button
                  onClick={() => setSelectedItem(null)}
                  className="px-5 py-2 bg-gray-900 text-white rounded-xl text-xs font-semibold hover:bg-black transition-colors"
                >
                  닫기
                </button>
              </div>
            </motion.div>
          </div>
        )}
      </AnimatePresence>

      {/* 운송장 취소 / 삭제 확인 모달 */}
      <AnimatePresence>
        {cancelTarget && (() => {
          const targetLineItems = parseLineItems(cancelTarget.line_items);
          const canRestoreStock = Boolean(cancelTarget.deduct_stock) && targetLineItems.length > 0;
          const isAlreadyMovingOrDelivered =
            cancelTarget.status_code !== 'AT_PICKUP' && cancelTarget.status_code !== 'PREPARING';

          return (
            <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 backdrop-blur-sm p-4">
              <motion.div
                initial={{ opacity: 0, scale: 0.95 }}
                animate={{ opacity: 1, scale: 1 }}
                exit={{ opacity: 0, scale: 0.95 }}
                className="bg-white dark:bg-gray-900 rounded-2xl max-w-md w-full p-6 shadow-2xl border border-gray-100 dark:border-gray-800"
              >
                <div className="flex justify-between items-start gap-3 pb-4 border-b border-gray-100 dark:border-gray-800">
                  <div>
                    <span className="text-xs font-bold text-red-600">{cancelTarget.carrier_name}</span>
                    <h3 className="text-lg font-bold text-textMain dark:text-white mt-0.5">
                      운송장 취소 및 삭제
                    </h3>
                    <p className="text-xs text-textMuted font-mono mt-0.5">
                      운송장: {cancelTarget.invoice_no}
                    </p>
                  </div>
                  <button
                    type="button"
                    disabled={canceling}
                    onClick={() => setCancelTarget(null)}
                    className="p-1 text-gray-400 hover:text-gray-600 rounded-lg disabled:opacity-50"
                  >
                    <X size={20} />
                  </button>
                </div>

                <div className="py-4 space-y-3 text-xs">
                  <div className="rounded-xl bg-gray-50 dark:bg-gray-800/70 border border-gray-200/80 dark:border-gray-700 p-3 space-y-2">
                    <div className="flex items-center justify-between text-textMuted">
                      <span>수령인 · 품목</span>
                      <span className="font-semibold text-textMain dark:text-white">
                        {cancelTarget.receiver_name} · {cancelTarget.item_name}
                      </span>
                    </div>
                    <div className="flex items-center justify-between text-textMuted">
                      <span>현재 진행 상태</span>
                      <span className="font-bold text-primary">{cancelTarget.status}</span>
                    </div>
                    {targetLineItems.length > 0 && (
                      <div className="pt-2 border-t border-gray-200 dark:border-gray-700">
                        <p className="text-[11px] font-semibold text-textMuted mb-1.5">
                          연동된 출고 품목 내역
                        </p>
                        <div className="flex flex-wrap gap-1.5">
                          {targetLineItems.map((entry, idx) => (
                            <span
                              key={`${entry.itemId}-${idx}`}
                              className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md bg-white dark:bg-gray-900 border border-gray-200 dark:border-gray-700 text-[11px] font-semibold text-textMain dark:text-gray-200"
                            >
                              {entry.itemName} · {formatQty(entry.quantity)}{entry.unit || ''}
                            </span>
                          ))}
                        </div>
                      </div>
                    )}
                  </div>

                  {isAlreadyMovingOrDelivered && (
                    <div className="flex items-start gap-2 rounded-xl border border-amber-200 dark:border-amber-800 bg-amber-50 dark:bg-amber-950/30 p-3 text-amber-800 dark:text-amber-200">
                      <AlertTriangle size={16} className="shrink-0 mt-0.5 text-amber-600" />
                      <p className="leading-relaxed">
                        이미 <strong>{cancelTarget.status}</strong> 단계의 배송건입니다. 택배 회수 또는 반품 입고가 실제로 확인된 경우에만 재고 복원을 선택하세요.
                      </p>
                    </div>
                  )}

                  {canRestoreStock ? (
                    <div className="flex items-start gap-2 rounded-xl border border-blue-100 dark:border-blue-900 bg-blue-50/70 dark:bg-blue-950/25 p-3 text-blue-900 dark:text-blue-200">
                      <RotateCcw size={15} className="shrink-0 mt-0.5 text-primary" />
                      <p className="leading-relaxed">
                        <strong>운송장 취소 (재고 복원)</strong>을 선택하면 위 수량만큼 현재 재고가 즉시 복원되고, 입출고 장부에 <strong>운송장 취소 재고 복원</strong> 조정 기록이 남습니다.
                      </p>
                    </div>
                  ) : (
                    <div className="flex items-start gap-2 rounded-xl border border-gray-200 dark:border-gray-700 bg-gray-50 dark:bg-gray-800/50 p-3 text-textMuted">
                      <Info size={15} className="shrink-0 mt-0.5" />
                      <p className="leading-relaxed">
                        재고 출고 연동이 적용되지 않은 배송건이므로 중복 복원 방지를 위해 <strong>목록에서만 삭제</strong>됩니다.
                      </p>
                    </div>
                  )}

                  {cancelError && (
                    <div
                      role="alert"
                      className="flex items-start gap-2 rounded-xl border border-red-200 dark:border-red-800 bg-red-50 dark:bg-red-950/30 p-3 text-red-700 dark:text-red-300"
                    >
                      <AlertCircle size={15} className="shrink-0 mt-0.5" />
                      <p className="leading-relaxed">{cancelError}</p>
                    </div>
                  )}
                </div>

                <div className="pt-3 border-t border-gray-100 dark:border-gray-800 flex flex-wrap justify-end gap-2">
                  <button
                    type="button"
                    disabled={canceling}
                    onClick={() => setCancelTarget(null)}
                    className="px-3.5 py-2 rounded-xl border border-gray-200 dark:border-gray-700 text-xs font-semibold text-textMuted hover:bg-gray-50 dark:hover:bg-gray-800 disabled:opacity-50"
                  >
                    닫기
                  </button>
                  <button
                    type="button"
                    disabled={canceling}
                    onClick={() => handleConfirmDelete(false)}
                    className="px-3.5 py-2 rounded-xl border border-red-200 dark:border-red-800 bg-red-50 dark:bg-red-950/30 text-red-700 dark:text-red-300 hover:bg-red-100 dark:hover:bg-red-900/40 text-xs font-semibold disabled:opacity-50"
                  >
                    {canceling ? '처리 중...' : canRestoreStock ? '목록만 삭제 (재고 유지)' : '목록에서 삭제'}
                  </button>
                  {canRestoreStock && (
                    <button
                      type="button"
                      disabled={canceling}
                      onClick={() => handleConfirmDelete(true)}
                      className="px-4 py-2 rounded-xl bg-primary hover:bg-blue-600 text-white text-xs font-semibold shadow-sm flex items-center gap-1.5 disabled:opacity-50"
                    >
                      <RotateCcw size={14} className={canceling ? 'animate-spin' : ''} />
                      {canceling ? '복원 중...' : '운송장 취소 (재고 복원)'}
                    </button>
                  )}
                </div>
              </motion.div>
            </div>
          );
        })()}
      </AnimatePresence>

    </div>
  );
}
