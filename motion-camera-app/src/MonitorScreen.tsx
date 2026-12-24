import { useCallback, useEffect, useRef, useState } from 'react';
import {
  PanResponder,
  Pressable,
  ScrollView,
  StyleSheet,
  Switch,
  Text,
  View,
  type LayoutChangeEvent
} from 'react-native';

import {
  MotionCameraPreview,
  clearDetectionArea,
  getCameraPermissionStatus,
  getReport,
  getSettings,
  getSetupInfo,
  requestCameraPermission,
  setDetectionArea,
  setDetectionTuning,
  setSensitivity,
  startMonitoring,
  startPreview,
  stopMonitoring,
  type DetectionArea,
  type Sensitivity,
  type SessionReport,
  type SetupInfo
} from '../modules/motion-camera';
import { formatBytes, formatDateTime, formatDuration } from './format';

type Props = {
  monitoring: boolean;
  recording: boolean;
  detectionCount: number;
  lastDetectionAt: number | null;
  onReport: (report: SessionReport) => void;
};

const SENSITIVITIES: { value: Sensitivity; label: string }[] = [
  { value: 'low', label: '低' },
  { value: 'medium', label: '中' },
  { value: 'high', label: '高' }
];

const COMPARISON_INTERVALS: { value: number; label: string }[] = [
  { value: 0, label: '毎フレーム' },
  { value: 0.2, label: '0.2秒' },
  { value: 0.5, label: '0.5秒' },
  { value: 1, label: '1秒' },
  { value: 2, label: '2秒' }
];

const CONSECUTIVE_COUNTS = [1, 2, 3, 4, 5];

/** 映像は縦向き 9:16（720x1280）で表示される。 */
const VIDEO_ASPECT = 9 / 16;

type Rect = { x: number; y: number; width: number; height: number };

function videoRectIn(box: { width: number; height: number }): Rect {
  const boxAspect = box.width / box.height;
  if (boxAspect > VIDEO_ASPECT) {
    const width = box.height * VIDEO_ASPECT;
    return { x: (box.width - width) / 2, y: 0, width, height: box.height };
  }
  const height = box.width / VIDEO_ASPECT;
  return { x: 0, y: (box.height - height) / 2, width: box.width, height };
}

function luminanceLabel(mean: number): string {
  if (mean < 40) return '暗い（検知しにくい可能性）';
  if (mean < 90) return 'やや暗い';
  if (mean <= 200) return '適正';
  return '明るい（白飛び注意）';
}

export function MonitorScreen({
  monitoring,
  recording,
  detectionCount,
  lastDetectionAt,
  onReport
}: Props) {
  const [permission, setPermission] = useState<string>('unknown');
  const [sensitivity, setSensitivityState] = useState<Sensitivity>('medium');
  const [dimScreen, setDimScreen] = useState(true);
  const [startedAt, setStartedAt] = useState<number | null>(null);
  const [now, setNow] = useState(Date.now());
  const [stopping, setStopping] = useState(false);
  const [area, setArea] = useState<DetectionArea | null>(null);
  const [dragArea, setDragArea] = useState<DetectionArea | null>(null);
  const [boxSize, setBoxSize] = useState<{ width: number; height: number } | null>(null);
  const [setupInfo, setSetupInfo] = useState<SetupInfo | null>(null);
  const [comparisonIntervalSec, setComparisonIntervalSec] = useState(0);
  const [requiredConsecutiveCount, setRequiredConsecutiveCount] = useState(1);
  const [liveReport, setLiveReport] = useState<SessionReport | null>(null);
  const dragStart = useRef<{ x: number; y: number } | null>(null);

  // 初期化: 権限・保存済み設定（感度・エリア）の復元・監視中なら開始時刻の復元
  useEffect(() => {
    try {
      setPermission(getCameraPermissionStatus());
      const settings = getSettings();
      setSensitivityState(settings.sensitivity);
      setComparisonIntervalSec(settings.comparisonIntervalSec ?? 0);
      setRequiredConsecutiveCount(settings.requiredConsecutiveCount ?? 1);
      if (settings.hasArea) {
        setArea({
          x: settings.areaX ?? 0,
          y: settings.areaY ?? 0,
          width: settings.areaWidth ?? 1,
          height: settings.areaHeight ?? 1
        });
      }
      const report = getReport();
      if (report.monitoring && report.startedAt) {
        setStartedAt(report.startedAt);
      }
      startPreview();
    } catch {
      setPermission('unavailable');
    }
  }, []);

  useEffect(() => {
    if (!monitoring) return;
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, [monitoring]);

  // 設置テスト情報は監視していない間、1秒ごとに更新する
  useEffect(() => {
    if (monitoring || permission !== 'authorized') return;
    const update = () => {
      try {
        setSetupInfo(getSetupInfo());
      } catch {
        setSetupInfo(null);
      }
    };
    update();
    const timer = setInterval(update, 1000);
    return () => clearInterval(timer);
  }, [monitoring, permission]);

  // 検証用統計（検知スコア・録画開始・保存成否・最終フレーム・エラー履歴）を1秒ごとに更新
  useEffect(() => {
    if (permission !== 'authorized') return;
    const update = () => {
      try {
        setLiveReport(getReport());
      } catch {
        setLiveReport(null);
      }
    };
    update();
    const timer = setInterval(update, 1000);
    return () => clearInterval(timer);
  }, [permission]);

  const handleRequestPermission = useCallback(async () => {
    const granted = await requestCameraPermission();
    setPermission(granted ? 'authorized' : getCameraPermissionStatus());
    if (granted) startPreview();
  }, []);

  const handleStart = useCallback(() => {
    startMonitoring(sensitivity, dimScreen);
    setStartedAt(Date.now());
    setNow(Date.now());
  }, [sensitivity, dimScreen]);

  const handleStop = useCallback(async () => {
    setStopping(true);
    try {
      const report = await stopMonitoring();
      setStartedAt(null);
      onReport(report);
    } finally {
      setStopping(false);
    }
  }, [onReport]);

  const handleSensitivity = useCallback((value: Sensitivity) => {
    setSensitivityState(value);
    try {
      setSensitivity(value);
    } catch {
      // モジュール不在時は表示だけ更新
    }
  }, []);

  const handleTuning = useCallback(
    (intervalSec: number, consecutiveCount: number) => {
      setComparisonIntervalSec(intervalSec);
      setRequiredConsecutiveCount(consecutiveCount);
      try {
        setDetectionTuning(intervalSec, consecutiveCount);
      } catch {
        // モジュール不在時は表示だけ更新
      }
    },
    []
  );

  const handleClearArea = useCallback(() => {
    setArea(null);
    setDragArea(null);
    try {
      clearDetectionArea();
    } catch {
      // モジュール不在時は表示だけ更新
    }
  }, []);

  const onPreviewLayout = useCallback((event: LayoutChangeEvent) => {
    const { width, height } = event.nativeEvent.layout;
    setBoxSize({ width, height });
  }, []);

  // プレビュー上のドラッグで検知エリアを指定する（表示座標の正規化値で保存）
  const panResponder = useRef(
    PanResponder.create({
      onStartShouldSetPanResponder: () => true,
      onMoveShouldSetPanResponder: () => true,
      onPanResponderTerminationRequest: () => false,
      onPanResponderGrant: (event) => {
        dragStart.current = {
          x: event.nativeEvent.locationX,
          y: event.nativeEvent.locationY
        };
      },
      onPanResponderMove: (event) => {
        // サイズはレンダー時の値を参照できないため、ref 経由で最新値を使う
        const size = boxSizeRef.current;
        const start = dragStart.current;
        if (!size || !start) return;
        const rect = videoRectIn(size);
        const currentX = event.nativeEvent.locationX;
        const currentY = event.nativeEvent.locationY;
        const x0 = Math.min(start.x, currentX);
        const y0 = Math.min(start.y, currentY);
        const x1 = Math.max(start.x, currentX);
        const y1 = Math.max(start.y, currentY);
        setDragArea({
          x: clamp01((x0 - rect.x) / rect.width),
          y: clamp01((y0 - rect.y) / rect.height),
          width: clamp01((x1 - x0) / rect.width),
          height: clamp01((y1 - y0) / rect.height)
        });
      },
      onPanResponderRelease: () => {
        dragStart.current = null;
        setDragArea((current) => {
          if (current && current.width >= 0.05 && current.height >= 0.05) {
            setArea(current);
            try {
              setDetectionArea(current);
            } catch {
              // モジュール不在時は表示だけ更新
            }
          }
          return null;
        });
      }
    })
  ).current;
  const boxSizeRef = useRef(boxSize);
  boxSizeRef.current = boxSize;

  const shownArea = dragArea ?? area;
  const rect = boxSize ? videoRectIn(boxSize) : null;

  return (
    <ScrollView style={styles.scroll} contentContainerStyle={styles.container}>
      <View style={styles.previewBox} onLayout={onPreviewLayout}>
        {MotionCameraPreview ? (
          <MotionCameraPreview style={styles.preview} />
        ) : (
          <Text style={styles.previewFallback}>
            ネイティブモジュールがありません（Expo Goでは動作しません）
          </Text>
        )}
        {/* ドラッグ選択オーバーレイ */}
        <View style={styles.overlay} {...panResponder.panHandlers}>
          {shownArea && rect ? (
            <View
              style={[
                styles.areaRect,
                {
                  left: rect.x + shownArea.x * rect.width,
                  top: rect.y + shownArea.y * rect.height,
                  width: shownArea.width * rect.width,
                  height: shownArea.height * rect.height
                }
              ]}
            />
          ) : null}
        </View>
        {/* 記録中表示は常に出す（Guideline 2.5.14） */}
        <View style={styles.statusBanner} pointerEvents="none">
          <View
            style={[
              styles.statusDot,
              recording
                ? styles.dotRecording
                : monitoring
                  ? styles.dotMonitoring
                  : styles.dotIdle
            ]}
          />
          <Text style={styles.statusText}>
            {recording
              ? '録画中（動体検知）'
              : monitoring
                ? '監視中（動体検知待機）'
                : '停止中'}
          </Text>
          {monitoring && startedAt ? (
            <Text style={styles.statusSub}>
              稼働 {formatDuration((now - startedAt) / 1000)}
            </Text>
          ) : null}
        </View>
      </View>

      <View style={styles.row}>
        <Text style={styles.note}>
          {area
            ? '検知エリア指定中（枠内だけ検知）。ドラッグで変更できます。'
            : 'プレビューをドラッグすると検知エリアを指定できます（誤検知対策）。'}
        </Text>
        {area ? (
          <Pressable style={styles.smallButton} onPress={handleClearArea}>
            <Text style={styles.smallButtonText}>全画面に戻す</Text>
          </Pressable>
        ) : null}
      </View>

      {permission !== 'authorized' ? (
        <View style={styles.permissionBox}>
          <Text style={styles.note}>
            カメラ権限が必要です（現在の状態: {permission}）。
            映像は端末内にのみ保存され、外部へ送信されません。
          </Text>
          <Pressable style={styles.primaryButton} onPress={handleRequestPermission}>
            <Text style={styles.primaryButtonText}>カメラを許可する</Text>
          </Pressable>
        </View>
      ) : null}

      {!monitoring && permission === 'authorized' && setupInfo ? (
        <View style={styles.setupBox}>
          <Text style={styles.setupTitle}>設置テスト</Text>
          <Text style={styles.setupText}>
            明るさ: {Math.round(setupInfo.meanLuminance)} / 255（
            {luminanceLabel(setupInfo.meanLuminance)}）
          </Text>
          <Text style={styles.setupText}>
            空き容量: {formatBytes(setupInfo.freeBytes)}（保存使用{' '}
            {formatBytes(setupInfo.usedBytes)} / 上限 {formatBytes(setupInfo.limitBytes)}）
          </Text>
          <Text style={styles.setupText}>
            テスト検知: {setupInfo.testDetectionCount} 回
            {setupInfo.lastTestDetectionAt
              ? `（最終 ${formatDateTime(setupInfo.lastTestDetectionAt)}）`
              : '（カメラの前で手を振って反応するか確認してください）'}
          </Text>
        </View>
      ) : null}

      <View style={styles.row}>
        <Text style={styles.label}>感度</Text>
        <View style={styles.segmented}>
          {SENSITIVITIES.map((item) => (
            <Pressable
              key={item.value}
              style={[
                styles.segment,
                sensitivity === item.value && styles.segmentActive
              ]}
              onPress={() => handleSensitivity(item.value)}
            >
              <Text
                style={[
                  styles.segmentText,
                  sensitivity === item.value && styles.segmentTextActive
                ]}
              >
                {item.label}
              </Text>
            </Pressable>
          ))}
        </View>
      </View>

      <View style={styles.row}>
        <Text style={styles.label}>比較間隔</Text>
        <View style={styles.segmented}>
          {COMPARISON_INTERVALS.map((item) => (
            <Pressable
              key={item.value}
              style={[
                styles.segment,
                styles.segmentSmall,
                comparisonIntervalSec === item.value && styles.segmentActive
              ]}
              onPress={() => handleTuning(item.value, requiredConsecutiveCount)}
            >
              <Text
                style={[
                  styles.segmentText,
                  styles.segmentTextSmall,
                  comparisonIntervalSec === item.value && styles.segmentTextActive
                ]}
              >
                {item.label}
              </Text>
            </Pressable>
          ))}
        </View>
      </View>

      <View style={styles.row}>
        <Text style={styles.label}>連続判定回数</Text>
        <View style={styles.segmented}>
          {CONSECUTIVE_COUNTS.map((value) => (
            <Pressable
              key={value}
              style={[
                styles.segment,
                styles.segmentSmall,
                requiredConsecutiveCount === value && styles.segmentActive
              ]}
              onPress={() => handleTuning(comparisonIntervalSec, value)}
            >
              <Text
                style={[
                  styles.segmentText,
                  styles.segmentTextSmall,
                  requiredConsecutiveCount === value && styles.segmentTextActive
                ]}
              >
                {value}回
              </Text>
            </Pressable>
          ))}
        </View>
      </View>

      <View style={styles.row}>
        <Text style={styles.label}>監視中は画面を暗くする</Text>
        <Switch value={dimScreen} onValueChange={setDimScreen} disabled={monitoring} />
      </View>

      <View style={styles.setupBox}>
        <Text style={styles.setupTitle}>検証用統計</Text>
        <Text style={styles.setupText}>
          検知スコア: {((liveReport?.detectionScore ?? 0) * 100).toFixed(1)}%
          （変化セル割合）
        </Text>
        <Text style={styles.setupText}>
          検知 {liveReport?.detectionCount ?? detectionCount} 回 / 録画開始{' '}
          {liveReport?.recordingStartCount ?? 0} 回 / 保存成功{' '}
          {liveReport?.savedCount ?? 0} 件 / 保存失敗 {liveReport?.failedCount ?? 0} 件
        </Text>
        <Text style={styles.setupText}>
          最終検知 {lastDetectionAt ? formatDateTime(lastDetectionAt) : '-'}
        </Text>
        <Text style={styles.setupText}>
          最終フレーム受信{' '}
          {liveReport?.lastFrameAt ? formatDateTime(liveReport.lastFrameAt) : '-'}
        </Text>
        {(liveReport?.errorHistory ?? []).slice(-3).map((entry, index) => (
          <Text key={index} style={styles.errorText}>
            {formatDateTime(entry.timestamp)} {entry.reason}
          </Text>
        ))}
      </View>

      {monitoring ? (
        <Pressable
          style={[styles.stopButton, stopping && styles.disabled]}
          onPress={handleStop}
          disabled={stopping}
        >
          <Text style={styles.primaryButtonText}>
            {stopping ? '録画を確定しています…' : '監視を停止する'}
          </Text>
        </Pressable>
      ) : (
        <Pressable
          style={[styles.primaryButton, permission !== 'authorized' && styles.disabled]}
          onPress={handleStart}
          disabled={permission !== 'authorized'}
        >
          <Text style={styles.primaryButtonText}>監視を開始する</Text>
        </Pressable>
      )}

      <Text style={styles.note}>
        検知すると、検知前5秒＋検知後15秒の動画を端末内に保存します。
        画面ロック中・バックグラウンドでは監視できません。この画面を開いたまま置いてください。
      </Text>
    </ScrollView>
  );
}

function clamp01(value: number): number {
  return Math.min(1, Math.max(0, value));
}

const styles = StyleSheet.create({
  scroll: { flex: 1 },
  container: { padding: 16, gap: 14 },
  previewBox: {
    aspectRatio: 3 / 4,
    backgroundColor: '#000',
    borderRadius: 12,
    overflow: 'hidden',
    justifyContent: 'center'
  },
  preview: { flex: 1 },
  previewFallback: { color: '#fff', textAlign: 'center', padding: 16 },
  overlay: {
    position: 'absolute',
    top: 0,
    left: 0,
    right: 0,
    bottom: 0
  },
  areaRect: {
    position: 'absolute',
    borderWidth: 2,
    borderColor: '#38bdf8',
    backgroundColor: 'rgba(56,189,248,0.15)'
  },
  statusBanner: {
    position: 'absolute',
    top: 0,
    left: 0,
    right: 0,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    paddingHorizontal: 12,
    paddingVertical: 10,
    backgroundColor: 'rgba(0,0,0,0.65)'
  },
  statusDot: { width: 12, height: 12, borderRadius: 6 },
  dotRecording: { backgroundColor: '#ef4444' },
  dotMonitoring: { backgroundColor: '#22c55e' },
  dotIdle: { backgroundColor: '#9ca3af' },
  statusText: { color: '#fff', fontSize: 16, fontWeight: '700' },
  statusSub: { color: '#d1d5db', fontSize: 13, marginLeft: 'auto' },
  permissionBox: { gap: 10 },
  setupBox: {
    backgroundColor: '#111827',
    borderRadius: 12,
    padding: 14,
    gap: 6
  },
  setupTitle: { color: '#f3f4f6', fontSize: 15, fontWeight: '700' },
  setupText: { color: '#d1d5db', fontSize: 14, lineHeight: 20 },
  row: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 12
  },
  label: { color: '#e5e7eb', fontSize: 15 },
  segmented: { flexDirection: 'row', borderRadius: 8, overflow: 'hidden' },
  segment: { paddingHorizontal: 20, paddingVertical: 8, backgroundColor: '#1f2937' },
  segmentActive: { backgroundColor: '#0284c7' },
  segmentText: { color: '#9ca3af', fontSize: 15 },
  segmentTextActive: { color: '#fff', fontWeight: '700' },
  segmentSmall: { paddingHorizontal: 10 },
  segmentTextSmall: { fontSize: 13 },
  errorText: { color: '#fbbf24', fontSize: 13, lineHeight: 19 },
  smallButton: {
    backgroundColor: '#1f2937',
    borderRadius: 8,
    paddingHorizontal: 12,
    paddingVertical: 8
  },
  smallButtonText: { color: '#e5e7eb', fontSize: 13, fontWeight: '600' },
  statsRow: { flexDirection: 'row', justifyContent: 'space-between' },
  stat: { color: '#d1d5db', fontSize: 14 },
  primaryButton: {
    backgroundColor: '#0284c7',
    borderRadius: 10,
    paddingVertical: 14,
    alignItems: 'center'
  },
  stopButton: {
    backgroundColor: '#b91c1c',
    borderRadius: 10,
    paddingVertical: 14,
    alignItems: 'center'
  },
  primaryButtonText: { color: '#fff', fontSize: 16, fontWeight: '700' },
  disabled: { opacity: 0.4 },
  note: { color: '#9ca3af', fontSize: 13, lineHeight: 19, flexShrink: 1 }
});
