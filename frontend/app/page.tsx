"use client";

import React, { useEffect, useState, useCallback, useRef } from 'react';
import { motion, AnimatePresence } from 'framer-motion';
import { Bar, BarChart, CartesianGrid, Legend, ResponsiveContainer, Tooltip, XAxis, YAxis } from 'recharts';
import {
  AlertTriangle, CheckCircle, Package, TrendingUp, ArrowRight, ShieldCheck,
  Warehouse, Settings, X, Edit2, Sparkles, Barcode, Plus, Trash2, Box, Search
} from 'lucide-react';

import { useAuth } from '../context/AuthContext';
import SuperAdminConsole from '../components/SuperAdminConsole';
import { normalizeApiNumbers } from '../lib/normalizeApiNumbers';
import { formatQty } from '../lib/formatQuantity';
import { useBarcodeMode } from '../lib/barcodeMode';

type InventoryItem = {
  id: string;
  name: string;
  barcode?: string | null;
  status: string;
  statusLabel: string;
  current: number;
  safe: number;
  unit: string;
  packageUnit?: string | null;
  packageSize?: number;
  diffText: string;
  cycle?: string;
};

type ZoneData = {
  id: string;
  name: string;
  state: string;
  stateLabel: string;
  emptyRatio: number;
  temp: string;
  items: string[];
  capacity?: number;
  capacityUnit?: string;
  currentStockSum?: number;
};

type MovementDay = {
  day: string;
  inbound: number;
  outbound: number;
  adjustments: number;
  movementCount: number;
};

type ForecastItem = {
  itemId: string;
  itemName: string;
  unit: string;
  historyDays: number;
  safetyStockHistoryDays: number;
  status: string;
  forecastStatus: string;
  forecastOutflow1d: number | null;
  forecastOutflow7d: number | null;
  forecastOutflow30d: number | null;
  wapePct: number | null;
  baselineWapePct: number | null;
  validationSamples: number;
  outboundDays: number;
  safetyStockMode: 'manual' | 'auto';
  safetyStockPrompted: boolean;
  safetyStockLeadTimeDays: number;
  safetyStockServiceLevel: number;
  safetyStockEligible: boolean;
  suggestedSafetyStock: number | null;
  safetyStockFormula: string;
};

type ForecastData = {
  model: string;
  modelType: string;
  baselineModel: string;
  status: string;
  minimumHistoryDays: number;
  lookbackDays: number;
  validationWindowDays: number;
  minimumTrainingSamples: number;
  validationSamples: number;
  itemsWithEvaluableWape: number;
  wapePct: number | null;
  baselineWapePct: number | null;
  relativeImprovementPct: number | null;
  horizonBacktests?: Array<{ horizonDays: number; sampleCount: number; wapePct: number | null; baselineWapePct: number | null; relativeImprovementPct: number | null; forecastVolume: number }>;
  stockoutRatePct: number | null;
  stockoutMetricStatus?: string;
  stockoutMetricReason: string;
  stockoutCount?: number;
  fulfilledOutboundCount?: number;
  stockoutUnits?: number;
  onTimeDispatchRatePct?: number | null;
  onTimeDispatchStatus?: string;
  onTimeDispatchReason?: string;
  onTimeDispatchCount?: number;
  totalSlaDispatchCount?: number;
  items: ForecastItem[];
};

async function readApiResponse<T>(response: Response, fallback: string): Promise<T & { error?: string }> {
  const text = await response.text();
  try {
    return JSON.parse(text) as T & { error?: string };
  } catch {
    return { error: text.trim() || `${fallback} (${response.status})` } as T & { error?: string };
  }
}

function getOutboundTrend(rows: MovementDay[]) {
  const active = rows.filter((row) => row.movementCount > 0);
  if (active.length < 2) return '실제 변동 데이터가 2일 이상 쌓이면 출고 추세를 계산합니다.';
  const midpoint = Math.floor(active.length / 2);
  const average = (values: MovementDay[]) => values.reduce((sum, row) => sum + row.outbound, 0) / values.length;
  const firstHalf = average(active.slice(0, midpoint));
  const secondHalf = average(active.slice(midpoint));
  if (firstHalf === 0 && secondHalf === 0) return '선택 기간에 기록된 출고가 없습니다.';
  const change = firstHalf === 0 ? 100 : ((secondHalf - firstHalf) / firstHalf) * 100;
  if (Math.abs(change) < 5) return '최근 기록 기준 출고량이 대체로 비슷합니다.';
  return `최근 출고량이 이전 구간보다 ${Math.abs(Math.round(change))}% ${change > 0 ? '증가' : '감소'}했습니다. 과거 기록 요약이며 미래 예측은 아닙니다.`;
}

export default function InventoryDashboard() {
  const { user } = useAuth();
  
  // 역할 구분: Yewon은 서버 관리자(사장님/대표), 창고 관리자는 재고/구역 수기 관리자
  const isSuperAdmin = user?.role === '서버 관리자';
  const isWarehouseAdmin = user?.role === '관리자' || user?.role === '총괄';
  const canRegisterInventory = isWarehouseAdmin || user?.role === '창고지기';

  const [items, setItems] = useState<InventoryItem[]>([]);
  const [inventoryMetricsAvailable, setInventoryMetricsAvailable] = useState(false);
  const [zones, setZones] = useState<ZoneData[]>([]);
  const [movementDays, setMovementDays] = useState<MovementDay[]>([]);
  const [forecastData, setForecastData] = useState<ForecastData | null>(null);
  const [inventoryView, setInventoryView] = useState<'classic' | 'heatmap' | 'gridHeatmap'>('classic');
  const [inventorySearch, setInventorySearch] = useState('');
  const [heatmapSearch, setHeatmapSearch] = useState('');
  const [heatmapTooltip, setHeatmapTooltip] = useState<{ item: InventoryItem; left: number; top: number } | null>(null);
  const [isDarkTheme, setIsDarkTheme] = useState(false);
  const [loading, setLoading] = useState(true);
  const safetyPromptRunningRef = useRef(false);
  const safetyPromptedItemsRef = useRef(new Set<string>());

  // 구역 설정 모달 상태
  const [showZoneModal, setShowZoneModal] = useState(false);
  const [editingZone, setEditingZone] = useState<ZoneData | null>(null);
  const [selectedItems, setSelectedItems] = useState<string[]>([]);
  const [savingZone, setSavingZone] = useState(false);

  // 수기 재고 품목 추가 모달 상태
  const [showAddInvModal, setShowAddInvModal] = useState(false);
  const [newInvName, setNewInvName] = useState('');
  const [newInvBarcode, setNewInvBarcode] = useState('');
  const [barcodeMode] = useBarcodeMode();
  const [newInvCurrent, setNewInvCurrent] = useState<string>('');
  const [newInvSafe, setNewInvSafe] = useState<string>('');
  const [newInvUnit, setNewInvUnit] = useState('ea');
  const [newInvPackageUnit, setNewInvPackageUnit] = useState('');
  const [newInvPackageSize, setNewInvPackageSize] = useState<string>('1');
  const [newInvPalletUnit, setNewInvPalletUnit] = useState('');
  const [newInvPalletSize, setNewInvPalletSize] = useState<string>('1');
  const [newInvCycle, setNewInvCycle] = useState('월간');
  const [savingInv, setSavingInv] = useState(false);

  // 수기 창고 구역 추가 모달 상태
  const [showAddZoneModal, setShowAddZoneModal] = useState(false);
  const [newZoneId, setNewZoneId] = useState('');
  const [newZoneName, setNewZoneName] = useState('');
  const [newZoneTemp, setNewZoneTemp] = useState('-20°C');
  const [newZoneCapacity, setNewZoneCapacity] = useState<number>(100000);
  const [newZoneCapacityUnit, setNewZoneCapacityUnit] = useState('ea');
  const [newZoneSelectedItems, setNewZoneSelectedItems] = useState<string[]>([]);
  const [creatingZone, setCreatingZone] = useState(false);
  const fetchInFlightRef = useRef(false);

  const parseSafeJson = async (res: Response) => {
    const text = await res.text();
    try {
      return { ok: res.ok, status: res.status, data: JSON.parse(text) as unknown, raw: text };
    } catch {
      return { ok: res.ok, status: res.status, data: null as unknown, raw: text };
    }
  };

  // 재고 및 구역 데이터 불러오기 (예측 API가 지연되어도 품목·구역·입출고 현황이 먼저 표시되도록 분리)
  const fetchData = useCallback(async (background = false) => {
    if (!user) return;
    if (background && fetchInFlightRef.current) return;
    fetchInFlightRef.current = true;
    const warehouseId = encodeURIComponent(user.warehouseId || 'wh_wjmals');

    const loadInventory = fetch(`/api/inventory?warehouseId=${warehouseId}`)
      .then(async (res) => {
        const parsed = await parseSafeJson(res);
        if (parsed.ok && Array.isArray(parsed.data)) {
          setItems(normalizeApiNumbers(parsed.data) as InventoryItem[]);
          setInventoryMetricsAvailable(true);
        } else {
          setInventoryMetricsAvailable(false);
        }
      })
      .catch(() => {
        setInventoryMetricsAvailable(false);
      });

    const loadZones = fetch(`/api/zones?warehouseId=${warehouseId}`)
      .then(async (res) => {
        const parsed = await parseSafeJson(res);
        if (parsed.ok && Array.isArray(parsed.data)) {
          setZones(normalizeApiNumbers(parsed.data) as ZoneData[]);
        }
      })
      .catch(() => {});

    const loadMovements = fetch(`/api/inventory/movements?warehouseId=${warehouseId}&days=30`)
      .then(async (res) => {
        const parsed = await parseSafeJson(res);
        if (parsed.ok && Array.isArray(parsed.data)) {
          setMovementDays(normalizeApiNumbers(parsed.data) as MovementDay[]);
        }
      })
      .catch(() => {});

    const loadForecast = fetch(`/api/inventory/forecast?warehouseId=${warehouseId}&historyDays=1095`)
      .then(async (res) => {
        const parsed = await parseSafeJson(res);
        const fc = parsed.data as ForecastData | null;
        if (parsed.ok && fc && Array.isArray(fc.items)) {
          setForecastData(normalizeApiNumbers(fc));
        }
      })
      .catch(() => {});

    try {
      await Promise.allSettled([loadInventory, loadZones, loadMovements]);
      setLoading(false);
      await loadForecast;
    } catch (e) {
      console.error(e);
    } finally {
      fetchInFlightRef.current = false;
      setLoading(false);
    }
  }, [user]);

  useEffect(() => {
    if (user) {
      fetchData();
      const timer = setInterval(() => {
        void fetchData(true);
      }, 15000);
      return () => clearInterval(timer);
    }
  }, [user, fetchData]);

  useEffect(() => {
    if (!user || !forecastData || safetyPromptRunningRef.current) return;
    const candidates = forecastData.items.filter((item) =>
      item.safetyStockEligible && item.safetyStockMode === 'manual' && !item.safetyStockPrompted
      && item.suggestedSafetyStock !== null && !safetyPromptedItemsRef.current.has(item.itemId)
    );
    if (candidates.length === 0) return;
    safetyPromptRunningRef.current = true;
    void (async () => {
      try {
        for (const item of candidates) {
          safetyPromptedItemsRef.current.add(item.itemId);
          const useAutomatic = window.confirm(
            `${item.itemName}의 출고 데이터가 충분히 쌓였습니다 (${item.safetyStockHistoryDays}일, 출고 기록 ${item.outboundDays}일).\n\n최근 최대 180일의 출고 변동을 이용해 안전재고 ${formatQty(item.suggestedSafetyStock)} ${item.unit}를 자동 계산했습니다.\n\n자동 계산으로 전환할까요? 취소를 선택하면 현재 설정을 유지하고 이 안내는 다시 표시하지 않습니다.`
          );
          const response = await fetch('/api/inventory/safety-stock', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
              id: item.itemId,
              warehouseId: user.warehouseId || 'wh_wjmals',
              mode: useAutomatic ? 'auto' : 'manual',
              leadTimeDays: item.safetyStockLeadTimeDays || 7,
            }),
          });
          const result = await readApiResponse<InventoryItem>(response, `${item.itemName} 안전재고 설정을 저장하지 못했습니다.`);
          if (!response.ok) {
            window.alert(result.error || `${item.itemName} 안전재고 설정을 저장하지 못했습니다.`);
            continue;
          }
          setItems((current) => current.map((entry) => entry.id === item.itemId ? { ...entry, safe: result.safe, status: result.status, statusLabel: result.statusLabel } : entry));
        }
      } catch (error) {
        console.error('안전재고 설정 저장 실패', error);
      } finally {
        safetyPromptRunningRef.current = false;
        await fetchData();
      }
    })();
  }, [fetchData, forecastData, user]);

  // 수요예측 필터 선택

  // 창고 관리자가 재고 품목 수기 신규 등록
  const handleAddInventory = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!newInvName.trim()) return;
    setSavingInv(true);
    try {
      const res = await fetch('/api/inventory', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          name: newInvName.trim(),
          barcode: barcodeMode === 'custom' ? newInvBarcode.trim() || undefined : undefined,
          generateBarcode: barcodeMode === 'generated',
          current: Number(newInvCurrent || 0),
          safe: Number(newInvSafe || 0),
          unit: newInvUnit.trim() || 'ea',
          packageUnit: newInvPackageUnit.trim() || undefined,
          packageSize: Number(newInvPackageSize) || 1,
          palletUnit: newInvPalletUnit.trim() || undefined,
          palletSize: Number(newInvPalletSize) || 1,
          note: '초기 재고 등록',
          cycle: newInvCycle,
          warehouseId: user?.warehouseId,
        }),
      });
      if (res.ok) {
        setShowAddInvModal(false);
        setNewInvName('');
        setNewInvBarcode('');
        setNewInvCurrent('');
        setNewInvSafe('');
        setNewInvUnit('ea');
        setNewInvPackageUnit('');
        setNewInvPackageSize('1');
        setNewInvPalletUnit('');
        setNewInvPalletSize('1');
        await fetchData();
      } else {
        alert('재고 품목 추가 실패');
      }
    } catch (err) {
      alert('오류가 발생했습니다.');
    } finally {
      setSavingInv(false);
    }
  };

  // 재고 품목 삭제
  const handleDeleteInventory = async (id: string, name: string) => {
    if (!confirm(`'${name}' 재고 품목을 정말 삭제하시겠습니까?`)) return;
    try {
      const res = await fetch(`/api/inventory?id=${encodeURIComponent(id)}&warehouseId=${encodeURIComponent(user?.warehouseId || 'wh_wjmals')}`, { method: 'DELETE' });
      if (res.ok) {
        await fetchData();
      } else {
        alert('삭제 실패');
      }
    } catch (e) {
      alert('삭제 중 오류 발생');
    }
  };

  // 창고 구역 수기 신규 추가
  const handleAddZone = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!newZoneId.trim() || !newZoneName.trim()) return;
    const warehouseId = user?.warehouseId || 'wh_wjmals';
    const targetZoneId = newZoneId.trim();
    const assignedElsewhere = getAssignedItemsInOtherZones(targetZoneId || undefined);
    const filteredNewItems = newZoneSelectedItems.filter((itemName) => !assignedElsewhere.has(itemName.trim().toLowerCase()));
    setCreatingZone(true);
    try {
      const res = await fetch('/api/zones', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          id: targetZoneId,
          name: newZoneName.trim(),
          temp: newZoneTemp,
          capacity: Number(newZoneCapacity),
          capacityUnit: newZoneCapacityUnit.trim(),
          items: filteredNewItems,
          warehouseId,
        }),
      });
      const parsed = await parseSafeJson(res);
      if (res.ok) {
        const createdZone = parsed.data && typeof parsed.data === 'object' ? normalizeApiNumbers(parsed.data as ZoneData) : null;
        if (createdZone?.id) {
          setZones(prev => {
            const exists = prev.some(z => z.id === createdZone.id);
            const next = exists ? prev.map(z => (z.id === createdZone.id ? createdZone : z)) : [...prev, createdZone];
            return next.sort((a, b) => a.id.localeCompare(b.id));
          });
        }
        setShowAddZoneModal(false);
        setNewZoneId('');
        setNewZoneName('');
        setNewZoneSelectedItems([]);
        setCreatingZone(false);
        void fetchData();
      } else {
        const errMsg =
          (parsed.data && typeof parsed.data === 'object' && 'error' in parsed.data && String((parsed.data as { error?: unknown }).error || '')) ||
          parsed.raw ||
          `구역 추가 실패 (${res.status})`;
        alert(errMsg);
      }
    } catch {
      alert('오류 발생: 서버 연결 시간이 초과되었거나 네트워크 오류가 발생했습니다.');
    } finally {
      setCreatingZone(false);
    }
  };

  // 창고 구역 삭제
  const handleDeleteZone = async (id: string, name: string) => {
    if (!confirm(`'${name}' 구역을 정말 삭제하시겠습니까?`)) return;
    try {
      const res = await fetch(`/api/zones?id=${encodeURIComponent(id)}&warehouseId=${encodeURIComponent(user?.warehouseId || 'wh_wjmals')}`, { method: 'DELETE' });
      if (res.ok) {
        await fetchData();
      } else {
        alert('삭제 실패');
      }
    } catch (e) {
      alert('삭제 중 오류 발생');
    }
  };

  // 비로그인 상태일 때: 시스템 소개 & 랜딩 쇼케이스 페이지 출력
  if (!user) {
    return (
      <div className="flex flex-col gap-12 font-sans pb-16 max-w-[1100px] mx-auto">
        {/* Hero Section */}
        <section className="text-center py-12 px-6 bg-gradient-to-b from-blue-50/80 via-white to-gray-50/50 dark:from-gray-900 dark:to-gray-950 rounded-3xl border border-blue-100/60 dark:border-gray-800 shadow-sm space-y-6">
          <div className="inline-flex items-center gap-2 px-4 py-1.5 rounded-full bg-blue-100/80 dark:bg-blue-900/50 text-primary font-bold text-xs">
            <Sparkles className="w-4 h-4 text-blue-500" />
            AI Native Smart Warehouse Management System
          </div>

          <h1 className="text-4xl md:text-5xl font-black tracking-tight text-gray-900 dark:text-white leading-tight">
            차세대 스마트 물류 & 재고 관리 플랫폼
          </h1>

          <p className="text-base md:text-lg text-textMuted max-w-2xl mx-auto leading-relaxed">
            바코드 판독, 재고 입출고 장부, 실재고 기반 구역 점유율과 택배사 조회를 지원합니다. 미래 수요 예측은 제공하지 않습니다.
          </p>

          <div className="flex flex-wrap items-center justify-center gap-4 pt-2">
            <a
              href="/login"
              className="px-8 py-4 bg-primary hover:bg-blue-600 text-white rounded-2xl font-bold text-sm shadow-lg shadow-blue-500/25 flex items-center gap-2 transition-all active:scale-95 cursor-pointer"
            >
              로그인하고 접속하기
              <ArrowRight className="w-4 h-4" />
            </a>

            <a
              href="/signup"
              className="px-8 py-4 bg-white dark:bg-gray-800 hover:bg-gray-100 text-gray-900 dark:text-white border border-gray-200 dark:border-gray-700 rounded-2xl font-bold text-sm transition-all cursor-pointer"
            >
              창고 관리자 / 창고지기 가입
            </a>
          </div>
        </section>

        {/* 4 Core Pillars Grid */}
        <section className="space-y-6">
          <div className="text-center">
            <h2 className="text-2xl font-bold text-gray-900 dark:text-white">
              스마트 WMS 4대 핵심 기능
            </h2>
            <p className="text-xs text-textMuted mt-1">현장 물류 효율성을 극대화하기 위한 지능형 핵심 모듈</p>
          </div>

          <div className="grid grid-cols-1 md:grid-cols-2 gap-6">
            <div className="bg-white dark:bg-gray-900 border border-gray-100 dark:border-gray-800 rounded-3xl p-6 shadow-sm hover:shadow-md transition-all space-y-3">
              <div className="w-12 h-12 rounded-2xl bg-blue-50 dark:bg-blue-950/40 text-primary flex items-center justify-center font-bold">
                <Barcode className="w-6 h-6" />
              </div>
              <h3 className="text-lg font-bold text-gray-900 dark:text-white">
                1. 품목 검색 및 입출고 수량 조정
              </h3>
              <p className="text-xs text-textMuted leading-relaxed">
                ZXing 카메라 판독 또는 입력한 바코드/SKU·품목 ID·이름으로 재고를 찾아 입고와 출고를 기록합니다.
              </p>
            </div>

            <div className="bg-white dark:bg-gray-900 border border-gray-100 dark:border-gray-800 rounded-3xl p-6 shadow-sm hover:shadow-md transition-all space-y-3">
              <div className="w-12 h-12 rounded-2xl bg-emerald-50 dark:bg-emerald-950/40 text-emerald-700 flex items-center justify-center font-bold">
                <Sparkles className="w-6 h-6" />
              </div>
              <h3 className="text-lg font-bold text-gray-900 dark:text-white">
                2. 출고 이력 기반 AI 수요예측
              </h3>
              <p className="text-xs text-textMuted leading-relaxed">
                승인된 일별 출고 이력으로 Random Forest를 학습해 1·7·30일 출고량을 추정하고, 마지막 180일 홀드아웃에서 이동평균 기준선과 비교합니다.
              </p>
            </div>

            <div className="bg-white dark:bg-gray-900 border border-gray-100 dark:border-gray-800 rounded-3xl p-6 shadow-sm hover:shadow-md transition-all space-y-3">
              <div className="w-12 h-12 rounded-2xl bg-emerald-50 dark:bg-emerald-950/40 text-emerald-600 flex items-center justify-center font-bold">
                <Warehouse className="w-6 h-6" />
              </div>
              <h3 className="text-lg font-bold text-gray-900 dark:text-white">
                3. 창고 구역 및 용량 관리
              </h3>
              <p className="text-xs text-textMuted leading-relaxed">
                창고 구역의 이름, 보관 온도, 용량, 품목 메타데이터를 관리합니다. 재고로 자동 계산되는 공실률은 아직 제공하지 않습니다.
              </p>
            </div>

            <div className="bg-white dark:bg-gray-900 border border-gray-100 dark:border-gray-800 rounded-3xl p-6 shadow-sm hover:shadow-md transition-all space-y-3">
              <div className="w-12 h-12 rounded-2xl bg-amber-50 dark:bg-amber-950/40 text-amber-600 flex items-center justify-center font-bold">
                <ShieldCheck className="w-6 h-6" />
              </div>
              <h3 className="text-lg font-bold text-gray-900 dark:text-white">
                4. 서버 관리자 & 창고 관리자 역할 분리
              </h3>
              <p className="text-xs text-textMuted leading-relaxed">
                서버 관리자는 신규 창고 관리자 가입을 총괄 승인하고, 창고 관리자는 본인 창고의 재고/구역을 수기로 관리합니다.
              </p>
            </div>
          </div>
        </section>
      </div>
    );
  }

  // 👑 서버 관리자(Yewon) 로그인 시: 전용 계정 승인 & 전체 창고 관제 센터만 전면 출력
  if (isSuperAdmin) {
    return <SuperAdminConsole />;
  }

  // 로그인 상태일 때: 현재 재고와 창고 현황 대시보드 출력
  const stockTotalsByUnit = Array.from(items.reduce((totals, item) => {
    const unit = item.unit || '단위 미지정';
    const current = totals.get(unit) || { current: 0, safe: 0 };
    current.current += item.current || 0;
    current.safe += item.safe || 0;
    totals.set(unit, current);
    return totals;
  }, new Map<string, { current: number; safe: number }>()).entries());
  const isUnsetSafe = (item: InventoryItem) => item.safe <= 0;
  const shortageItems = items.filter(i => !isUnsetSafe(i) && i.status === 'shortage');
  const overstockItems = items.filter(i => !isUnsetSafe(i) && i.status === 'overstock');
  const safeItems = items.filter(i => !isUnsetSafe(i) && i.status === 'safe');
  const inventorySearchKey = inventorySearch.trim().toLocaleLowerCase();
  const visibleInventoryItems = items.filter((item) =>
    !inventorySearchKey
    || item.name.toLocaleLowerCase().includes(inventorySearchKey)
    || item.id.toLocaleLowerCase().includes(inventorySearchKey)
    || item.barcode?.toLocaleLowerCase().includes(inventorySearchKey)
  );
  const heatmapSearchKey = heatmapSearch.trim().toLocaleLowerCase();
  const gridHeatmapItems = items.filter((item) =>
    !heatmapSearchKey
    || item.name.toLocaleLowerCase().includes(heatmapSearchKey)
    || item.id.toLocaleLowerCase().includes(heatmapSearchKey)
    || item.barcode?.toLocaleLowerCase().includes(heatmapSearchKey)
  );
  const replenishmentItems = gridHeatmapItems
    .filter((item) => item.safe > 0 && item.current < item.safe)
    .sort((a, b) => (b.safe - b.current) / b.safe - (a.safe - a.current) / a.safe);

  const getAssignedItemsInOtherZones = (excludeZoneId?: string) => {
    const assigned = new Set<string>();
    zones.forEach((zone) => {
      if (excludeZoneId && zone.id === excludeZoneId) return;
      (zone.items || []).forEach((itemName) => assigned.add(itemName.trim().toLowerCase()));
    });
    return assigned;
  };

  const getAvailableItemsForZone = (excludeZoneId?: string) => {
    const assigned = getAssignedItemsInOtherZones(excludeZoneId);
    return items.filter((item) => !assigned.has(item.name.trim().toLowerCase()));
  };

  const availableNewZoneItems = getAvailableItemsForZone(newZoneId.trim() || undefined);
  const availableEditZoneItems = editingZone ? getAvailableItemsForZone(editingZone.id) : [];

  // 구역 수정 모달 열기
  const handleOpenZoneEdit = (zone: ZoneData) => {
    const assignedElsewhere = getAssignedItemsInOtherZones(zone.id);
    setEditingZone(zone);
    setSelectedItems((zone.items || []).filter((itemName) => !assignedElsewhere.has(itemName.trim().toLowerCase())));
    setShowZoneModal(true);
  };

  // 품목 선택 토글
  const toggleItemSelection = (itemName: string) => {
    setSelectedItems(prev =>
      prev.includes(itemName)
        ? prev.filter(i => i !== itemName)
        : [...prev, itemName]
    );
  };

  const toggleNewZoneItemSelection = (itemName: string) => {
    setNewZoneSelectedItems(prev =>
      prev.includes(itemName)
        ? prev.filter(i => i !== itemName)
        : [...prev, itemName]
    );
  };

  const getHeatmapCardClasses = (item: InventoryItem) => {
    if (isUnsetSafe(item)) {
      return isDarkTheme
        ? 'border-slate-700 bg-slate-900/60 text-slate-100'
        : 'border-slate-200 bg-slate-100 text-slate-800';
    }

    if (item.status === 'safe') {
      return isDarkTheme
        ? 'border-emerald-700 bg-emerald-950/60 text-emerald-50'
        : 'border-emerald-200 bg-emerald-50 text-emerald-900';
    }

    if (item.status === 'shortage') {
      return isDarkTheme
        ? 'border-red-700 bg-red-950/60 text-red-50'
        : 'border-red-200 bg-red-50 text-red-900';
    }

    return isDarkTheme
      ? 'border-amber-700 bg-amber-950/60 text-amber-50'
      : 'border-amber-200 bg-amber-50 text-amber-900';
  };

  const getGridHeatmapBand = (item: InventoryItem) => {
    if (item.safe <= 0) {
      return { label: '안전재고 미설정', className: 'bg-slate-300 text-slate-800 dark:bg-slate-700 dark:text-slate-100' };
    }
    const coverage = (item.current / item.safe) * 100;
    const label = item.statusLabel;
    if (coverage < 50) return { label, className: 'bg-amber-600 text-white' };
    if (coverage < 100) return { label, className: 'bg-yellow-300 text-yellow-950' };
    if (coverage < 150) return { label, className: 'bg-sky-200 text-sky-950' };
    if (coverage < 200) return { label, className: 'bg-blue-500 text-white' };
    return { label, className: 'bg-blue-900 text-white' };
  };

  const showGridHeatmapTooltip = (item: InventoryItem, target: HTMLElement) => {
    const rect = target.getBoundingClientRect();
    const tooltipWidth = 272;
    const tooltipHeight = 156;
    const left = rect.right + tooltipWidth + 12 <= window.innerWidth
      ? rect.right + 12
      : Math.max(12, rect.left - tooltipWidth - 12);
    const top = Math.max(12, Math.min(rect.top, window.innerHeight - tooltipHeight - 12));
    setHeatmapTooltip({ item, left, top });
  };

  // 구역 설정 저장
  const handleSaveZone = async () => {
    if (!editingZone) return;
    const assignedElsewhere = getAssignedItemsInOtherZones(editingZone.id);
    const filteredSelectedItems = selectedItems.filter((itemName) => !assignedElsewhere.has(itemName.trim().toLowerCase()));
    setSavingZone(true);
    try {
      const res = await fetch('/api/zones', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          ...editingZone,
          items: filteredSelectedItems,
          warehouseId: user?.warehouseId || 'wh_wjmals',
        }),
      });
      const parsed = await parseSafeJson(res);
      if (!res.ok) {
        const errMsg =
          (parsed.data && typeof parsed.data === 'object' && 'error' in parsed.data && String((parsed.data as { error?: unknown }).error || '')) ||
          parsed.raw ||
          `구역 저장 실패 (${res.status})`;
        alert(errMsg);
        return;
      }
      const savedZone = parsed.data && typeof parsed.data === 'object' ? normalizeApiNumbers(parsed.data as ZoneData) : null;
      if (savedZone?.id) {
        setZones((prev) => prev.map((z) => (z.id === savedZone.id ? savedZone : z)));
      }
      setShowZoneModal(false);
      void fetchData();
    } catch {
      alert('구역 저장 중 오류가 발생했습니다.');
    } finally {
      setSavingZone(false);
    }
  };

  return (
    <div className="flex flex-col gap-10 font-sans pb-16">
      
      {/* 👑 서버 관리자(Yewon) 전용 관제 콘솔 */}
      {isSuperAdmin && <SuperAdminConsole />}

      {/* 상단 헤더 */}
      <header className="flex flex-col md:flex-row justify-between items-start md:items-end gap-4 border-b border-gray-200 dark:border-gray-800 pb-6">
        <div>
          <div className="flex items-center gap-2 mb-1">
            <span className="text-primary text-xs font-bold tracking-wider uppercase block">
              SMART WMS INVENTORY OPERATIONS
            </span>
            <span className={`px-2.5 py-0.5 rounded-full text-[11px] font-bold ${
              isSuperAdmin
                ? 'bg-purple-100 text-purple-800 dark:bg-purple-900/50 dark:text-purple-300'
                : isWarehouseAdmin
                ? 'bg-blue-100 text-blue-800 dark:bg-blue-900/50 dark:text-blue-300'
                : 'bg-emerald-100 text-emerald-800 dark:bg-emerald-900/50 dark:text-emerald-300'
            }`}>
              {user.role} 접속 중
            </span>
          </div>
          <h1 className="text-3xl font-bold tracking-tight text-textMain dark:text-white">
            스마트 재고 관리 대시보드
          </h1>
          <p className="text-sm text-textMuted mt-1">
            현재 재고 상태와 창고 구역 정보를 확인하고 운영 기록을 관리합니다.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          {/* 창고 관리자(role === '관리자') 전용 수기 추가 버튼들 */}
          {canRegisterInventory && (
            <button
              onClick={() => setShowAddInvModal(true)}
              className="flex items-center gap-1.5 bg-emerald-600 hover:bg-emerald-700 text-white px-4 py-2.5 rounded-xl font-bold text-xs shadow-sm transition-all"
            >
              <Plus size={16} />
              재고 품목 수기 추가
            </button>
          )}

          {isWarehouseAdmin && (
            <>
              <button
                onClick={() => setShowAddZoneModal(true)}
                className="flex items-center gap-1.5 bg-purple-600 hover:bg-purple-700 text-white px-4 py-2.5 rounded-xl font-bold text-xs shadow-sm transition-all"
              >
                <Plus size={16} />
                창고 구역 수기 추가
              </button>
            </>
          )}

          <a
            href="/report"
            className="flex items-center gap-2 bg-primary hover:bg-blue-600 text-white px-5 py-2.5 rounded-xl font-semibold text-xs shadow-sm transition-all"
          >
            AI 리포트 상세 분석
            <ArrowRight size={15} />
          </a>
        </div>
      </header>

      {/* 핵심 지표 KPI 카드 (DB 실시간 연동) */}
      <section className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-5">
        <div className="bg-white dark:bg-gray-900 border border-gray-100 dark:border-gray-800 p-6 rounded-2xl shadow-sm">
          <div className="flex justify-between items-center text-textMuted mb-2">
            <span className="text-xs font-bold uppercase">총 보관 재고량</span>
            <Warehouse size={18} className="text-primary" />
          </div>
          <h3 className="text-xl sm:text-2xl font-bold text-textMain dark:text-white break-words">
            {loading ? '—' : stockTotalsByUnit.length
              ? stockTotalsByUnit.map(([unit, totals]) => `${formatQty(totals.current)} ${unit}`).join(' · ')
              : '0'}
          </h3>
          <p className="text-xs text-textMuted mt-1">총 {items.length}개 보관 품목 운용 중</p>
        </div>

        <div className="bg-white dark:bg-gray-900 border border-gray-100 dark:border-gray-800 p-6 rounded-2xl shadow-sm">
          <div className="flex justify-between items-center text-textMuted mb-2">
            <span className="text-xs font-bold uppercase">안전 재고 품목</span>
            <ShieldCheck size={18} className="text-green-500" />
          </div>
          <h3 className="text-2xl font-bold text-green-600">
            {loading ? '—' : `${safeItems.length} 개`}
          </h3>
          <p className="text-xs text-textMuted mt-1">정상 수급 유지 중</p>
        </div>

        <div className="bg-white dark:bg-gray-900 border border-gray-100 dark:border-gray-800 p-6 rounded-2xl shadow-sm">
          <div className="flex justify-between items-center text-textMuted mb-2">
            <span className="text-xs font-bold uppercase">재고 부족 (긴급발주)</span>
            <AlertTriangle size={18} className="text-red-500" />
          </div>
          <h3 className="text-2xl font-bold text-red-600">
            {loading ? '—' : `${shortageItems.length} 개`}
          </h3>
          <p className="text-xs text-red-500 font-semibold mt-1">
            {shortageItems.length > 0 ? `${shortageItems.map(s => s.name).join(', ')} 등` : '부족 품목 없음'}
          </p>
        </div>

        <div className="bg-white dark:bg-gray-900 border border-gray-100 dark:border-gray-800 p-6 rounded-2xl shadow-sm">
          <div className="flex justify-between items-center text-textMuted mb-2">
            <span className="text-xs font-bold uppercase">재고 과다 (조기출하)</span>
            <Package size={18} className="text-amber-500" />
          </div>
          <h3 className="text-2xl font-bold text-amber-600">
            {loading ? '—' : `${overstockItems.length} 개`}
          </h3>
          <p className="text-xs text-textMuted mt-1">창고 점유율 초과 주의</p>
        </div>
      </section>

      {/* 보관 재고 품목 목록 & 수량 관리 테이블 */}
      <section className="bg-white dark:bg-gray-900 border border-gray-100 dark:border-gray-800 rounded-2xl p-6 shadow-sm space-y-4">
        <div className="flex flex-col gap-3 border-b border-gray-100 dark:border-gray-800 pb-3 md:flex-row md:items-center md:justify-between">
          <div>
            <h2 className="text-lg font-bold text-textMain dark:text-white flex items-center gap-2">
              <Box className="w-5 h-5 text-emerald-600" />
              보관 재고 품목 상세 현황 ({items.length}개)
            </h2>
            <p className="text-xs text-textMuted mt-0.5">실재고 수치 및 창고 관리자 수기 데이터 편집</p>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <div className="inline-flex rounded-xl border border-gray-200 bg-gray-100 p-1 dark:border-gray-700 dark:bg-gray-800">
              {([
                ['classic', '일반 보기'],
                ['heatmap', '카드 히트맵'],
                ['gridHeatmap', '격자 히트맵'],
              ] as const).map(([mode, label]) => (
                <button
                  key={mode}
                  type="button"
                  onClick={() => { setInventoryView(mode); setHeatmapTooltip(null); }}
                  className={`rounded-lg px-3 py-1.5 text-[11px] font-bold transition-all ${
                    inventoryView === mode
                      ? 'bg-white text-primary shadow-sm dark:bg-gray-900 dark:text-emerald-300'
                      : 'text-textMuted'
                  }`}
                >
                  {label}
                </button>
              ))}
            </div>

            {canRegisterInventory && (
              <button
                onClick={() => setShowAddInvModal(true)}
                className="px-3.5 py-1.5 bg-emerald-50 dark:bg-emerald-950/40 text-emerald-600 border border-emerald-200 dark:border-emerald-800 rounded-xl text-xs font-bold flex items-center gap-1 hover:bg-emerald-100 transition-all"
              >
                <Plus size={14} />
                품목 수기 추가
              </button>
            )}
          </div>
        </div>

        {items.length > 0 && inventoryView !== 'gridHeatmap' && (
          <label className="relative block w-full max-w-sm">
            <Search className="absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-textMuted" />
            <input
              value={inventorySearch}
              onChange={(event) => setInventorySearch(event.target.value)}
              placeholder="품목명, 코드, 바코드 검색"
              aria-label="재고 품목 검색"
              className="w-full rounded-md border border-gray-200 bg-white py-2 pl-9 pr-3 text-xs dark:border-gray-700 dark:bg-gray-900"
            />
          </label>
        )}

        {items.length === 0 ? (
          <div className="p-8 text-center bg-gray-50 dark:bg-gray-800/40 rounded-xl space-y-2">
            <p className="text-xs text-textMuted">등록된 재고 품목이 없습니다. 창고 관리자 권한 계정으로 로그인 후 수기로 등록할 수 있습니다.</p>
          </div>
        ) : inventoryView === 'gridHeatmap' ? (
          <div className="grid gap-4 xl:grid-cols-[minmax(0,1fr)_18rem]">
            <div className="min-w-0 space-y-3">
              <div className="flex flex-wrap items-center gap-3">
                <label className="relative min-w-[220px] flex-1">
                  <Search className="absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-textMuted" />
                  <input
                    value={heatmapSearch}
                    onChange={(event) => { setHeatmapSearch(event.target.value); setHeatmapTooltip(null); }}
                    placeholder="품목코드, 이름, 바코드 검색"
                    aria-label="히트맵 품목 검색"
                    className="w-full rounded-md border border-gray-200 bg-white py-2 pl-9 pr-3 text-xs dark:border-gray-700 dark:bg-gray-900"
                  />
                </label>
                <div className="flex flex-wrap gap-x-3 gap-y-1 text-[10px] text-textMuted" aria-label="안전재고 대비 재고 비율 범례">
                  {[
                    ['bg-slate-300 dark:bg-slate-700', '미설정'],
                    ['bg-amber-600', '50% 미만'],
                    ['bg-yellow-300', '50-100%'],
                    ['bg-sky-200', '100-150%'],
                    ['bg-blue-500', '150-200%'],
                    ['bg-blue-900', '200% 이상'],
                  ].map(([color, label]) => (
                    <span key={label} className="inline-flex items-center gap-1 whitespace-nowrap">
                      <span className={`h-3 w-3 rounded-sm ${color}`} />{label}
                    </span>
                  ))}
                </div>
              </div>
              <div className="max-h-[560px] overflow-auto rounded-md border border-gray-200 p-2 dark:border-gray-800">
                {gridHeatmapItems.length ? (
                  <div className="grid grid-cols-[repeat(auto-fill,minmax(2rem,1fr))] gap-1">
                    {gridHeatmapItems.map((item) => {
                      const band = getGridHeatmapBand(item);
                      const coverage = item.safe > 0 ? `${Math.round((item.current / item.safe) * 100)}%` : '미설정';
                      return (
                        <div
                          key={item.id}
                          role="img"
                          tabIndex={0}
                          aria-label={`${item.name}, 현재 ${formatQty(item.current)} ${item.unit}, 안전재고 ${formatQty(item.safe)} ${item.unit}, ${band.label}`}
                          onMouseEnter={(event) => showGridHeatmapTooltip(item, event.currentTarget)}
                          onMouseLeave={() => setHeatmapTooltip(null)}
                          onFocus={(event) => showGridHeatmapTooltip(item, event.currentTarget)}
                          onBlur={() => setHeatmapTooltip(null)}
                          className={`aspect-square min-w-0 rounded-sm border border-white/60 transition-transform hover:z-10 hover:scale-110 hover:ring-2 hover:ring-primary dark:border-black/20 ${band.className}`}
                        >
                          <span className="sr-only">{coverage}</span>
                        </div>
                      );
                    })}
                  </div>
                ) : (
                  <p className="p-8 text-center text-xs text-textMuted">검색 결과가 없습니다.</p>
                )}
              </div>
              <p className="text-[11px] text-textMuted">타일 색상은 안전재고 대비 재고 비율을 나타내며, 상태 문구는 재고 목록 및 요약과 같은 판정 결과입니다.</p>
            </div>

            <aside className="min-w-0 overflow-hidden rounded-md border border-gray-200 dark:border-gray-800">
              <div className="border-b border-gray-200 px-4 py-3 dark:border-gray-800">
                <h3 className="text-sm font-bold text-textMain dark:text-white">보충 필요</h3>
                <p className="mt-1 text-[11px] text-textMuted">{replenishmentItems.length}개 품목 · 안전재고보다 적은 품목을 미달률 순으로 표시</p>
              </div>
              <div className="max-h-[560px] divide-y divide-gray-100 overflow-y-auto dark:divide-gray-800">
                {replenishmentItems.length ? replenishmentItems.map((item) => {
                  const shortfallPct = Math.round(((item.safe - item.current) / item.safe) * 100);
                  return (
                    <div key={item.id} className="flex items-start justify-between gap-3 px-4 py-3">
                      <div className="min-w-0">
                        <p className="truncate text-xs font-semibold" title={item.name}>{item.name}</p>
                        <p className="mt-1 text-[10px] text-textMuted">현재 {formatQty(item.current)} / 기준 {formatQty(item.safe)} {item.unit}</p>
                      </div>
                      <span className="shrink-0 rounded-sm bg-amber-100 px-1.5 py-1 text-[10px] font-bold text-amber-900 dark:bg-amber-950 dark:text-amber-200">-{shortfallPct}%</span>
                    </div>
                  );
                }) : (
                  <p className="p-6 text-center text-xs text-textMuted">보충이 필요한 품목이 없습니다.</p>
                )}
              </div>
            </aside>
            {heatmapTooltip && (
              <div
                role="tooltip"
                className="pointer-events-none fixed z-[80] w-[272px] rounded-md border border-gray-200 bg-white p-3 text-gray-900 shadow-xl dark:border-gray-700 dark:bg-gray-900 dark:text-gray-100"
                style={{ left: heatmapTooltip.left, top: heatmapTooltip.top }}
              >
                {(() => {
                  const item = heatmapTooltip.item;
                  const band = getGridHeatmapBand(item);
                  const coverage = item.safe > 0 ? Math.round((item.current / item.safe) * 100) : null;
                  return (
                    <>
                      <div className="flex items-start justify-between gap-2">
                        <p className="min-w-0 break-words text-sm font-bold">{item.name}</p>
                        <span className={`shrink-0 rounded-sm px-1.5 py-0.5 text-[10px] font-bold ${band.className}`}>{band.label}</span>
                      </div>
                      <div className="mt-3 grid grid-cols-2 gap-2">
                        <div className="rounded-sm bg-gray-50 p-2 dark:bg-gray-800">
                          <p className="text-[10px] text-textMuted">현재 보관량</p>
                          <p className="mt-0.5 font-mono text-sm font-bold">{formatQty(item.current)} <span className="text-[10px] font-medium">{item.unit}</span></p>
                        </div>
                        <div className="rounded-sm bg-gray-50 p-2 dark:bg-gray-800">
                          <p className="text-[10px] text-textMuted">안전재고</p>
                          <p className="mt-0.5 font-mono text-sm font-bold">{formatQty(item.safe)} <span className="text-[10px] font-medium">{item.unit}</span></p>
                        </div>
                      </div>
                      <p className="mt-2 text-[11px] text-textMuted">안전재고 대비 {coverage === null ? '기준 미설정' : `${coverage}%`}</p>
                    </>
                  );
                })()}
              </div>
            )}
          </div>
        ) : inventoryView === 'heatmap' ? (
          <div className="grid gap-3 md:grid-cols-2 xl:grid-cols-3">
            {visibleInventoryItems.length ? visibleInventoryItems.map((item) => {
              const ratio = item.safe > 0 ? Math.min(1, (item.current || 0) / item.safe) : 0;
              const heatClass = getHeatmapCardClasses(item);
              return (
                <div key={item.id} className={`rounded-2xl border p-4 shadow-sm transition-all ${heatClass}`}>
                  <div className="flex items-center justify-between gap-2">
                    <div className="flex items-center gap-2">
                      <span className="text-lg">📦</span>
                      <div>
                        <p className="text-xs font-bold uppercase tracking-wide opacity-80">{item.unit}</p>
                        <p className="text-base font-bold">{item.name}</p>
                      </div>
                    </div>
                    <span className={`rounded-full px-2 py-0.5 text-[10px] font-bold ${isUnsetSafe(item) ? 'bg-white/20 text-current' : 'bg-black/10 text-current'}`}>
                      {isUnsetSafe(item) ? '미설정' : item.statusLabel}
                    </span>
                  </div>

                  <div className="mt-4 grid grid-cols-2 gap-2 text-sm">
                    <div className="rounded-xl bg-black/5 dark:bg-white/5 p-2">
                      <p className="text-[11px] opacity-75">현재</p>
                      <p className="mt-1 font-bold font-mono">{formatQty(item.current)}</p>
                    </div>
                    <div className="rounded-xl bg-black/5 dark:bg-white/5 p-2">
                      <p className="text-[11px] opacity-75">안전</p>
                      <p className="mt-1 font-bold font-mono">{formatQty(item.safe)}</p>
                    </div>
                  </div>

                  <div className="mt-4">
                    <div className="mb-1 flex items-center justify-between text-[11px] font-bold opacity-80">
                      <span>재고 비율</span>
                      <span>{isUnsetSafe(item) ? 'N/A' : `${Math.min(100, Math.round(ratio * 100))}%`}</span>
                    </div>
                    <div className="h-2.5 overflow-hidden rounded-full bg-black/10 dark:bg-white/10">
                      <div
                        className={`h-full rounded-full ${
                          item.status === 'shortage'
                            ? 'bg-red-500'
                            : item.status === 'overstock'
                            ? 'bg-amber-500'
                            : item.status === 'safe'
                            ? 'bg-emerald-500'
                            : 'bg-slate-500'
                        }`}
                        style={{ width: `${isUnsetSafe(item) ? 0 : Math.max(8, Math.min(100, ratio * 100))}%` }}
                      />
                    </div>
                  </div>
                </div>
              );
            }) : <p className="col-span-full p-8 text-center text-xs text-textMuted">검색 결과가 없습니다.</p>}
          </div>
        ) : (
          <div className="overflow-x-auto">
            {visibleInventoryItems.length === 0 ? (
              <p className="p-8 text-center text-xs text-textMuted">검색 결과가 없습니다.</p>
            ) : <table className="w-full text-left text-xs">
              <thead>
                <tr className="border-b border-gray-100 dark:border-gray-800 text-textMuted uppercase font-bold">
                  <th className="py-2.5 px-3">품목명</th>
                  <th className="py-2.5 px-3">현재 보관량</th>
                  <th className="py-2.5 px-3">안전 재고량</th>
                  <th className="py-2.5 px-3">상태</th>
                  <th className="py-2.5 px-3">보관 주기</th>
                  {isWarehouseAdmin && <th className="py-2.5 px-3 text-right">작업</th>}
                </tr>
              </thead>
              <tbody className="divide-y divide-gray-100 dark:divide-gray-800 font-semibold">
                {visibleInventoryItems.map((item) => (
                  <tr key={item.id} className="hover:bg-gray-50/50 dark:hover:bg-gray-800/50">
                    <td className="py-3 px-3 font-bold text-gray-900 dark:text-white">
                      📦 {item.name}
                    </td>
                    <td className="py-3 px-3 font-mono text-primary font-bold">
                      {formatQty(item.current)} {item.unit}
                    </td>
                    <td className="py-3 px-3 font-mono text-gray-500">
                      {formatQty(item.safe)} {item.unit}
                    </td>
                    <td className="py-3 px-3">
                      <span className={`px-2.5 py-0.5 rounded-full text-[11px] font-bold ${
                        isUnsetSafe(item)
                          ? 'bg-gray-100 text-gray-700 dark:bg-gray-800 dark:text-gray-300'
                          : item.status === 'safe'
                          ? 'bg-emerald-100 text-emerald-800 dark:bg-emerald-950/50 dark:text-emerald-300'
                          : item.status === 'shortage'
                          ? 'bg-red-100 text-red-800 dark:bg-red-950/50 dark:text-red-300'
                          : 'bg-amber-100 text-amber-800 dark:bg-amber-950/50 dark:text-amber-300'
                      }`}>
                        {isUnsetSafe(item) ? '안전재고 미설정' : item.statusLabel}
                      </span>
                    </td>
                    <td className="py-3 px-3 text-textMuted">{item.cycle || '월간'}</td>
                    {isWarehouseAdmin && (
                      <td className="py-3 px-3 text-right">
                        <button
                          onClick={() => handleDeleteInventory(item.id, item.name)}
                          className="p-1.5 text-gray-400 hover:text-red-600 hover:bg-red-50 dark:hover:bg-red-950/30 rounded-lg transition-all"
                          title="품목 삭제"
                        >
                          <Trash2 size={14} />
                        </button>
                      </td>
                    )}
                  </tr>
                ))}
              </tbody>
            </table>}
          </div>
        )}
      </section>

      {/* 창고 보관 구역 모니터링 섹션 (DB 연동 + 구역/품목 배치 설정) */}
      <section className="space-y-4">
        <div className="flex justify-between items-center">
          <div>
            <h2 className="text-2xl font-bold text-textMain dark:text-white">
              창고 보관 구역 모니터링 및 품목 배치
            </h2>
            <p className="text-xs text-textMuted mt-0.5">각 창고 구역별 보관 품목 및 온도/공실률 실시간 상태</p>
          </div>

          {isWarehouseAdmin && (
            <button
              onClick={() => setShowAddZoneModal(true)}
              className="px-3.5 py-2 bg-purple-50 dark:bg-purple-950/40 text-purple-600 border border-purple-200 dark:border-purple-800 rounded-xl text-xs font-bold flex items-center gap-1.5 hover:bg-purple-100 transition-all shadow-sm"
            >
              <Plus size={14} />
              수기 구역 추가
            </button>
          )}
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-5">
          {zones.map((zone, idx) => {
            const isNormal = zone.state === 'normal';
            const isWarning = zone.state === 'warning';
            const isEmpty = zone.state === 'empty';
            const currentSum = zone.currentStockSum || 0;
            const capacity = zone.capacity || 100000;

            return (
              <motion.div 
                key={zone.id}
                initial={{ opacity: 0, y: 15 }}
                animate={{ opacity: 1, y: 0 }}
                transition={{ delay: idx * 0.05 }}
                className="bg-white dark:bg-gray-900 border border-gray-100 dark:border-gray-800 rounded-2xl p-5 shadow-sm hover:shadow-md transition-all flex flex-col justify-between gap-4 relative group"
              >
                <div>
                  <div className="flex justify-between items-start mb-2">
                    <span className="text-xs font-bold font-mono text-primary">{zone.id}</span>
                    <div className="flex items-center gap-1.5">
                      {isWarehouseAdmin && (
                        <>
                          <button
                            onClick={() => handleOpenZoneEdit(zone)}
                            className="p-1 text-gray-400 hover:text-primary hover:bg-gray-100 dark:hover:bg-gray-800 rounded-lg transition-all"
                            title="구역 및 품목 배치 설정"
                          >
                            <Edit2 size={13} />
                          </button>
                          <button
                            onClick={() => handleDeleteZone(zone.id, zone.name)}
                            className="p-1 text-gray-400 hover:text-red-500 hover:bg-red-50 dark:hover:bg-red-950/30 rounded-lg transition-all"
                            title="구역 삭제"
                          >
                            <Trash2 size={13} />
                          </button>
                        </>
                      )}
                      <span className={`flex items-center gap-1 text-[11px] font-bold px-2.5 py-0.5 rounded-full ${
                        isNormal 
                          ? 'bg-green-100 text-green-700 dark:bg-green-900/30 dark:text-green-400' 
                          : isWarning 
                          ? 'bg-yellow-100 text-yellow-700 dark:bg-yellow-900/30 dark:text-yellow-400' 
                          : isEmpty
                          ? 'bg-slate-100 text-slate-700 dark:bg-slate-800 dark:text-slate-300'
                          : 'bg-red-100 text-red-700 dark:bg-red-900/30 dark:text-red-400'
                      }`}>
                        {isNormal ? <CheckCircle size={12} /> : <AlertTriangle size={12} />}
                        {zone.stateLabel}
                      </span>
                    </div>
                  </div>

                  <h3 className="font-bold text-base text-textMain dark:text-white leading-snug">
                    {zone.name}
                  </h3>

                  {/* 보관 배치 품목 목록 */}
                  <div className="mt-2.5 flex flex-wrap gap-1">
                    {zone.items && zone.items.length > 0 ? (
                      zone.items.map(item => (
                        <span key={item} className="text-[11px] font-semibold bg-gray-100 dark:bg-gray-800 text-textMain dark:text-gray-200 px-2 py-0.5 rounded-md">
                          📦 {item}
                        </span>
                      ))
                    ) : (
                      <span className="text-[11px] text-textMuted italic">미배치 (빈 구역)</span>
                    )}
                  </div>
                </div>

                <div className="bg-gray-50 dark:bg-gray-800/60 rounded-xl p-3 space-y-2">
                  <div className="flex justify-between flex-wrap gap-x-2 text-xs">
                    <span className="text-textMuted">실보관 / 수용용량</span>
                    <strong className="text-textMain dark:text-white font-mono break-all text-right">
                      {formatQty(currentSum)} {zone.capacityUnit || '톤'} / {formatQty(capacity)} {zone.capacityUnit || '톤'}
                    </strong>
                  </div>
                  <div className="flex justify-between text-xs">
                    <span className="text-textMuted">공실률 (빈 공간)</span>
                    <strong className="text-textMain dark:text-white font-mono">{(zone.emptyRatio * 100).toFixed(0)}%</strong>
                  </div>
                  <div className="w-full bg-gray-200 dark:bg-gray-700 h-1.5 rounded-full overflow-hidden">
                    <div 
                      className={`h-full rounded-full ${
                        zone.emptyRatio > 0.8 ? 'bg-amber-500' : 'bg-primary'
                      }`} 
                      style={{ width: `${(1 - zone.emptyRatio) * 100}%` }} 
                    />
                  </div>
                  <div className="flex justify-between text-xs text-textMuted pt-1">
                    <span>구역 보관온도</span>
                    <strong className="text-primary font-mono">{zone.temp}</strong>
                  </div>
                </div>
              </motion.div>
            );
          })}
        </div>
      </section>

      <section className="bg-white dark:bg-gray-900 border border-gray-100 dark:border-gray-800 rounded-2xl p-6 md:p-8 shadow-sm">
        <div className="flex items-center gap-2 text-primary text-xs font-bold uppercase mb-2">
          <TrendingUp size={16} />
          실제 재고 입출고 기록
        </div>
        <h2 className="text-xl font-bold text-textMain dark:text-white">최근 30일 입고·출고 추이</h2>
        <p className="text-sm text-textMuted mt-2">{getOutboundTrend(movementDays)} 미래 수요나 권장 발주량은 표시하지 않습니다.</p>
        {movementDays.some((row) => row.movementCount > 0) ? (
          <div className="h-[280px] w-full mt-6">
            <ResponsiveContainer width="100%" height="100%">
              <BarChart data={movementDays.map((row) => ({ ...row, adjustments: Math.abs(row.adjustments) }))}>
                <CartesianGrid strokeDasharray="3 3" vertical={false} />
                <XAxis dataKey="day" tick={{ fontSize: 10 }} minTickGap={24} />
                <YAxis tick={{ fontSize: 10 }} tickFormatter={(value) => formatQty(value)} width={56} />
                <Tooltip formatter={(value) => formatQty(value as number)} />
                <Legend wrapperStyle={{ fontSize: 11 }} />
                <Bar dataKey="inbound" name="입고량" fill="#059669" maxBarSize={14} />
                <Bar dataKey="outbound" name="출고량" fill="#dc2626" maxBarSize={14} />
                <Bar dataKey="adjustments" name="기타 조정 변동폭(삭제·실사·비전)" fill="#64748b" maxBarSize={14} />
              </BarChart>
            </ResponsiveContainer>
          </div>
        ) : (
          <div className="mt-5 border-t border-gray-100 dark:border-gray-800 pt-5 text-sm text-textMuted">
            아직 입출고 변동 기록이 없습니다. 바코드 화면에서 첫 입고 또는 출고를 기록하면 실제 이력이 여기에 표시됩니다.
          </div>
        )}
      </section>

      <section className="border-y border-gray-200 dark:border-gray-800 py-6 space-y-4">
        <div className="flex flex-wrap items-end justify-between gap-3">
          <div>
            <p className="text-xs font-bold uppercase text-primary">Demand forecast</p>
            <h2 className="text-xl font-bold text-textMain dark:text-white">
              {forecastData?.modelType === 'random_forest' ? '출고 수요예측 · Random Forest 학습모델' : '출고 수요예측 · 28일 기준선 모델'}
            </h2>
            <p className="mt-1 text-xs text-textMuted">
              {forecastData?.modelType === 'random_forest'
                ? '최근 90일 시차·계절성·요일 패턴을 학습한 Random Forest 모델로 향후 1·7·30일 수요를 예측합니다.'
                : '최근 28일 평균 출고량을 기준으로 향후 1·7·30일 수요를 추정합니다. 실제 장부 기반의 단순하고 안정적인 기준 예측입니다.'}
            </p>
          </div>
          <span className={`rounded-lg px-3 py-2 text-xs font-bold ${forecastData?.status === 'measured' ? 'bg-emerald-50 text-emerald-800' : 'bg-amber-50 text-amber-800'}`}>
            {forecastData?.status === 'measured' ? '백테스트 가능' : '실측 데이터 부족'}
          </span>
        </div>
        <div className="grid gap-4 md:grid-cols-3">
          <div className="border border-gray-200 dark:border-gray-800 rounded-xl p-4">
            <p className="text-xs text-textMuted">7일 AI 예측 오차 (WAPE)</p>
            <p className="mt-2 text-lg font-bold">{forecastData?.wapePct == null ? '측정 불가' : `${forecastData.wapePct.toFixed(1)}%`}</p>
            <p className="text-xs text-textMuted">AI 학습모델 대비 28일 평균 기준선 · 검증 {forecastData?.validationSamples ?? 0}개 · 개선 {forecastData?.relativeImprovementPct == null ? '측정 불가' : `${forecastData.relativeImprovementPct.toFixed(1)}%`}</p>
          </div>
          <div className="border border-gray-200 dark:border-gray-800 rounded-xl p-4">
            <p className="text-xs text-textMuted">품절률 KPI</p>
            <p className="mt-2 text-lg font-bold">{forecastData?.stockoutRatePct == null ? '산출 불가' : `${forecastData.stockoutRatePct.toFixed(1)}%`}</p>
            <p className="text-xs text-textMuted">{forecastData?.stockoutMetricReason || '품절로 처리하지 못한 주문이나 출고 요청 기록이 없습니다.'}</p>
            <p className="mt-2 text-xs font-semibold">현재 재고 0 품목 비율: {!inventoryMetricsAvailable || items.length === 0 ? '측정 불가' : `${(items.filter((item) => item.current === 0).length / items.length * 100).toFixed(1)}% (${items.filter((item) => item.current === 0).length}/${items.length})`}</p>
            <p className="text-[11px] text-textMuted">현재 시점의 품목 비율이며, 주문 미충족 기준 품절률과 구분해 표시합니다.</p>
          </div>
          <div className="border border-gray-200 dark:border-gray-800 rounded-xl p-4">
            <p className="text-xs text-textMuted">품목별 AI 출고 예측</p>
            {forecastData?.items.length ? (
              <div className="mt-2 max-h-36 overflow-auto"><table className="w-full text-xs"><thead className="text-textMuted"><tr><th className="py-1 text-left">품목</th><th className="text-right">1일</th><th className="text-right">7일</th><th className="text-right">30일</th></tr></thead><tbody>
                {forecastData.items.map((forecast) => <tr key={forecast.itemId} className="border-t border-gray-100 dark:border-gray-800"><td className="max-w-[100px] truncate py-1">{forecast.itemName}</td><td className="text-right font-mono">{forecast.forecastOutflow1d == null ? '—' : formatQty(forecast.forecastOutflow1d)}</td><td className="text-right font-mono">{forecast.forecastOutflow7d == null ? '—' : formatQty(forecast.forecastOutflow7d)}</td><td className="text-right font-mono">{forecast.forecastOutflow30d == null ? '—' : formatQty(forecast.forecastOutflow30d)}</td></tr>)}
              </tbody></table></div>
            ) : <p className="mt-2 text-xs text-textMuted">활성 품목 또는 장부가 없습니다.</p>}
          </div>
        </div>
        <div className="overflow-x-auto border-y border-gray-200 dark:border-gray-800 py-3">
          <h3 className="text-sm font-bold">Random Forest 시간순 홀드아웃 검증</h3>
          <table className="mt-2 w-full min-w-[380px] text-left text-xs">
            <thead className="text-textMuted"><tr><th className="py-2">예측 기간</th><th>AI WAPE</th><th>28일 평균 WAPE</th><th>AI 개선</th><th>표본</th></tr></thead>
            <tbody>{[1, 7, 30].map((days) => {
              const result = forecastData?.horizonBacktests?.find((entry) => entry.horizonDays === days);
              return <tr key={days} className="border-t border-gray-100 dark:border-gray-800"><td className="py-2">{days}일</td><td>{result?.wapePct == null ? '측정 불가' : `${result.wapePct.toFixed(1)}%`}</td><td>{result?.baselineWapePct == null ? '측정 불가' : `${result.baselineWapePct.toFixed(1)}%`}</td><td>{result?.relativeImprovementPct == null ? '측정 불가' : `${result.relativeImprovementPct.toFixed(1)}%`}</td><td>{result?.sampleCount ?? 0}건</td></tr>;
            })}</tbody>
          </table>
          <p className="text-[11px] text-textMuted">최근 3년 출고 이력으로 학습하고 마지막 180일을 학습에서 제외해 검증합니다. WAPE는 전체 출고량 대비 절대 오차이며, 개선율은 28일 평균 기준선 대비 오차 감소 비율입니다. 0 출고일도 오차에 포함합니다.</p>
          <p className="mt-1 text-[11px] text-textMuted">모델 학습 표본 {forecastData?.itemsWithEvaluableWape ?? 0}개 품목 · 최소 학습 창 {forecastData?.minimumTrainingSamples ?? 60}개. 과거 백테스트는 미래 성능을 보장하지 않습니다.</p>
        </div>
        <div className="border-b border-gray-200 dark:border-gray-800 pb-3 text-xs">
          <strong>
            적시 출고율: {forecastData?.onTimeDispatchRatePct == null ? '산출 불가' : `${forecastData.onTimeDispatchRatePct.toFixed(1)}% (${forecastData.onTimeDispatchCount ?? 0}/${forecastData.totalSlaDispatchCount ?? 0}건)`}
          </strong>
          <p className="mt-1 text-textMuted">
            {forecastData?.onTimeDispatchReason || '평일 14:00 이전 주문은 당일 18:00, 이후·주말 주문은 다음 영업일 18:00 기준입니다. 배송 관리에서 운송장을 등록하면 자동 계산됩니다.'}
          </p>
        </div>
      </section>

      {/* 1. 수기 재고 품목 추가 모달 (창고 관리자 전용) */}
      <AnimatePresence>
        {showAddInvModal && (
          <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 backdrop-blur-sm p-4">
            <motion.div
              initial={{ opacity: 0, scale: 0.95 }}
              animate={{ opacity: 1, scale: 1 }}
              exit={{ opacity: 0, scale: 0.95 }}
              className="bg-white dark:bg-gray-900 rounded-3xl max-w-md w-full max-h-[90vh] overflow-y-auto p-5 sm:p-6 shadow-2xl border border-gray-100 dark:border-gray-800 space-y-4"
            >
              <div className="flex justify-between items-center border-b border-gray-100 dark:border-gray-800 pb-3">
                <h3 className="font-bold text-lg text-textMain dark:text-white flex items-center gap-2">
                  <Box className="w-5 h-5 text-emerald-600" />
                  재고 품목 수기 신규 등록
                </h3>
                <button onClick={() => setShowAddInvModal(false)} className="p-1 text-gray-400 hover:text-gray-600">
                  <X size={20} />
                </button>
              </div>

              <form onSubmit={handleAddInventory} className="space-y-3 text-xs">
                <div>
                  <label className="font-bold text-textMuted uppercase block mb-1">품목명 (예: 고등어, 삼치)</label>
                  <input
                    type="text"
                    required
                    placeholder="예: 갈치(국내산)"
                    value={newInvName}
                    onChange={e => setNewInvName(e.target.value)}
                    className="w-full px-3.5 py-2.5 rounded-xl bg-gray-50 dark:bg-gray-800 border border-gray-200 dark:border-gray-700 text-xs font-semibold focus:outline-none focus:ring-2 focus:ring-emerald-500"
                  />
                </div>

                <div>
                  <label className="font-bold text-textMuted uppercase block mb-1">바코드 / SKU</label>
                  {barcodeMode === 'generated' ? (
                    <p className="px-3.5 py-2.5 rounded-xl bg-gray-50 dark:bg-gray-800 text-xs text-textMuted">저장하면 시스템이 바코드를 자동 생성합니다. 기존 바코드를 쓰려면 바코드 스캔 화면의 바코드 방식에서 &quot;내 바코드 사용&quot;을 선택하세요.</p>
                  ) : (
                    <input
                      type="text"
                      value={newInvBarcode}
                      onChange={e => setNewInvBarcode(e.target.value)}
                      placeholder="기존 제품에 붙어 있는 바코드 번호 (선택)"
                      className="w-full px-3.5 py-2.5 rounded-xl bg-gray-50 dark:bg-gray-800 border border-gray-200 dark:border-gray-700 text-xs font-mono focus:outline-none focus:ring-2 focus:ring-emerald-500"
                    />
                  )}
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                  <div>
                    <label className="font-bold text-textMuted uppercase block mb-1">현재 수량 ({newInvUnit})</label>
                    <input
                      type="number"
                      required
                      min="0"
                      step="any"
                      value={newInvCurrent}
                      onChange={e => setNewInvCurrent(e.target.value)}
                      className="w-full px-3.5 py-2.5 rounded-xl bg-gray-50 dark:bg-gray-800 border border-gray-200 dark:border-gray-700 text-xs font-semibold focus:outline-none focus:ring-2 focus:ring-emerald-500 font-mono"
                    />
                  </div>
                  <div>
                    <label className="font-bold text-textMuted uppercase block mb-1">안전 재고 수량 ({newInvUnit})</label>
                    <input
                      type="number"
                      required
                      min="0"
                      step="any"
                      value={newInvSafe}
                      onChange={e => setNewInvSafe(e.target.value)}
                      className="w-full px-3.5 py-2.5 rounded-xl bg-gray-50 dark:bg-gray-800 border border-gray-200 dark:border-gray-700 text-xs font-semibold focus:outline-none focus:ring-2 focus:ring-emerald-500 font-mono"
                    />
                  </div>
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                  <label className="text-xs font-bold text-textMuted">기본 단위 (ea)
                    <input required maxLength={16} value={newInvUnit} onChange={(event) => setNewInvUnit(event.target.value)} className="mt-1 w-full rounded-xl border border-gray-200 bg-gray-50 px-3 py-2.5 text-xs text-textMain" />
                  </label>
                  <label className="text-xs font-bold text-textMuted">박스 단위
                    <input maxLength={16} placeholder="박스" value={newInvPackageUnit} onChange={(event) => setNewInvPackageUnit(event.target.value)} className="mt-1 w-full rounded-xl border border-gray-200 bg-gray-50 px-3 py-2.5 text-xs text-textMain" />
                  </label>
                  <label className="text-xs font-bold text-textMuted">박스당 {newInvUnit} 수
                    <input type="number" min="0" step="any" value={newInvPackageSize} onChange={(event) => setNewInvPackageSize(event.target.value)} className="mt-1 w-full rounded-xl border border-gray-200 bg-gray-50 px-3 py-2.5 text-xs text-textMain" />
                  </label>
                  <label className="text-xs font-bold text-textMuted">파렛 단위
                    <input maxLength={16} placeholder="파렛트" value={newInvPalletUnit} onChange={(event) => setNewInvPalletUnit(event.target.value)} className="mt-1 w-full rounded-xl border border-gray-200 bg-gray-50 px-3 py-2.5 text-xs text-textMain" />
                  </label>
                  <label className="text-xs font-bold text-textMuted">파렛당 {newInvUnit} 수
                    <input type="number" min="0" step="any" value={newInvPalletSize} onChange={(event) => setNewInvPalletSize(event.target.value)} className="mt-1 w-full rounded-xl border border-gray-200 bg-gray-50 px-3 py-2.5 text-xs text-textMain" />
                  </label>
                </div>

                <div>
                  <label className="font-bold text-textMuted uppercase block mb-1">보관/출하 주기</label>
                  <select
                    value={newInvCycle}
                    onChange={e => setNewInvCycle(e.target.value)}
                    className="w-full px-3.5 py-2.5 rounded-xl bg-gray-50 dark:bg-gray-800 border border-gray-200 dark:border-gray-700 text-xs font-semibold focus:outline-none focus:ring-2 focus:ring-emerald-500"
                  >
                    <option value="월간">월간 보관</option>
                    <option value="주간">주간 보관</option>
                    <option value="일간">일간 보관</option>
                  </select>
                </div>

                <div className="flex justify-end gap-2 pt-3 border-t border-gray-100 dark:border-gray-800">
                  <button
                    type="button"
                    onClick={() => setShowAddInvModal(false)}
                    className="px-4 py-2.5 rounded-xl border border-gray-200 text-xs font-semibold hover:bg-gray-50"
                  >
                    취소
                  </button>
                  <button
                    type="submit"
                    disabled={savingInv}
                    className="px-6 py-2.5 bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-bold rounded-xl disabled:opacity-50 transition-all"
                  >
                    {savingInv ? '저장 중...' : '품목 등록'}
                  </button>
                </div>
              </form>
            </motion.div>
          </div>
        )}
      </AnimatePresence>

      {/* 2. 수기 창고 구역 추가 모달 (창고 관리자 전용) */}
      <AnimatePresence>
        {showAddZoneModal && (
          <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 backdrop-blur-sm p-4">
            <motion.div
              initial={{ opacity: 0, scale: 0.95 }}
              animate={{ opacity: 1, scale: 1 }}
              exit={{ opacity: 0, scale: 0.95 }}
              className="bg-white dark:bg-gray-900 rounded-3xl max-w-lg w-full max-h-[90vh] overflow-y-auto p-5 sm:p-6 shadow-2xl border border-gray-100 dark:border-gray-800 space-y-4"
            >
              <div className="flex justify-between items-center border-b border-gray-100 dark:border-gray-800 pb-3">
                <h3 className="font-bold text-lg text-textMain dark:text-white flex items-center gap-2">
                  <Warehouse className="w-5 h-5 text-purple-600" />
                  창고 보관 구역 수기 신규 추가
                </h3>
                <button onClick={() => setShowAddZoneModal(false)} className="p-1 text-gray-400 hover:text-gray-600">
                  <X size={20} />
                </button>
              </div>

              <form onSubmit={handleAddZone} className="space-y-4 text-xs">
                <div className="grid grid-cols-2 gap-3">
                  <div>
                    <label className="font-bold text-textMuted uppercase block mb-1">구역 ID (예: zone_C1)</label>
                    <input
                      type="text"
                      required
                      placeholder="zone_C1"
                      value={newZoneId}
                      onChange={e => setNewZoneId(e.target.value)}
                      className="w-full px-3.5 py-2.5 rounded-xl bg-gray-50 dark:bg-gray-800 border border-gray-200 dark:border-gray-700 text-xs font-semibold focus:outline-none focus:ring-2 focus:ring-purple-500 font-mono"
                    />
                  </div>
                  <div>
                    <label className="font-bold text-textMuted uppercase block mb-1">구역 명칭</label>
                    <input
                      type="text"
                      required
                      placeholder="C-1 구역 (저온 보관실)"
                      value={newZoneName}
                      onChange={e => setNewZoneName(e.target.value)}
                      className="w-full px-3.5 py-2.5 rounded-xl bg-gray-50 dark:bg-gray-800 border border-gray-200 dark:border-gray-700 text-xs font-semibold focus:outline-none focus:ring-2 focus:ring-purple-500"
                    />
                  </div>
                </div>

                <div className="grid grid-cols-2 gap-3">
                  <div>
                    <label className="font-bold text-textMuted uppercase block mb-1">보관 온도</label>
                    <input
                      type="text"
                      required
                      placeholder="-20°C"
                      value={newZoneTemp}
                      onChange={e => setNewZoneTemp(e.target.value)}
                      className="w-full px-3.5 py-2.5 rounded-xl bg-gray-50 dark:bg-gray-800 border border-gray-200 dark:border-gray-700 text-xs font-semibold focus:outline-none focus:ring-2 focus:ring-purple-500 font-mono"
                    />
                  </div>
                  <div>
                    <label className="font-bold text-textMuted uppercase block mb-1">최대 수용 용량 ({newZoneCapacityUnit})</label>
                    <input
                      type="number"
                      required
                      min="1000"
                      step="any"
                      value={newZoneCapacity}
                      onChange={e => setNewZoneCapacity(Number(e.target.value))}
                      className="w-full px-3.5 py-2.5 rounded-xl bg-gray-50 dark:bg-gray-800 border border-gray-200 dark:border-gray-700 text-xs font-semibold focus:outline-none focus:ring-2 focus:ring-purple-500 font-mono"
                    />
                  </div>
                  <div>
                    <label className="font-bold text-textMuted uppercase block mb-1">용량 단위</label>
                    <input required maxLength={16} value={newZoneCapacityUnit} onChange={(event) => setNewZoneCapacityUnit(event.target.value)} className="w-full px-3.5 py-2.5 rounded-xl bg-gray-50 dark:bg-gray-800 border border-gray-200 dark:border-gray-700 text-xs font-semibold" />
                  </div>
                </div>

                <div>
                  <label className="font-bold text-textMuted uppercase block mb-1">
                    이 구역에 배치할 품목 선택
                  </label>
                  <div className="grid grid-cols-2 gap-2 max-h-40 overflow-y-auto p-2 bg-gray-50 dark:bg-gray-800 rounded-xl border border-gray-200 dark:border-gray-700">
                    {items.length === 0 ? (
                      <p className="col-span-2 text-[11px] text-textMuted px-2 py-2">
                        등록된 재고 품목이 없습니다. 먼저 재고를 등록(또는 리포트 화면에서 엑셀 &quot;✓ 승인 → 승인 확정&quot;)한 뒤 구역 편집에서 품목을 배치할 수 있습니다.
                      </p>
                    ) : availableNewZoneItems.length === 0 ? (
                      <p className="col-span-2 text-[11px] text-textMuted px-2 py-2">
                        모든 품목이 이미 다른 구역에 할당되어 있습니다.
                      </p>
                    ) : (
                      availableNewZoneItems.map(item => {
                        const isChecked = newZoneSelectedItems.includes(item.name);
                        return (
                          <button
                            key={item.id}
                            type="button"
                            onClick={() => toggleNewZoneItemSelection(item.name)}
                            className={`flex items-center gap-2 p-2 rounded-lg text-left text-xs font-semibold transition-all ${
                              isChecked
                                ? 'bg-purple-600 text-white shadow-sm'
                                : 'bg-white dark:bg-gray-700 text-textMain dark:text-gray-200 border border-gray-200 dark:border-gray-600 hover:bg-gray-100'
                            }`}
                          >
                            <span>{isChecked ? '☑' : '☐'}</span>
                            <span className="truncate">{item.name}</span>
                          </button>
                        );
                      })
                    )}
                  </div>
                </div>

                <div className="flex justify-end gap-2 pt-3 border-t border-gray-100 dark:border-gray-800">
                  <button
                    type="button"
                    onClick={() => setShowAddZoneModal(false)}
                    className="px-4 py-2.5 rounded-xl border border-gray-200 text-xs font-semibold hover:bg-gray-50"
                  >
                    취소
                  </button>
                  <button
                    type="submit"
                    disabled={creatingZone}
                    className="px-6 py-2.5 bg-purple-600 hover:bg-purple-700 text-white text-xs font-bold rounded-xl disabled:opacity-50 transition-all"
                  >
                    {creatingZone ? '생성 중...' : '구역 등록'}
                  </button>
                </div>
              </form>
            </motion.div>
          </div>
        )}
      </AnimatePresence>

      {/* 3. 창고 구역 편집 모달 */}
      <AnimatePresence>
        {showZoneModal && editingZone && (
          <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 backdrop-blur-sm p-4">
            <motion.div
              initial={{ opacity: 0, scale: 0.95 }}
              animate={{ opacity: 1, scale: 1 }}
              exit={{ opacity: 0, scale: 0.95 }}
              className="bg-white dark:bg-gray-900 rounded-3xl max-w-lg w-full max-h-[90vh] overflow-y-auto p-5 sm:p-6 shadow-2xl border border-gray-100 dark:border-gray-800 space-y-5"
            >
              <div className="flex justify-between items-center border-b border-gray-100 dark:border-gray-800 pb-3">
                <div className="flex items-center gap-2">
                  <div className="w-8 h-8 rounded-xl bg-blue-100 text-primary flex items-center justify-center font-bold">
                    <Settings size={18} />
                  </div>
                  <h3 className="font-bold text-lg text-textMain dark:text-white">
                    창고 구역 및 품목 배치 설정
                  </h3>
                </div>
                <button
                  onClick={() => setShowZoneModal(false)}
                  className="p-1.5 text-gray-400 hover:text-gray-600 rounded-xl"
                >
                  <X size={20} />
                </button>
              </div>

              <div className="space-y-4 text-xs">
                <div>
                  <label className="font-bold text-textMuted uppercase block mb-1">구역 명칭</label>
                  <input
                    type="text"
                    value={editingZone.name}
                    onChange={e => setEditingZone({ ...editingZone, name: e.target.value })}
                    className="w-full px-3.5 py-2.5 rounded-xl bg-gray-50 dark:bg-gray-800 border border-gray-200 dark:border-gray-700 text-sm font-semibold focus:outline-none focus:ring-2 focus:ring-primary/20"
                  />
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                  <div>
                    <label className="font-bold text-textMuted uppercase block mb-1">보관 온도</label>
                    <input
                      type="text"
                      value={editingZone.temp}
                      onChange={e => setEditingZone({ ...editingZone, temp: e.target.value })}
                      className="w-full px-3.5 py-2.5 rounded-xl bg-gray-50 dark:bg-gray-800 border border-gray-200 dark:border-gray-700 text-xs font-semibold focus:outline-none focus:ring-2 focus:ring-primary/20 font-mono"
                    />
                  </div>
                  <div>
                    <label className="font-bold text-textMuted uppercase block mb-1">최대 수용 용량 ({editingZone.capacityUnit || '톤'})</label>
                    <input
                      type="number"
                      min="1000"
                      step="any"
                      value={editingZone.capacity || 100000}
                      onChange={e => setEditingZone({ ...editingZone, capacity: Number(e.target.value) })}
                      className="w-full px-3.5 py-2.5 rounded-xl bg-gray-50 dark:bg-gray-800 border border-gray-200 dark:border-gray-700 text-xs font-semibold focus:outline-none focus:ring-2 focus:ring-primary/20 font-mono"
                    />
                  </div>
                  <div>
                    <label className="font-bold text-textMuted uppercase block mb-1">용량 단위</label>
                    <input required maxLength={16} value={editingZone.capacityUnit || '톤'} onChange={(event) => setEditingZone({ ...editingZone, capacityUnit: event.target.value })} className="w-full px-3.5 py-2.5 rounded-xl bg-gray-50 dark:bg-gray-800 border border-gray-200 dark:border-gray-700 text-xs font-semibold" />
                  </div>
                </div>

                <div>
                  <label className="font-bold text-textMuted uppercase block mb-1">
                    이 구역에 보관 배치할 품목 선택 (멀티 선택 가능)
                  </label>
                  <div className="grid grid-cols-2 gap-2 max-h-48 overflow-y-auto p-2 bg-gray-50 dark:bg-gray-800 rounded-xl border border-gray-200 dark:border-gray-700">
                    {items.length === 0 ? (
                      <p className="col-span-2 text-[11px] text-textMuted px-2 py-2">
                        등록된 재고 품목이 없습니다.
                      </p>
                    ) : availableEditZoneItems.length === 0 ? (
                      <p className="col-span-2 text-[11px] text-textMuted px-2 py-2">
                        다른 구역에 이미 모든 품목이 할당되어 있습니다.
                      </p>
                    ) : (
                      availableEditZoneItems.map(item => {
                        const isChecked = selectedItems.includes(item.name);
                        return (
                          <button
                            key={item.id}
                            type="button"
                            onClick={() => toggleItemSelection(item.name)}
                            className={`flex items-center gap-2 p-2 rounded-lg text-left text-xs font-semibold transition-all ${
                              isChecked
                                ? 'bg-primary text-white shadow-sm'
                                : 'bg-white dark:bg-gray-700 text-textMain dark:text-gray-200 border border-gray-200 dark:border-gray-600 hover:bg-gray-100'
                            }`}
                          >
                            <span>{isChecked ? '☑' : '☐'}</span>
                            <span className="truncate">{item.name}</span>
                          </button>
                        );
                      })
                    )}
                  </div>
                </div>
              </div>

              <div className="flex justify-end gap-2 pt-3 border-t border-gray-100 dark:border-gray-800">
                <button
                  onClick={() => setShowZoneModal(false)}
                  className="px-4 py-2.5 rounded-xl border border-gray-200 text-xs font-semibold hover:bg-gray-50"
                >
                  취소
                </button>
                <button
                  onClick={handleSaveZone}
                  disabled={savingZone}
                  className="px-6 py-2.5 bg-primary hover:bg-blue-600 text-white text-xs font-bold rounded-xl disabled:opacity-50 transition-all"
                >
                  {savingZone ? '저장 중...' : '설정 저장'}
                </button>
              </div>
            </motion.div>
          </div>
        )}
      </AnimatePresence>

    </div>
  );
}
