'use client';

import React, { useState, useEffect, useRef } from 'react';
import { BrowserMultiFormatReader, BrowserQRCodeSvgWriter } from '@zxing/browser';
import JsBarcode from 'jsbarcode';
import {
  Camera,
  QrCode,
  Search,
  CheckCircle2,
  AlertTriangle,
  PackageCheck,
  RefreshCw,
  Warehouse,
  ArrowUpRight,
  ArrowDownLeft,
  Barcode as BarcodeIcon,
  Zap
} from 'lucide-react';
import { useAuth } from '../../context/AuthContext';
import { normalizeApiNumbers } from '../../lib/normalizeApiNumbers';
import { formatQty, formatDiffText } from '../../lib/formatQuantity';
import { useBarcodeMode } from '../../lib/barcodeMode';

interface InventoryItem {
  id: string;
  name: string;
  barcode?: string | null;
  current: number;
  safe: number;
  unit: string;
  packageUnit?: string | null;
  packageSize?: number;
  palletUnit?: string | null;
  palletSize?: number;
  status: string;
  statusLabel: string;
  diffText: string;
  recommendation: string;
  cycle: string;
  date: string;
}

type UnitKey = 'base' | 'package' | 'pallet';
type ScanMode = 'select' | 'inbound' | 'outbound';
type LabelFormat = '1d' | '2d';

function renderLabelBarcodeSvg(barcodeText: string, format: LabelFormat): { svg: string | null; error: string } {
  if (!barcodeText) return { svg: null, error: '라벨에 사용할 바코드 값이 없습니다.' };
  try {
    if (format === '2d') {
      const writer = new BrowserQRCodeSvgWriter();
      const svgEl = writer.write(barcodeText, 160, 160);
      const bg = document.createElementNS('http://www.w3.org/2000/svg', 'rect');
      bg.setAttribute('width', '100%');
      bg.setAttribute('height', '100%');
      bg.setAttribute('fill', '#ffffff');
      svgEl.insertBefore(bg, svgEl.firstChild);
      svgEl.setAttribute('width', '100%');
      svgEl.setAttribute('height', '100%');
      return { svg: svgEl.outerHTML, error: '' };
    }
    const barcodeSvg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
    JsBarcode(barcodeSvg, barcodeText, {
      format: 'CODE128',
      displayValue: false,
      margin: 6,
      background: '#ffffff',
      lineColor: '#111111',
    });
    return { svg: barcodeSvg.outerHTML, error: '' };
  } catch {
    return {
      svg: null,
      error: format === '1d'
        ? '1D(CODE128) 바코드는 영문·숫자·기본 기호만 지원합니다. 한글·특수문자는 2D QR 바코드를 선택하세요.'
        : '2D QR 바코드 라벨을 생성하지 못했습니다.',
    };
  }
}

function escapeHtml(value: string) {
  return value.replace(/[&<>"']/g, (character) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[character] || character);
}

function normalizeCode(value: string) {
  return value.replace(/[\u0000-\u001f\u007f]/g, '').replace(/[\s-]+/g, '').toLowerCase();
}

function getUnitOptions(item: InventoryItem) {
  const options: Array<{ key: UnitKey; name: string; multiplier: number }> = [{ key: 'base', name: item.unit, multiplier: 1 }];
  if (item.packageUnit) options.push({ key: 'package', name: item.packageUnit, multiplier: item.packageSize || 1 });
  if (item.palletUnit) options.push({ key: 'pallet', name: item.palletUnit, multiplier: item.palletSize || 1 });
  return options;
}

export default function BarcodeScannerPage() {
  const { user } = useAuth();
  const [items, setItems] = useState<InventoryItem[]>([]);
  const [selectedItem, setSelectedItem] = useState<InventoryItem | null>(null);
  const [barcodeInput, setBarcodeInput] = useState('');
  const [isCameraActive, setIsCameraActive] = useState(false);
  const [adjustAmount, setAdjustAmount] = useState<string>('1');
  const [adjustUnit, setAdjustUnit] = useState<UnitKey>('base');
  const [scanMode, setScanMode] = useState<ScanMode>('select');
  const [lastScan, setLastScan] = useState<{ type: 'success' | 'error'; text: string } | null>(null);
  const [updateMsg, setUpdateMsg] = useState<{ type: 'success' | 'error'; text: string } | null>(null);
  const [loading, setLoading] = useState(true);
  const [barcodeMode, setBarcodeMode] = useBarcodeMode();
  const [barcodeDraft, setBarcodeDraft] = useState('');
  const [manualCaptureBusy, setManualCaptureBusy] = useState(false);
  const [labelFormat, setLabelFormat] = useState<LabelFormat>('1d');
  const [labelPreview, setLabelPreview] = useState<{ svg: string | null; error: string }>({ svg: null, error: '' });
  const [pendingCameraScan, setPendingCameraScan] = useState<{
    item: InventoryItem;
    direction: 'inbound' | 'outbound';
    scannedCode: string;
    amount: string;
    unitKey: UnitKey;
  } | null>(null);
  const [confirmingCameraScan, setConfirmingCameraScan] = useState(false);

  const videoRef = useRef<HTMLVideoElement | null>(null);
  const cameraStreamRef = useRef<MediaStream | null>(null);
  const scanTimerRef = useRef<number | null>(null);
  const lastScanRef = useRef<{ value: string; at: number }>({ value: '', at: 0 });
  const pendingCameraScanRef = useRef(false);
  const busyRef = useRef(false);
  const scanHandlerRef = useRef<(raw: string, fromCamera: boolean) => void>(() => {});
  const manualScanRef = useRef<(() => Promise<boolean>) | null>(null);
  const scanAdjustmentQueueRef = useRef<Array<{ direction: 'inbound' | 'outbound'; target: InventoryItem }>>([]);
  const scanAdjustmentRunningRef = useRef(false);

  const unitOptions = selectedItem ? getUnitOptions(selectedItem) : [];
  const activeUnit = unitOptions.find((option) => option.key === adjustUnit) || unitOptions[0];
  const amountNumber = adjustAmount.trim() === '' ? NaN : Number(adjustAmount);

  const fetchItems = async () => {
    try {
      setLoading(true);
      const res = await fetch(`/api/inventory?warehouseId=${encodeURIComponent(user?.warehouseId || 'wh_wjmals')}`);
      if (res.ok) {
        const data = await res.json();
        const normalizedItems: InventoryItem[] = normalizeApiNumbers(data);
        setItems(normalizedItems);
        setSelectedItem((previous) => {
          if (previous) return normalizedItems.find((item) => item.id === previous.id) || normalizedItems[0] || null;
          return normalizedItems[0] || null;
        });
      }
    } catch (err) {
      console.error('Failed to load inventory items', err);
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    fetchItems();
  }, [user]);

  const stopStream = () => {
    if (scanTimerRef.current !== null) window.clearInterval(scanTimerRef.current);
    scanTimerRef.current = null;
    cameraStreamRef.current?.getTracks().forEach((track) => track.stop());
    cameraStreamRef.current = null;
    if (videoRef.current) videoRef.current.srcObject = null;
  };

  const startCamera = () => {
    setUpdateMsg(null);
    setIsCameraActive(true);
  };

  const stopCamera = () => {
    stopStream();
    setIsCameraActive(false);
  };

  useEffect(() => {
    if (!isCameraActive || !videoRef.current) return;
    let cancelled = false;
    const start = async () => {
      try {
        if (!navigator.mediaDevices?.getUserMedia) {
          throw Object.assign(new Error('insecure-context'), { name: 'InsecureContext' });
        }
        const stream = await navigator.mediaDevices.getUserMedia({
          audio: false,
          video: {
            facingMode: { ideal: 'environment' },
            width: { ideal: 1280 },
            height: { ideal: 720 },
          },
        });
        if (cancelled) {
          stream.getTracks().forEach((track) => track.stop());
          return;
        }
        cameraStreamRef.current = stream;
        const video = videoRef.current;
        if (!video) return;
        video.srcObject = stream;
        await video.play();

        const NativeDetector = (window as unknown as { BarcodeDetector?: new (options?: { formats?: string[] }) => { detect: (source: CanvasImageSource) => Promise<Array<{ rawValue: string }>> } }).BarcodeDetector;
        const nativeDetector = NativeDetector ? new NativeDetector() : null;
        const reader = new BrowserMultiFormatReader();
        const canvases = [document.createElement('canvas'), document.createElement('canvas'), document.createElement('canvas')];
        let scanning = false;
        let lastEnhancedScanAt = 0;
        const captureCanvas = (canvas: HTMLCanvasElement, cropIndex: number) => {
          const width = video.videoWidth;
          const height = video.videoHeight;
          const crops = [
            { x: 0, y: 0, width, height, scale: 1 },
            { x: width * 0.1, y: height * 0.25, width: width * 0.8, height: height * 0.5, scale: 1.5 },
            { x: width * 0.05, y: height * 0.15, width: width * 0.9, height: height * 0.7, scale: 1.25 },
          ];
          const crop = crops[cropIndex];
          const outputScale = Math.min(crop.scale, 1600 / crop.width);
          canvas.width = Math.max(1, Math.round(crop.width * outputScale));
          canvas.height = Math.max(1, Math.round(crop.height * outputScale));
          const context = canvas.getContext('2d');
          if (!context) return false;
          context.drawImage(video, crop.x, crop.y, crop.width, crop.height, 0, 0, canvas.width, canvas.height);
          return true;
        };
        const report = (rawValue: string) => {
          if (pendingCameraScanRef.current) return;
          const value = rawValue.trim();
          const now = Date.now();
          if (!value || (lastScanRef.current.value === value && now - lastScanRef.current.at < 2500)) return;
          lastScanRef.current = { value, at: now };
          scanHandlerRef.current(value, true);
        };
        const decodeCanvas = async (canvas: HTMLCanvasElement) => {
          if (nativeDetector) {
            try {
              const found = await nativeDetector.detect(canvas);
              if (found[0]?.rawValue) return found[0].rawValue;
            } catch {
              // Some browsers support video detection but not canvas detection.
            }
          }
          try {
            return reader.decodeFromCanvas(canvas).getText();
          } catch {
            return null;
          }
        };
        manualScanRef.current = async () => {
          if (pendingCameraScanRef.current || scanning || cancelled || video.readyState < HTMLMediaElement.HAVE_ENOUGH_DATA || !video.videoWidth) return false;
          scanning = true;
          setManualCaptureBusy(true);
          try {
            for (const [index, canvas] of canvases.entries()) {
              if (!captureCanvas(canvas, index)) continue;
              const value = await decodeCanvas(canvas);
              if (value) {
                report(value);
                return true;
              }
            }
            return false;
          } finally {
            scanning = false;
            if (!cancelled) setManualCaptureBusy(false);
          }
        };
        const scanFrame = async () => {
          if (pendingCameraScanRef.current || scanning || cancelled || video.readyState < HTMLMediaElement.HAVE_ENOUGH_DATA || !video.videoWidth) return;
          scanning = true;
          try {
            if (nativeDetector) {
              const found = await nativeDetector.detect(video);
              if (found[0]?.rawValue) {
                report(found[0].rawValue);
                return;
              }
            }
            if (!captureCanvas(canvases[0], 0)) return;
            const value = await decodeCanvas(canvases[0]);
            if (value) {
              report(value);
              return;
            }
            const now = Date.now();
            if (now - lastEnhancedScanAt >= 500) {
              lastEnhancedScanAt = now;
              for (const [index, canvas] of canvases.slice(1).entries()) {
                if (!captureCanvas(canvas, index + 1)) continue;
                const enhancedValue = await decodeCanvas(canvas);
                if (enhancedValue) {
                  report(enhancedValue);
                  break;
                }
              }
            }
          } catch {
            // 프레임에서 코드를 읽지 못하는 것은 카메라 이동 중 정상적인 상황입니다.
          } finally {
            scanning = false;
          }
        };
        scanTimerRef.current = window.setInterval(() => void scanFrame(), 200);
      } catch (error) {
        if (cancelled) return;
        console.error('카메라를 활성화할 수 없습니다:', error);
        const name = (error as { name?: string })?.name;
        const text = name === 'InsecureContext'
          ? '이 주소에서는 카메라를 쓸 수 없습니다. HTTPS 주소 또는 localhost로 접속하세요.'
          : name === 'NotAllowedError'
          ? '카메라 권한이 거부되었습니다. 브라우저 주소창의 권한 설정에서 카메라를 허용하세요.'
          : name === 'NotFoundError'
          ? '사용 가능한 카메라를 찾지 못했습니다.'
          : name === 'NotReadableError'
          ? '다른 앱이 카메라를 사용 중입니다. 해당 앱을 닫고 다시 시도하세요.'
          : '카메라를 시작하지 못했습니다. 브라우저 지원 여부와 권한을 확인하세요.';
        setUpdateMsg({ type: 'error', text });
        stopStream();
        setIsCameraActive(false);
      }
    };
    void start();
    return () => {
      cancelled = true;
      manualScanRef.current = null;
      stopStream();
    };
  }, [isCameraActive]);

  useEffect(() => () => stopStream(), []);

  // 입력창 밖에서 바코드 리더기(키보드 방식)로 입력된 값은 빠른 키 입력 + Enter로 인식한다.
  useEffect(() => {
    let buffer = '';
    let lastKeyAt = 0;
    const onKeyDown = (event: KeyboardEvent) => {
      const target = event.target as HTMLElement | null;
      const tag = target?.tagName;
      if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || target?.isContentEditable) return;
      if (event.ctrlKey || event.metaKey || event.altKey) return;
      const now = Date.now();
      if (now - lastKeyAt > 150) buffer = '';
      lastKeyAt = now;
      if (event.key === 'Enter') {
        if (buffer.length >= 3) {
          event.preventDefault();
          scanHandlerRef.current(buffer, false);
        }
        buffer = '';
        return;
      }
      if (event.key.length === 1) buffer += event.key;
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, []);

  const findItem = (rawQuery: string, fromCamera: boolean) => {
    const code = normalizeCode(rawQuery);
    if (!code) return null;
    const exact =
      items.find((item) => item.barcode && normalizeCode(item.barcode) === code) ||
      items.find((item) => normalizeCode(item.id) === code) ||
      items.find((item) => normalizeCode(item.name) === code);
    if (exact) return { item: exact, exact: true };
    const partial = fromCamera ? undefined : items.find((item) => normalizeCode(item.name).includes(code));
    return partial ? { item: partial, exact: false } : null;
  };

  const startScanAdjustmentQueue = () => {
    if (scanAdjustmentRunningRef.current) return;
    scanAdjustmentRunningRef.current = true;
    void (async () => {
      try {
        while (scanAdjustmentQueueRef.current.length > 0) {
          const next = scanAdjustmentQueueRef.current.shift();
          if (!next) continue;
          const updated = await handleStockAdjust(next.direction, next.target, true);
          if (!updated) continue;
          scanAdjustmentQueueRef.current = scanAdjustmentQueueRef.current.map((pending) =>
            pending.target.id === updated.id
              ? { ...pending, target: { ...pending.target, ...updated } }
              : pending,
          );
        }
      } finally {
        scanAdjustmentRunningRef.current = false;
        if (scanAdjustmentQueueRef.current.length > 0) startScanAdjustmentQueue();
      }
    })();
  };

  const enqueueScanAdjustment = (direction: 'inbound' | 'outbound', target: InventoryItem) => {
    scanAdjustmentQueueRef.current.push({ direction, target });
    startScanAdjustmentQueue();
  };

  // 바코드/QR/품목명 검색. 카메라 자동 입출고 모드는 확인 팝업을 거쳐 처리한다.
  const handleScan = (rawQuery: string, fromCamera: boolean) => {
    const query = rawQuery.replace(/[\u0000-\u001f\u007f]/g, '').trim();
    if (!query) return;
    const found = findItem(query, fromCamera);
    if (!found) {
      setBarcodeInput(query);
      const text = `'${query}' 코드와 일치하는 품목이 없습니다. 품목에 바코드가 등록되어 있는지 확인하세요.`;
      setLastScan({ type: 'error', text });
      setUpdateMsg({ type: 'error', text });
      return;
    }
    const matched = found.item;
    setSelectedItem(matched);
    const text = `'${matched.name}' (${matched.barcode || matched.id}) 인식 완료`;
    if (found.exact && scanMode !== 'select') {
      if (fromCamera) {
        pendingCameraScanRef.current = true;
        const itemUnits = getUnitOptions(matched);
        const preferredUnit = itemUnits.some((option) => option.key === adjustUnit) ? adjustUnit : 'base';
        setPendingCameraScan({
          item: matched,
          direction: scanMode,
          scannedCode: query,
          amount: amountNumber > 0 ? adjustAmount : '1',
          unitKey: preferredUnit,
        });
        setLastScan({ type: 'success', text: `${text} — ${scanMode === 'inbound' ? '입고' : '출고'} 확인 대기 중` });
        return;
      }
      setBarcodeInput('');
      enqueueScanAdjustment(scanMode, matched);
    } else {
      setBarcodeInput(query);
      setLastScan({ type: 'success', text });
      setUpdateMsg({ type: 'success', text: `${text}! 아래에서 입고/출고를 처리하세요.` });
    }
  };
  scanHandlerRef.current = (raw, fromCamera) => handleScan(raw, fromCamera);

  const dismissPendingCameraScan = () => {
    if (pendingCameraScan) {
      lastScanRef.current = { value: pendingCameraScan.scannedCode, at: Date.now() };
      setLastScan({
        type: 'success',
        text: `'${pendingCameraScan.item.name}' 품목을 선택했습니다 (자동 입출고 취소됨).`,
      });
    }
    pendingCameraScanRef.current = false;
    setPendingCameraScan(null);
  };

  const confirmPendingCameraScan = async () => {
    if (!pendingCameraScan || confirmingCameraScan) return;
    const parsedQty = Number(pendingCameraScan.amount);
    if (!Number.isFinite(parsedQty) || parsedQty <= 0) {
      setUpdateMsg({ type: 'error', text: '변동 수량을 입력하세요. 0보다 큰 숫자여야 합니다.' });
      return;
    }
    setConfirmingCameraScan(true);
    try {
      const updated = await handleStockAdjust(
        pendingCameraScan.direction,
        pendingCameraScan.item,
        false,
        parsedQty,
        pendingCameraScan.unitKey,
      );
      if (updated) {
        lastScanRef.current = { value: pendingCameraScan.scannedCode, at: Date.now() };
        pendingCameraScanRef.current = false;
        setPendingCameraScan(null);
      }
    } finally {
      setConfirmingCameraScan(false);
    }
  };

  const handleSearch = (query: string) => handleScan(query, false);

  const handleManualCameraScan = async () => {
    const recognized = await manualScanRef.current?.();
    if (recognized === undefined) return;
    if (!recognized) {
      const text = '바코드를 인식하지 못했습니다. 바코드를 사각형 안에 맞추고 초점을 맞춘 뒤 다시 촬영하세요.';
      setLastScan({ type: 'error', text });
      setUpdateMsg({ type: 'error', text });
    }
  };

  // Stock update (입고 / 출고)
  const handleStockAdjust = async (
    direction: 'inbound' | 'outbound',
    target: InventoryItem | null = selectedItem,
    fromScan = false,
    overrideAmount?: number,
    overrideUnitKey?: UnitKey,
  ): Promise<InventoryItem | null> => {
    if (!target || busyRef.current) return null;
    const options = getUnitOptions(target);
    const effectiveUnitKey = overrideUnitKey ?? adjustUnit;
    const effectiveAmount = overrideAmount ?? amountNumber;
    const unitOption = options.find((option) => option.key === effectiveUnitKey) || options[0];
    if (!Number.isFinite(effectiveAmount) || effectiveAmount <= 0) {
      setUpdateMsg({ type: 'error', text: '변동 수량을 입력하세요. 0보다 큰 숫자여야 합니다.' });
      return null;
    }
    const baseQuantity = effectiveAmount * unitOption.multiplier;
    if (direction === 'outbound' && baseQuantity > target.current + 1e-9) {
      setUpdateMsg({ type: 'error', text: `현재 재고(${formatQty(target.current)} ${target.unit})보다 많이 출고할 수 없습니다.` });
      return null;
    }
    busyRef.current = true;
    try {
      const res = await fetch('/api/inventory', {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          id: target.id,
          quantity: effectiveAmount,
          quantityUnit: unitOption.name,
          warehouseId: user?.warehouseId,
          movementType: direction,
          note: `바코드 화면 ${direction === 'inbound' ? '입고' : '출고'}`,
          source: 'barcode',
        }),
      });
      const body = await res.json().catch(() => ({}));
      if (res.ok) {
        const updated = normalizeApiNumbers(body) as Partial<InventoryItem>;
        setSelectedItem((prev) => (prev && prev.id === target.id ? { ...prev, ...updated } : prev));
        setItems((prev) => prev.map((item) => (item.id === target.id ? { ...item, ...updated } : item)));
        const actionText = `${formatQty(effectiveAmount)} ${unitOption.name} ${direction === 'inbound' ? '입고' : '출고'}`;
        const message = `[${target.name}] ${actionText} 처리 완료! (현재 재고: ${formatQty(updated.current ?? target.current)} ${target.unit})`;
        if (!fromScan) {
          setUpdateMsg({ type: 'success', text: message });
          setLastScan({ type: 'success', text: message });
        }
        return { ...target, ...updated };
      } else {
        setUpdateMsg({ type: 'error', text: body?.error || '재고 수량 변경 중 오류가 발생했습니다.' });
        return null;
      }
    } catch (err) {
      setUpdateMsg({ type: 'error', text: '통신 오류가 발생했습니다.' });
      return null;
    } finally {
      busyRef.current = false;
    }
  };

  const saveBarcode = async (target: InventoryItem, value: string | null) => {
    for (let attempt = 0; attempt < 3; attempt += 1) {
      const code = value ?? `WMS${String(Math.floor(Math.random() * 1e10)).padStart(10, '0')}`;
      const res = await fetch('/api/inventory', {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ id: target.id, warehouseId: user?.warehouseId, barcode: code, movementType: 'adjustment', note: value === null ? '시스템 바코드 생성' : '바코드 등록/변경', source: 'manual' }),
      });
      const body = await res.json().catch(() => ({}));
      if (res.ok) {
        const updated = normalizeApiNumbers(body) as Partial<InventoryItem>;
        setSelectedItem((prev) => (prev && prev.id === target.id ? { ...prev, ...updated } : prev));
        setItems((prev) => prev.map((item) => (item.id === target.id ? { ...item, ...updated } : item)));
        setBarcodeDraft('');
        setUpdateMsg({ type: 'success', text: code ? `[${target.name}] 바코드를 '${code}'(으)로 저장했습니다.` : `[${target.name}] 바코드를 삭제했습니다.` });
        return;
      }
      if (res.status !== 409 || value !== null) {
        setUpdateMsg({ type: 'error', text: body?.error || '바코드를 저장하지 못했습니다.' });
        return;
      }
    }
    setUpdateMsg({ type: 'error', text: '바코드를 생성하지 못했습니다. 다시 시도하세요.' });
  };

  useEffect(() => {
    if (!selectedItem?.barcode) {
      setLabelPreview({ svg: null, error: '' });
      return;
    }
    setLabelPreview(renderLabelBarcodeSvg(selectedItem.barcode, labelFormat));
  }, [selectedItem?.barcode, labelFormat]);

  const printLabel = () => {
    if (!selectedItem?.barcode) return;
    const barcodeText = selectedItem.barcode;
    const { svg, error } = renderLabelBarcodeSvg(barcodeText, labelFormat);
    if (!svg) {
      setUpdateMsg({ type: 'error', text: error || '라벨에 사용할 바코드 값을 확인해주세요.' });
      return;
    }
    const labelWindow = window.open('', '_blank', 'width=480,height=340');
    if (!labelWindow) {
      setUpdateMsg({ type: 'error', text: '라벨 창이 차단되었습니다. 팝업 허용 후 다시 시도하세요.' });
      return;
    }
    const is2d = labelFormat === '2d';
    const bodyHtml = is2d
      ? `<div class="label label-2d"><div class="qr-box">${svg.replace('<svg ', '<svg class="barcode-2d" ')}</div><div class="info-2d"><div class="badge">2D QR LABEL</div><div class="name">${escapeHtml(selectedItem.name)}</div><div class="meta">현재 ${formatQty(selectedItem.current)} ${escapeHtml(selectedItem.unit)}</div><div class="code">${escapeHtml(barcodeText)}</div></div></div>`
      : `<div class="label"><div class="name">${escapeHtml(selectedItem.name)}</div><div class="meta">현재 ${formatQty(selectedItem.current)} ${escapeHtml(selectedItem.unit)} · 1D CODE128</div>${svg.replace('<svg ', '<svg class="barcode" ')}<div class="code">${escapeHtml(barcodeText)}</div></div>`;
    labelWindow.document.write(`<!doctype html><html><head><meta charset="utf-8"><title>${escapeHtml(selectedItem.name)} 라벨</title><style>body{font-family:Arial,sans-serif;margin:0;padding:24px;color:#111}.label{width:78mm;min-height:42mm;border:1px solid #111;padding:5mm;box-sizing:border-box}.label-2d{display:flex;align-items:center;gap:4mm}.qr-box{width:28mm;height:28mm;flex-shrink:0}.barcode-2d{width:100%;height:100%;display:block}.info-2d{min-width:0;flex:1}.badge{font-size:9px;font-weight:700;letter-spacing:.05em;color:#555;margin-bottom:4px}.name{font-size:16px;font-weight:700;margin-bottom:4px;word-break:keep-all}.code{font:11px monospace;margin-top:6px;word-break:break-all}.meta{font-size:11px;color:#333;margin-bottom:4px}.barcode{width:100%;height:48px;display:block}@media print{@page{size:88mm 52mm;margin:0}body{padding:4mm}.label{border:0}}</style></head><body>${bodyHtml}<script>window.onload=()=>window.print();</script></body></html>`);
    labelWindow.document.close();
  };

  const downloadLabelSvg = () => {
    if (!selectedItem?.barcode) return;
    const { svg, error } = renderLabelBarcodeSvg(selectedItem.barcode, labelFormat);
    if (!svg) {
      setUpdateMsg({ type: 'error', text: error || 'SVG 라벨을 생성하지 못했습니다.' });
      return;
    }
    const blob = new Blob([svg], { type: 'image/svg+xml;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = `${selectedItem.name}-${labelFormat}-label.svg`;
    link.click();
    URL.revokeObjectURL(url);
  };

  return (
    <div className="max-w-[1000px] mx-auto space-y-6 sm:space-y-8 min-w-0">
      {/* Header */}
      <div className="flex flex-col md:flex-row md:items-center md:justify-between gap-4 border-b border-gray-200 dark:border-gray-800 pb-6">
        <div>
          <div className="flex items-center gap-2 text-primary font-bold text-sm mb-1">
            <BarcodeIcon className="w-5 h-5" />
            <span>Smart Warehouse Barcode Scanner</span>
          </div>
          <h1 className="text-3xl font-extrabold text-gray-900 dark:text-white tracking-tight">
            바코드 찍어서 재고 확인 및 조정
          </h1>
          <p className="text-textMuted text-sm mt-1">
            카메라에서 바코드를 판독하거나 바코드 리더기로 입력해 품목 재고를 확인하고 입출고를 기록합니다.
          </p>
        </div>

        <button
          onClick={fetchItems}
          className="self-start md:self-auto px-4 py-2.5 rounded-xl border border-gray-200 dark:border-gray-700 hover:bg-gray-50 dark:hover:bg-gray-800 text-xs font-semibold flex items-center gap-2 transition-all"
        >
          <RefreshCw className={`w-4 h-4 ${loading ? 'animate-spin' : ''}`} />
          DB 동기화
        </button>
      </div>

      {/* Alert Banner */}
      {updateMsg && (
        <div
          className={`p-4 rounded-2xl border text-sm font-semibold flex items-center justify-between transition-all ${
            updateMsg.type === 'success'
              ? 'bg-emerald-50 text-emerald-800 border-emerald-200 dark:bg-emerald-950/40 dark:text-emerald-300 dark:border-emerald-800'
              : 'bg-red-50 text-red-800 border-red-200 dark:bg-red-950/40 dark:text-red-300 dark:border-red-800'
          }`}
        >
          <div className="flex items-center gap-2 min-w-0">
            {updateMsg.type === 'success' ? (
              <CheckCircle2 className="w-5 h-5 text-emerald-500 flex-shrink-0" />
            ) : (
              <AlertTriangle className="w-5 h-5 text-red-500 flex-shrink-0" />
            )}
            <span className="break-words min-w-0">{updateMsg.text}</span>
          </div>
          <button
            onClick={() => setUpdateMsg(null)}
            className="text-xs opacity-60 hover:opacity-100 underline ml-4"
          >
            닫기
          </button>
        </div>
      )}

      {/* Main Grid: Scanner + Item Card */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-8">
        {/* Left Column: Scanner & Quick Input (5 cols) */}
        <div className="lg:col-span-5 space-y-6">
          {/* Camera Scanner Box */}
          <div className="bg-white dark:bg-gray-900 border border-gray-200 dark:border-gray-800 rounded-3xl p-5 shadow-sm space-y-2">
            <h2 className="text-sm font-bold text-gray-900 dark:text-white">바코드 방식 (이 브라우저 설정)</h2>
            <div className="grid grid-cols-2 gap-2">
              {([['generated', '웹 생성 바코드 사용'], ['custom', '내 바코드 사용']] as const).map(([mode, label]) => (
                <button key={mode} onClick={() => setBarcodeMode(mode)} className={`rounded-lg border px-2 py-2 text-xs font-bold ${barcodeMode === mode ? 'bg-primary text-white border-primary' : 'bg-gray-50 dark:bg-gray-800 border-gray-200 dark:border-gray-700'}`}>{label}</button>
              ))}
            </div>
            <p className="text-[11px] text-textMuted">{barcodeMode === 'generated' ? '품목을 등록할 때 시스템이 바코드(WMS+10자리)를 만들어 주고, 라벨을 인쇄해 붙여서 쓰면 됩니다.' : '이미 쓰고 있는 제품 바코드를 품목에 직접 등록합니다. 아래 품목 카드에서 입력하거나 스캐너로 읽어 등록하세요.'}</p>
          </div>

          {/* Camera Scanner Box */}
          <div className="bg-white dark:bg-gray-900 border border-gray-200 dark:border-gray-800 rounded-3xl p-6 shadow-sm relative overflow-hidden">
            <div className="flex items-center justify-between mb-4">
              <h2 className="text-base font-bold text-gray-900 dark:text-white flex items-center gap-2">
                <Camera className="w-5 h-5 text-primary" />
                실시간 카메라 스캐너
              </h2>
              {isCameraActive && (
                <span className="inline-flex items-center px-2.5 py-0.5 rounded-full text-xs font-semibold bg-emerald-100 text-emerald-800 dark:bg-emerald-900/50 dark:text-emerald-300">
                  <span className="w-1.5 h-1.5 rounded-full bg-emerald-500 animate-ping mr-1.5"></span>
                  스캐닝 중
                </span>
              )}
            </div>

            <div className="relative w-full h-[220px] bg-black rounded-2xl overflow-hidden flex flex-col items-center justify-center border border-gray-800">
              {isCameraActive ? (
                <>
                  <video
                    ref={videoRef}
                    autoPlay
                    playsInline
                    className="w-full h-full object-cover"
                  />
                  {/* Laser Beam Animation */}
                  <div className="absolute inset-x-8 top-1/2 -translate-y-1/2 h-0.5 bg-red-500 shadow-[0_0_12px_#ef4444] animate-pulse"></div>
                  <div className="absolute inset-8 border-2 border-dashed border-white/50 rounded-xl pointer-events-none flex items-center justify-center">
                    <span className="text-[10px] text-white/80 bg-black/60 px-2 py-1 rounded">
                      바코드를 사각형 안에 맞춰주세요
                    </span>
                  </div>
                  <span className="absolute bottom-2 left-2 inline-flex items-center gap-1 rounded bg-black/70 px-2 py-1 text-[10px] font-semibold text-white">
                    <span className="h-1.5 w-1.5 animate-pulse rounded-full bg-emerald-400" />
                    영상 프레임 자동 캡처·판독 중
                  </span>
                </>
              ) : (
                <div className="text-center px-4">
                  <div className="w-12 h-12 mx-auto mb-3 rounded-2xl bg-gray-800 text-gray-400 flex items-center justify-center">
                    <QrCode className="w-6 h-6" />
                  </div>
                  <p className="text-xs text-gray-400 font-medium">카메라를 켜거나 아래의 바코드를 클릭하세요</p>
                </div>
              )}
            </div>

            <div className="mt-4 flex gap-2">
              {!isCameraActive ? (
                <button
                  onClick={startCamera}
                  className="w-full py-3 bg-primary hover:bg-blue-600 text-white rounded-xl text-xs font-bold flex items-center justify-center gap-2 shadow-lg shadow-blue-500/20 transition-all"
                >
                  <Camera className="w-4 h-4" />
                  카메라 스캐너 시작
                </button>
              ) : (
                <div className="grid w-full grid-cols-2 gap-2">
                  <button
                    onClick={() => void handleManualCameraScan()}
                    disabled={manualCaptureBusy}
                    className="py-3 bg-primary hover:bg-blue-600 text-white rounded-xl text-xs font-bold flex items-center justify-center gap-2 transition-all disabled:opacity-60"
                  >
                    <Camera className="w-4 h-4" />
                    {manualCaptureBusy ? '촬영·판독 중...' : '한 장 촬영해 재인식'}
                  </button>
                  <button
                    onClick={stopCamera}
                    className="py-3 bg-gray-800 hover:bg-gray-700 text-white rounded-xl text-xs font-bold flex items-center justify-center gap-2 transition-all"
                  >
                    카메라 정지
                  </button>
                </div>
              )}
            </div>

            <div className="mt-4 space-y-2">
              <span className="text-xs font-semibold text-textMuted block">스캔 시 동작 (카메라·바코드 리더기 공통)</span>
              <div className="grid grid-cols-3 gap-1.5">
                {([['select', '품목만 선택'], ['inbound', '스캔마다 입고'], ['outbound', '스캔마다 출고']] as const).map(([mode, label]) => (
                  <button
                    key={mode}
                    onClick={() => setScanMode(mode)}
                    className={`px-2 py-2 rounded-lg text-[11px] font-bold border transition-all ${
                      scanMode === mode
                        ? mode === 'outbound' ? 'bg-red-600 text-white border-red-600' : mode === 'inbound' ? 'bg-emerald-600 text-white border-emerald-600' : 'bg-primary text-white border-primary'
                        : 'bg-gray-50 dark:bg-gray-800 text-gray-700 dark:text-gray-300 border-gray-200 dark:border-gray-700'
                    }`}
                  >
                    {label}
                  </button>
                ))}
              </div>
              {scanMode !== 'select' && (
                <p className="text-[11px] text-amber-700 dark:text-amber-400">
                  카메라 스캔 시에는 인식 후 확인 창에서 한 번 더 물어보고 {scanMode === 'inbound' ? '입고' : '출고'} 처리합니다. (바코드 리더기 입력은 {amountNumber > 0 ? formatQty(amountNumber) : '미입력'} {activeUnit?.name || ''} 즉시 처리)
                </p>
              )}
              {lastScan && (lastScan.type === 'error' || scanMode === 'select') && (
                <p className={`text-xs font-semibold break-words rounded-lg px-3 py-2 ${lastScan.type === 'success' ? 'bg-emerald-50 text-emerald-800 dark:bg-emerald-950/40 dark:text-emerald-300' : 'bg-red-50 text-red-800 dark:bg-red-950/40 dark:text-red-300'}`}>
                  최근 스캔: {lastScan.text}
                </p>
              )}
            </div>
          </div>

          {/* Barcode Search Box */}
          <div className="bg-white dark:bg-gray-900 border border-gray-200 dark:border-gray-800 rounded-3xl p-6 shadow-sm">
            <h3 className="text-sm font-bold text-gray-900 dark:text-white mb-3">
              바코드 번호 또는 품목명 직접 입력
            </h3>
            <div className="relative mb-4">
              <Search className="absolute left-3.5 top-1/2 -translate-y-1/2 w-4 h-4 text-gray-400" />
              <input
                type="text"
                value={barcodeInput}
                onChange={(e) => setBarcodeInput(e.target.value)}
                onKeyDown={(event) => {
                  if (event.key === 'Enter') {
                    event.preventDefault();
                    handleSearch(barcodeInput);
                  }
                }}
                placeholder="스캐너 입력 후 Enter 또는 품목명 입력"
                className="w-full pl-10 pr-4 py-3 rounded-xl border border-gray-200 dark:border-gray-700 bg-gray-50/50 dark:bg-gray-800 text-sm focus:outline-none focus:ring-2 focus:ring-primary focus:bg-white dark:focus:bg-gray-900 transition-all"
              />
            </div>

            {/* Quick Pick Buttons */}
            <div>
              <span className="text-xs text-textMuted font-semibold block mb-2">
                테스트 빠른 스캔 선택 (DB 보유 품목):
              </span>
              <div className="flex flex-wrap gap-1.5">
                {items.slice(0, 8).map((item) => (
                  <button
                    key={item.id}
                    onClick={() => { setSelectedItem(item); setLastScan({ type: 'success', text: `'${item.name}' 품목을 선택했습니다.` }); }}
                    className={`px-2.5 py-1.5 rounded-lg text-xs font-semibold border transition-all ${
                      selectedItem?.id === item.id
                        ? 'bg-primary text-white border-primary shadow-sm'
                        : 'bg-gray-50 dark:bg-gray-800 text-gray-700 dark:text-gray-300 border-gray-200 dark:border-gray-700 hover:bg-gray-100 dark:hover:bg-gray-700'
                    }`}
                  >
                    {item.name}{item.barcode ? ` (${item.barcode})` : ""}
                  </button>
                ))}
              </div>
            </div>
          </div>
        </div>

        {/* Right Column: Scanned Item Details & Stock Adjustment (7 cols) */}
        <div className="lg:col-span-7 space-y-6">
          {selectedItem ? (
            <div className="bg-white dark:bg-gray-900 border border-gray-200 dark:border-gray-800 rounded-3xl p-6 shadow-sm space-y-6">
              {/* Top Banner */}
              <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4 border-b border-gray-100 dark:border-gray-800 pb-5">
                <div>
                  <div className="flex items-center gap-2 mb-1 flex-wrap">
                    <span className="px-2.5 py-1 rounded-md bg-gray-100 dark:bg-gray-800 text-xs font-mono font-bold text-gray-800 dark:text-gray-200 break-all">
                      {selectedItem.id}
                    </span>
                    <span
                      className={`px-2.5 py-1 rounded-md text-xs font-bold ${
                        selectedItem.status === 'shortage'
                          ? 'bg-red-100 text-red-700 dark:bg-red-950/50 dark:text-red-300'
                          : selectedItem.status === 'overstock'
                          ? 'bg-amber-100 text-amber-800 dark:bg-amber-950/50 dark:text-amber-300'
                          : 'bg-emerald-100 text-emerald-700 dark:bg-emerald-950/50 dark:text-emerald-300'
                      }`}
                    >
                      {selectedItem.safe <= 0 ? '안전재고 미설정' : selectedItem.statusLabel}
                    </span>
                  </div>
                  <h2 className="text-xl sm:text-2xl font-black text-gray-900 dark:text-white break-words">
                    {selectedItem.name}
                  </h2>
                </div>

                <div className="bg-gray-50 dark:bg-gray-800/60 p-3 rounded-2xl border border-gray-100 dark:border-gray-700/50 flex items-center gap-3">
                  <Warehouse className="w-6 h-6 text-primary" />
                  <div>
                    <span className="text-[10px] text-textMuted uppercase font-bold block">품목 ID</span>
                    <span className="text-xs font-bold text-gray-800 dark:text-gray-200">
                      {selectedItem.id}
                    </span>
                  </div>
                </div>
              </div>

              <div className="rounded-xl border border-gray-100 dark:border-gray-800 p-3 space-y-2 text-xs">
                <p className="font-bold">바코드: {selectedItem.barcode ? <span className="font-mono break-all">{selectedItem.barcode}</span> : <span className="text-amber-700">미등록</span>}</p>
                {barcodeMode === 'generated' ? (
                  <button onClick={() => void saveBarcode(selectedItem, null)} className="rounded-lg border border-gray-300 dark:border-gray-700 px-3 py-2 font-semibold">{selectedItem.barcode ? '시스템 바코드로 재생성' : '시스템 바코드 생성'}</button>
                ) : (
                  <div className="flex gap-2">
                    <input value={barcodeDraft} onChange={(event) => setBarcodeDraft(event.target.value)} placeholder="기존 제품 바코드 입력 또는 스캔" className="min-w-0 flex-1 rounded-lg border border-gray-300 dark:border-gray-700 bg-white dark:bg-gray-900 px-2.5 py-2 font-mono" />
                    <button disabled={!barcodeDraft.trim()} onClick={() => void saveBarcode(selectedItem, barcodeDraft.trim())} className="shrink-0 rounded-lg bg-primary px-3 py-2 font-semibold text-white disabled:opacity-50">등록</button>
                  </div>
                )}
              </div>

              <div className="rounded-2xl border border-gray-100 dark:border-gray-800 p-4 space-y-3 bg-gray-50/50 dark:bg-gray-800/30">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex items-center gap-1.5">
                    <span className="text-xs font-bold text-gray-800 dark:text-gray-200 mr-1">라벨 형식:</span>
                    {([
                      ['1d', '1D 바코드 (CODE128)'],
                      ['2d', '2D 바코드 (QR)'],
                    ] as const).map(([fmt, label]) => (
                      <button
                        key={fmt}
                        type="button"
                        onClick={() => setLabelFormat(fmt)}
                        className={`inline-flex items-center gap-1.5 rounded-lg border px-2.5 py-1.5 text-xs font-bold transition-all ${
                          labelFormat === fmt
                            ? 'bg-primary text-white border-primary shadow-sm'
                            : 'bg-white dark:bg-gray-900 text-gray-700 dark:text-gray-300 border-gray-200 dark:border-gray-700 hover:bg-gray-100 dark:hover:bg-gray-800'
                        }`}
                      >
                        {fmt === '2d' ? <QrCode className="w-3.5 h-3.5" /> : <BarcodeIcon className="w-3.5 h-3.5" />}
                        {label}
                      </button>
                    ))}
                  </div>
                  <div className="flex items-center gap-2">
                    <button
                      type="button"
                      onClick={downloadLabelSvg}
                      disabled={!selectedItem.barcode}
                      title={selectedItem.barcode ? '선택한 형식의 SVG 파일 저장' : '바코드를 먼저 등록하세요'}
                      className="inline-flex items-center gap-1.5 rounded-lg border border-gray-300 dark:border-gray-700 bg-white dark:bg-gray-900 px-3 py-1.5 text-xs font-bold hover:bg-gray-50 dark:hover:bg-gray-800 disabled:opacity-50"
                    >
                      SVG 저장
                    </button>
                    <button
                      type="button"
                      onClick={printLabel}
                      disabled={!selectedItem.barcode}
                      title={selectedItem.barcode ? '' : '바코드를 먼저 등록하세요'}
                      className="inline-flex items-center gap-1.5 rounded-lg bg-gray-900 dark:bg-white text-white dark:text-gray-900 px-3 py-1.5 text-xs font-bold hover:opacity-90 disabled:opacity-50"
                    >
                      {labelFormat === '2d' ? <QrCode className="h-3.5 w-3.5" /> : <BarcodeIcon className="h-3.5 w-3.5" />}
                      라벨 인쇄
                    </button>
                  </div>
                </div>

                {selectedItem.barcode ? (
                  labelPreview.svg ? (
                    <div className="bg-white text-gray-900 border border-gray-200 rounded-xl p-4 flex items-center justify-center">
                      {labelFormat === '2d' ? (
                        <div className="flex items-center gap-4 w-full max-w-sm">
                          <div
                            className="w-28 h-28 shrink-0 border border-gray-200 rounded-lg overflow-hidden bg-white"
                            dangerouslySetInnerHTML={{ __html: labelPreview.svg }}
                          />
                          <div className="min-w-0 flex-1 space-y-1">
                            <span className="inline-block text-[10px] font-bold uppercase tracking-wider text-gray-500">2D QR LABEL</span>
                            <p className="text-sm font-bold text-gray-900 break-words">{selectedItem.name}</p>
                            <p className="text-xs text-gray-600">현재 {formatQty(selectedItem.current)} {selectedItem.unit}</p>
                            <p className="text-xs font-mono text-gray-800 break-all">{selectedItem.barcode}</p>
                          </div>
                        </div>
                      ) : (
                        <div className="w-full max-w-sm space-y-1 text-center">
                          <p className="text-sm font-bold text-gray-900">{selectedItem.name}</p>
                          <div
                            className="w-full [&>svg]:w-full [&>svg]:h-16 [&>svg]:mx-auto"
                            dangerouslySetInnerHTML={{ __html: labelPreview.svg }}
                          />
                          <p className="text-xs font-mono text-gray-800 break-all">{selectedItem.barcode}</p>
                        </div>
                      )}
                    </div>
                  ) : labelPreview.error ? (
                    <p className="text-xs font-semibold text-red-700 bg-red-50 border border-red-200 rounded-lg px-3 py-2">
                      {labelPreview.error}
                    </p>
                  ) : null
                ) : (
                  <p className="text-xs text-textMuted">
                    위에서 바코드를 생성하거나 등록하면 1D / 2D 라벨 미리보기와 인쇄가 활성화됩니다.
                  </p>
                )}
              </div>

              {/* Stock Numbers Display */}
              <div className="grid grid-cols-2 gap-4">
                <div className="bg-blue-50/50 dark:bg-blue-950/20 border border-blue-100 dark:border-blue-900/50 rounded-2xl p-4 min-w-0">
                  <span className="text-xs font-semibold text-textMuted block mb-1">현재 실시간 재고</span>
                  <div className="flex items-baseline gap-1 flex-wrap min-w-0">
                    <span className="text-2xl sm:text-3xl font-black text-primary break-all">
                      {formatQty(selectedItem.current)}
                    </span>
                    <span className="text-sm font-bold text-gray-500">{selectedItem.unit}</span>
                  </div>
                  <span className="text-[11px] text-gray-500 mt-1 block break-words">
                    {formatDiffText(selectedItem.diffText)}
                  </span>
                </div>

                <div className="bg-gray-50 dark:bg-gray-800/50 border border-gray-100 dark:border-gray-800 rounded-2xl p-4 min-w-0">
                  <span className="text-xs font-semibold text-textMuted block mb-1">적정 안전 재고</span>
                  <div className="flex items-baseline gap-1 flex-wrap min-w-0">
                    <span className="text-2xl sm:text-3xl font-black text-gray-800 dark:text-gray-200 break-all">
                      {formatQty(selectedItem.safe)}
                    </span>
                    <span className="text-sm font-bold text-gray-500">{selectedItem.unit}</span>
                  </div>
                  <span className="text-[11px] text-gray-500 mt-1 block">
                    점검 주기: {selectedItem.cycle}
                  </span>
                </div>
              </div>

              {/* Recommendation Box */}
              <div className="p-4 rounded-2xl bg-amber-50/60 dark:bg-amber-950/20 border border-amber-200/60 dark:border-amber-900/50 text-xs">
                <span className="font-bold text-amber-900 dark:text-amber-300 block mb-1">
                  💡 AI 재고 조치 가이드:
                </span>
                <p className="text-amber-800 dark:text-amber-400 font-medium">
                  {selectedItem.recommendation}
                </p>
              </div>

              {/* Stock Adjustment Controls */}
              <div className="border-t border-gray-100 dark:border-gray-800 pt-6 space-y-4">
                <h3 className="text-sm font-bold text-gray-900 dark:text-white flex items-center gap-2">
                  <Zap className="w-4 h-4 text-amber-500" />
                  실시간 현장 재고 입출고 처리
                </h3>

                <div className="grid grid-cols-1 sm:grid-cols-[minmax(0,1fr)_minmax(0,1fr)] gap-3">
                  <label className="text-xs font-semibold text-textMuted min-w-0">변동 수량
                    <input type="number" inputMode="decimal" min="0" step="any" placeholder="수량 입력" value={adjustAmount} onChange={(event) => setAdjustAmount(event.target.value)} className="mt-1 w-full rounded-xl border border-gray-200 dark:border-gray-700 bg-gray-50 dark:bg-gray-800 px-3 py-2.5 text-sm text-textMain dark:text-white" />
                  </label>
                  <label className="text-xs font-semibold text-textMuted min-w-0">입력 단위
                    <select value={activeUnit?.key || 'base'} onChange={(event) => setAdjustUnit(event.target.value as UnitKey)} className="mt-1 w-full rounded-xl border border-gray-200 dark:border-gray-700 bg-gray-50 dark:bg-gray-800 px-3 py-2.5 text-sm text-textMain dark:text-white">
                      {unitOptions.map((option) => (
                        <option key={option.key} value={option.key}>
                          {option.key === 'base' ? option.name : `${option.name} (1${option.name} = ${formatQty(option.multiplier)} ${selectedItem.unit})`}
                        </option>
                      ))}
                    </select>
                  </label>
                </div>
                {activeUnit && activeUnit.key !== 'base' && amountNumber > 0 && (
                  <p className="text-[11px] text-textMuted">= {formatQty(amountNumber * activeUnit.multiplier)} {selectedItem.unit} 만큼 재고가 변동됩니다.</p>
                )}

                {/* Inbound / Outbound Action Buttons */}
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                  <button
                    onClick={() => handleStockAdjust('inbound')}
                    className="py-3.5 px-4 bg-emerald-600 hover:bg-emerald-700 text-white rounded-2xl font-bold text-sm flex items-center justify-center gap-2 shadow-lg shadow-emerald-600/20 active:scale-[0.98] transition-all min-w-0"
                  >
                    <ArrowDownLeft className="w-5 h-5 shrink-0" />
                    <span className="truncate">{amountNumber > 0 ? formatQty(amountNumber) : '수량'} {activeUnit?.name} 입고 처리</span>
                  </button>

                  <button
                    onClick={() => handleStockAdjust('outbound')}
                    className="py-3.5 px-4 bg-red-600 hover:bg-red-700 text-white rounded-2xl font-bold text-sm flex items-center justify-center gap-2 shadow-lg shadow-red-600/20 active:scale-[0.98] transition-all min-w-0"
                  >
                    <ArrowUpRight className="w-5 h-5 shrink-0" />
                    <span className="truncate">{amountNumber > 0 ? formatQty(amountNumber) : '수량'} {activeUnit?.name} 출고 처리</span>
                  </button>
                </div>
              </div>
            </div>
          ) : (
            <div className="bg-white dark:bg-gray-900 border border-gray-200 dark:border-gray-800 rounded-3xl p-12 text-center text-textMuted">
              <PackageCheck className="w-12 h-12 mx-auto mb-3 opacity-40" />
              <p className="text-sm font-semibold">바코드를 스캔하거나 위에서 품목을 선택하세요.</p>
            </div>
          )}
        </div>
      </div>

      {/* Camera Scan Confirmation Modal */}
      {pendingCameraScan && (() => {
        const options = getUnitOptions(pendingCameraScan.item);
        const unitOption = options.find((opt) => opt.key === pendingCameraScan.unitKey) || options[0];
        const parsedQty = Number(pendingCameraScan.amount);
        const baseDelta = Number.isFinite(parsedQty) && parsedQty > 0 ? parsedQty * unitOption.multiplier : 0;
        const projected = pendingCameraScan.direction === 'inbound'
          ? pendingCameraScan.item.current + baseDelta
          : pendingCameraScan.item.current - baseDelta;
        const isInsufficient = pendingCameraScan.direction === 'outbound' && projected < -1e-9;

        return (
          <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 backdrop-blur-sm p-4">
            <div className="bg-white dark:bg-gray-900 border border-gray-200 dark:border-gray-800 rounded-3xl max-w-md w-full p-6 shadow-2xl space-y-5">
              <div className="flex items-start justify-between gap-3 border-b border-gray-100 dark:border-gray-800 pb-4">
                <div>
                  <span className={`inline-block px-2.5 py-0.5 rounded-full text-[11px] font-bold mb-1.5 ${
                    pendingCameraScan.direction === 'inbound'
                      ? 'bg-emerald-100 text-emerald-800 dark:bg-emerald-950/50 dark:text-emerald-300'
                      : 'bg-red-100 text-red-800 dark:bg-red-950/50 dark:text-red-300'
                  }`}>
                    카메라 인식 완료 · {pendingCameraScan.direction === 'inbound' ? '입고 확인' : '출고 확인'}
                  </span>
                  <h3 className="text-lg font-extrabold text-gray-900 dark:text-white break-words">
                    {pendingCameraScan.item.name}
                  </h3>
                  <p className="text-xs font-mono text-textMuted mt-0.5">
                    인식 코드: {pendingCameraScan.item.barcode || pendingCameraScan.scannedCode}
                  </p>
                </div>
              </div>

              <div className="grid grid-cols-2 gap-3 text-xs">
                <div className="rounded-2xl bg-gray-50 dark:bg-gray-800 p-3">
                  <span className="text-textMuted block mb-1">현재 재고</span>
                  <strong className="text-base font-black text-gray-900 dark:text-white">
                    {formatQty(pendingCameraScan.item.current)} {pendingCameraScan.item.unit}
                  </strong>
                </div>
                <div className="rounded-2xl bg-gray-50 dark:bg-gray-800 p-3">
                  <span className="text-textMuted block mb-1">처리 후 예상 재고</span>
                  <strong className={`text-base font-black ${isInsufficient ? 'text-red-600' : 'text-primary'}`}>
                    {baseDelta > 0 ? `${formatQty(Math.max(0, projected))} ${pendingCameraScan.item.unit}` : '수량 확인 필요'}
                  </strong>
                </div>
              </div>

              <div className="space-y-3 text-xs">
                <div className="grid grid-cols-2 gap-2">
                  {([
                    ['inbound', '입고 (+)'],
                    ['outbound', '출고 (-)'],
                  ] as const).map(([dir, label]) => (
                    <button
                      key={dir}
                      type="button"
                      onClick={() => setPendingCameraScan((prev) => (prev ? { ...prev, direction: dir } : prev))}
                      className={`py-2 rounded-xl font-bold border transition-all ${
                        pendingCameraScan.direction === dir
                          ? dir === 'inbound'
                            ? 'bg-emerald-600 text-white border-emerald-600'
                            : 'bg-red-600 text-white border-red-600'
                          : 'bg-white dark:bg-gray-800 text-gray-700 dark:text-gray-300 border-gray-200 dark:border-gray-700'
                      }`}
                    >
                      {label}
                    </button>
                  ))}
                </div>

                <div className="grid grid-cols-2 gap-2">
                  <label className="font-semibold text-textMuted">
                    처리 수량
                    <input
                      type="number"
                      min="0.000001"
                      step="any"
                      value={pendingCameraScan.amount}
                      onChange={(e) => setPendingCameraScan((prev) => (prev ? { ...prev, amount: e.target.value } : prev))}
                      className="mt-1 w-full rounded-xl border border-gray-200 dark:border-gray-700 bg-gray-50 dark:bg-gray-800 px-3 py-2 text-sm font-mono text-gray-900 dark:text-white"
                    />
                  </label>
                  <label className="font-semibold text-textMuted">
                    단위
                    <select
                      value={unitOption.key}
                      onChange={(e) => setPendingCameraScan((prev) => (prev ? { ...prev, unitKey: e.target.value as UnitKey } : prev))}
                      className="mt-1 w-full rounded-xl border border-gray-200 dark:border-gray-700 bg-gray-50 dark:bg-gray-800 px-3 py-2 text-sm text-gray-900 dark:text-white"
                    >
                      {options.map((opt) => (
                        <option key={opt.key} value={opt.key}>
                          {opt.key === 'base' ? opt.name : `${opt.name} (${formatQty(opt.multiplier)}${pendingCameraScan.item.unit})`}
                        </option>
                      ))}
                    </select>
                  </label>
                </div>

                {isInsufficient && (
                  <p className="text-xs font-semibold text-red-700 bg-red-50 border border-red-200 rounded-xl px-3 py-2">
                    현재 재고({formatQty(pendingCameraScan.item.current)} {pendingCameraScan.item.unit})보다 많이 출고할 수 없습니다.
                  </p>
                )}
              </div>

              <div className="flex justify-end gap-2 pt-2 border-t border-gray-100 dark:border-gray-800">
                <button
                  type="button"
                  onClick={dismissPendingCameraScan}
                  disabled={confirmingCameraScan}
                  className="px-4 py-2.5 rounded-xl border border-gray-200 dark:border-gray-700 text-xs font-semibold text-gray-700 dark:text-gray-200 hover:bg-gray-50 dark:hover:bg-gray-800 disabled:opacity-50"
                >
                  취소 (품목만 선택)
                </button>
                <button
                  type="button"
                  onClick={() => void confirmPendingCameraScan()}
                  disabled={confirmingCameraScan || baseDelta <= 0 || isInsufficient}
                  className={`px-5 py-2.5 rounded-xl text-xs font-bold text-white disabled:opacity-50 transition-all ${
                    pendingCameraScan.direction === 'inbound'
                      ? 'bg-emerald-600 hover:bg-emerald-700'
                      : 'bg-red-600 hover:bg-red-700'
                  }`}
                >
                  {confirmingCameraScan
                    ? '처리 중...'
                    : pendingCameraScan.direction === 'inbound'
                    ? '입고 처리 확정'
                    : '출고 처리 확정'}
                </button>
              </div>
            </div>
          </div>
        );
      })()}
    </div>
  );
}
