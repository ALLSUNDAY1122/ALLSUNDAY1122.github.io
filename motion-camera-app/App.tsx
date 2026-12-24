import { useEffect, useState } from 'react';
import { Pressable, StyleSheet, Text, View } from 'react-native';
import { SafeAreaProvider, SafeAreaView } from 'react-native-safe-area-context';
import { StatusBar } from 'expo-status-bar';

import {
  addClipFailedListener,
  addClipSavedListener,
  addInterruptionListener,
  addMotionListener,
  addStateListener,
  getReport,
  isMotionCameraAvailable,
  type SessionReport
} from './modules/motion-camera';
import { EventsScreen } from './src/EventsScreen';
import { MonitorScreen } from './src/MonitorScreen';
import { ReportScreen } from './src/ReportScreen';
import { formatDateTime } from './src/format';

type Tab = 'monitor' | 'events' | 'report';

export default function App() {
  const [tab, setTab] = useState<Tab>('monitor');
  const [monitoring, setMonitoring] = useState(false);
  const [recording, setRecording] = useState(false);
  const [detectionCount, setDetectionCount] = useState(0);
  const [lastDetectionAt, setLastDetectionAt] = useState<number | null>(null);
  const [report, setReport] = useState<SessionReport | null>(null);
  const [notices, setNotices] = useState<string[]>([]);
  const [clipsRefreshKey, setClipsRefreshKey] = useState(0);

  useEffect(() => {
    if (!isMotionCameraAvailable) return;
    try {
      // 前回の異常終了や監視中状態を起動直後からレポートに反映する
      const initial = getReport();
      if (initial.previousAbnormalTermination || initial.monitoring) {
        setReport(initial);
      }
      setMonitoring(initial.monitoring);
      setRecording(initial.recording);
      setDetectionCount(initial.detectionCount);
    } catch {
      // モジュール不在時は無視
    }
    const subscriptions = [
      addStateListener((event) => {
        setMonitoring(event.monitoring);
        setRecording(event.recording);
        setDetectionCount(event.detectionCount);
      }),
      addMotionListener((event) => {
        setLastDetectionAt(event.timestamp);
        setDetectionCount(event.detectionCount);
      }),
      addClipSavedListener((clip) => {
        setClipsRefreshKey((key) => key + 1);
        setNotices((prev) =>
          [`${formatDateTime(clip.createdAt)} クリップ保存`, ...prev].slice(0, 50)
        );
      }),
      addClipFailedListener((event) => {
        setNotices((prev) =>
          [`${formatDateTime(event.timestamp)} 保存失敗: ${event.reason}`, ...prev].slice(0, 50)
        );
      }),
      addInterruptionListener((event) => {
        setNotices((prev) =>
          [`${formatDateTime(event.timestamp)} ${event.reason}`, ...prev].slice(0, 50)
        );
      })
    ];
    return () => subscriptions.forEach((subscription) => subscription.remove());
  }, []);

  return (
    <SafeAreaProvider>
      <SafeAreaView style={styles.container}>
        <StatusBar style="light" />
        <Text style={styles.title}>
          動体検知カメラ{monitoring ? (recording ? ' ●録画中' : ' ●監視中') : ''}
        </Text>
        <View style={styles.body}>
          {tab === 'monitor' ? (
            <MonitorScreen
              monitoring={monitoring}
              recording={recording}
              detectionCount={detectionCount}
              lastDetectionAt={lastDetectionAt}
              onReport={setReport}
            />
          ) : tab === 'events' ? (
            <EventsScreen refreshKey={clipsRefreshKey} />
          ) : (
            <ReportScreen report={report} notices={notices} />
          )}
        </View>
        <View style={styles.tabBar}>
          <TabButton
            label="監視"
            active={tab === 'monitor'}
            onPress={() => setTab('monitor')}
          />
          <TabButton
            label="イベント"
            active={tab === 'events'}
            onPress={() => setTab('events')}
          />
          <TabButton
            label="レポート"
            active={tab === 'report'}
            onPress={() => setTab('report')}
          />
        </View>
      </SafeAreaView>
    </SafeAreaProvider>
  );
}

function TabButton({
  label,
  active,
  onPress
}: {
  label: string;
  active: boolean;
  onPress: () => void;
}) {
  return (
    <Pressable style={styles.tabButton} onPress={onPress}>
      <Text style={[styles.tabLabel, active && styles.tabLabelActive]}>{label}</Text>
    </Pressable>
  );
}

const styles = StyleSheet.create({
  container: { flex: 1, backgroundColor: '#030712' },
  title: {
    color: '#f3f4f6',
    fontSize: 20,
    fontWeight: '800',
    paddingHorizontal: 16,
    paddingTop: 8
  },
  body: { flex: 1 },
  tabBar: {
    flexDirection: 'row',
    borderTopWidth: StyleSheet.hairlineWidth,
    borderTopColor: '#1f2937'
  },
  tabButton: { flex: 1, paddingVertical: 14, alignItems: 'center' },
  tabLabel: { color: '#6b7280', fontSize: 15 },
  tabLabelActive: { color: '#38bdf8', fontWeight: '700' }
});
