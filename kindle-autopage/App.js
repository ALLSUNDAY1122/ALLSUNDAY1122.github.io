import React, { useEffect, useRef, useState } from 'react';
import { AppState, Button, ScrollView, StyleSheet, Text, View } from 'react-native';
import { WebView } from 'react-native-webview';
import Slider from '@react-native-community/slider';
import { StatusBar } from 'expo-status-bar';
const autopage = require('./src/autopage');
const { buildNextPageScript } = require('./src/nextPageScript');
const {
  buildDiagnosticScript,
  buildSingleMethodScript,
  buildPingScript,
  buildHitTestScript,
  formatDiagnosticMessage,
  appendLog,
} = require('./src/diagnostics');

const KINDLE_URL = 'https://read.amazon.co.jp';
const DIAGNOSTIC_SCRIPT = buildDiagnosticScript();
const RESCAN_SCRIPT = 'window.__kindleDiagScan && window.__kindleDiagScan(); true;';

export default function App() {
  const webViewRef = useRef(null);
  const [state, setState] = useState(() => autopage.createState(20));
  // 初期値は左送り（日本語縦書きの次ページ方向）
  const [direction, setDirection] = useState('left');
  const [logs, setLogs] = useState([]);
  const [settingsOpen, setSettingsOpen] = useState(true);
  const [logOpen, setLogOpen] = useState(false);
  const stateRef = useRef(state);
  stateRef.current = state;
  const directionRef = useRef(direction);
  directionRef.current = direction;

  useEffect(() => {
    const timer = setInterval(() => {
      const result = autopage.tick(stateRef.current);
      setState(result.state);
      if (result.shouldTurnPage && webViewRef.current) {
        webViewRef.current.injectJavaScript(buildNextPageScript(directionRef.current));
      }
    }, 500);
    const sub = AppState.addEventListener('change', (next) => {
      setState((s) => autopage.onAppStateChange(s, next, true));
    });
    return () => { clearInterval(timer); sub.remove(); };
  }, []);

  const requestSeqRef = useRef(0);
  const addLog = (line) => setLogs((prev) => appendLog(prev, line, 100));
  // 成功判定の分離: INJECT_REQUESTはRN側で記録し、JS_EXECUTED／
  // EVENT_DISPATCHEDは注入先からpostMessageで返る。PING受信時刻も記録する。
  const inject = (action, script, requestId) => {
    const requestedAt = Date.now();
    addLog(`[INJECT_REQUEST] action=${action}${requestId ? ' id=' + requestId : ''} reqTs=${requestedAt}`);
    if (webViewRef.current) webViewRef.current.injectJavaScript(script);
  };
  const injectPing = () => {
    const id = 'ping-' + (++requestSeqRef.current);
    inject('ping', buildPingScript(id), id);
  };
  const injectHitTest = () => {
    const id = 'hittest-' + (++requestSeqRef.current);
    inject('hittest', buildHitTestScript(id), id);
  };
  const onMessage = (event) => {
    const receivedAt = Date.now();
    const line = formatDiagnosticMessage(event.nativeEvent.data, receivedAt);
    addLog(line);
  };

  const running = state.status === 'running';
  return (
    <View style={styles.container}>
      <StatusBar style="auto" />
      <WebView
        ref={webViewRef}
        source={{ uri: KINDLE_URL }}
        style={styles.webview}
        sharedCookiesEnabled
        thirdPartyCookiesEnabled
        javaScriptEnabled
        domStorageEnabled
        injectedJavaScript={DIAGNOSTIC_SCRIPT}
        injectedJavaScriptForMainFrameOnly={false}
        onMessage={onMessage}
      />
      <View style={styles.controls}>
        <Button
          title={running ? '停止' : '自動送り開始'}
          onPress={() => { if (!running) setSettingsOpen(false); setState((s) => (running ? autopage.stop(s) : autopage.start(s))); }}
        />
        <Button
          title={direction === 'left' ? '左送り（縦書き）' : '右送り（横書き）'}
          onPress={() => setDirection((d) => (d === 'left' ? 'right' : 'left'))}
        />
        <Slider
          style={styles.slider}
          minimumValue={0.5}
          maximumValue={120}
          step={0.5}
          value={state.interval}
          onValueChange={(v) => setState((s) => autopage.setIntervalSeconds(s, v))}
        />
        <Text style={styles.label}>
          {state.interval}秒 / 残り{state.remaining}秒
          {state.status === 'paused' ? '（一時停止中）' : ''}
        </Text>
        <Button title={settingsOpen ? '設定を閉じる' : '設定'} onPress={() => setSettingsOpen((o) => !o)} />
      </View>
      {settingsOpen && (<>
      <View style={styles.diagButtons}>
        <Button title="JS疎通" onPress={injectPing} />
        <Button title="ヒットテスト" onPress={injectHitTest} />
        <Button title="左要素のみ" onPress={() => inject('single:left-element', buildSingleMethodScript('left-element'))} />
        <Button title="ArrowLeftのみ" onPress={() => inject('single:arrow-left', buildSingleMethodScript('arrow-left'))} />
        <Button title="左端のみ" onPress={() => inject('single:left-edge', buildSingleMethodScript('left-edge'))} />
        <Button title="診断再走査" onPress={() => inject('rescan', RESCAN_SCRIPT)} />
        <Button title="ログ消去" onPress={() => setLogs([])} />
        <Button title={logOpen ? 'ログを隠す' : 'ログ表示'} onPress={() => setLogOpen((o) => !o)} />
      </View>
      {logOpen && (
      <ScrollView style={styles.logArea}>
        <Text selectable style={styles.logText}>
          {logs.length ? logs.join('\n') : '診断ログ（手動タップでイベントが記録されます）'}
        </Text>
      </ScrollView>
      )}
      </>)}
    </View>
  );
}

const styles = StyleSheet.create({
  container: { flex: 1 },
  webview: { flex: 1 },
  controls: { flexDirection: 'row', alignItems: 'center', padding: 12, gap: 8 },
  slider: { flex: 1 },
  label: { minWidth: 120, textAlign: 'right' },
  diagButtons: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', paddingHorizontal: 8, gap: 4 },
  logArea: { maxHeight: 140, paddingHorizontal: 12, paddingVertical: 6, backgroundColor: '#111' },
  logText: { color: '#ddd', fontSize: 11 },
});
