import React, { useEffect, useRef, useState } from 'react';
import { AppState, Button, SafeAreaView, ScrollView, StyleSheet, Text, View } from 'react-native';
import { WebView } from 'react-native-webview';
import Slider from '@react-native-community/slider';
import { StatusBar } from 'expo-status-bar';
const autopage = require('./src/autopage');
let KindleOcr = null;
try { KindleOcr = require('./modules/kindle-ocr'); } catch (e) { KindleOcr = null; }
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
// 本文両端の文字欠け対策: ページ全体を少し縮小して描画させる
const ZOOM_SCRIPT = `(function(){try{var m=document.querySelector('meta[name=viewport]');if(!m){m=document.createElement('meta');m.name='viewport';document.head.appendChild(m);}m.setAttribute('content','width=device-width, initial-scale=1.0, maximum-scale=1.0, user-scalable=no');document.documentElement.style.zoom='1';var st=document.createElement('style');st.textContent='html,body{margin:0!important;padding:0!important;width:100%!important;}[id*="pageTurn" i],[class*="pageTurn" i]{opacity:0!important;width:24px!important;min-width:24px!important;}';document.head.appendChild(st);}catch(e){}return true;})(); true;`;

export default function App() {
  const webViewRef = useRef(null);
  const [state, setState] = useState(() => autopage.createState(20));
  // 初期値は左送り（日本語縦書きの次ページ方向）
  const [direction, setDirection] = useState('left');
  const [logs, setLogs] = useState([]);
  const [ocrEnabled, setOcrEnabled] = useState(false);
  const [ocrBusy, setOcrBusy] = useState(false);
  const [ocrText, setOcrText] = useState('');
  const [ocrCount, setOcrCount] = useState(0);
  const runOcrTest = async () => {
    if (!KindleOcr || ocrBusy) return;
    setOcrBusy(true);
    try {
      const text = await KindleOcr.recognizeCurrentPage();
      const n = ocrCount + 1;
      await KindleOcr.appendText('--- OCR ' + n + ' ' + new Date().toISOString() + ' ---\n' + text);
      setOcrCount(n);
      setOcrText(text);
    } catch (e) {
      setOcrText('OCRエラー: ' + (e && e.message ? e.message : String(e)));
    } finally {
      setOcrBusy(false);
    }
  };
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
    <SafeAreaView style={styles.container}>
      <StatusBar style="auto" />
      <View style={styles.webviewWrap}>
      <WebView
        ref={webViewRef}
        source={{ uri: KINDLE_URL }}
        style={styles.webview}
        sharedCookiesEnabled
        thirdPartyCookiesEnabled
        javaScriptEnabled
        domStorageEnabled
        injectedJavaScript={DIAGNOSTIC_SCRIPT + ZOOM_SCRIPT}
        injectedJavaScriptForMainFrameOnly={false}
        onMessage={onMessage}
      />
      </View>
      <View style={styles.controls}>
        <View style={styles.controlsRow}>
          <Button
            title={running ? '停止' : '自動送り開始'}
            onPress={() => { setState((s) => (running ? autopage.stop(s) : autopage.start(s))); }}
          />
          <Button
            title={direction === 'left' ? '左送り（縦書き）' : '右送り（横書き）'}
            onPress={() => setDirection((d) => (d === 'left' ? 'right' : 'left'))}
          />
          <Text style={styles.label}>
            {state.interval}秒 / 残り{state.remaining}秒
            {state.status === 'paused' ? '（一時停止中）' : ''}
          </Text>
        </View>
        <View style={styles.controlsRow}>
          <Button
            title={ocrEnabled ? 'OCR: ON' : 'OCR: OFF'}
            onPress={() => setOcrEnabled((v) => !v)}
          />
          <Button
            title={ocrBusy ? 'OCR中…' : 'OCRテスト'}
            disabled={!ocrEnabled || ocrBusy || !KindleOcr}
            onPress={runOcrTest}
          />
          <Text style={styles.label}>保存{ocrCount}件</Text>
        </View>
        <Slider
          style={styles.slider}
          minimumValue={0.5}
          maximumValue={120}
          step={0.5}
          value={state.interval}
          onValueChange={(v) => setState((s) => autopage.setIntervalSeconds(s, v))}
        />
      </View>
      {ocrText ? (
        <View style={styles.ocrOverlay}>
          <ScrollView style={styles.ocrScroll}>
            <Text style={styles.ocrResult}>{ocrText}</Text>
          </ScrollView>
          <Button title="閉じる" onPress={() => setOcrText('')} />
        </View>
      ) : null}
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  container: { flex: 1, backgroundColor: '#fff' },
  webviewWrap: { flex: 1, paddingHorizontal: 0, backgroundColor: '#fff' },
  webview: { flex: 1 },
  controls: { paddingHorizontal: 28, paddingTop: 4, paddingBottom: 8 },
  controlsRow: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', minHeight: 44 },
  slider: { width: '100%', height: 44 },
  label: { textAlign: 'right', fontSize: 14 },
  ocrOverlay: { position: 'absolute', left: 16, right: 16, top: 80, bottom: 160, backgroundColor: '#fff', borderWidth: 1, borderColor: '#999', borderRadius: 8, padding: 12 },
  ocrScroll: { flex: 1 },
  ocrResult: { fontSize: 15, lineHeight: 22 },
  diagButtons: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', paddingHorizontal: 8, gap: 4 },
  logArea: { maxHeight: 140, paddingHorizontal: 12, paddingVertical: 6, backgroundColor: '#111' },
  logText: { color: '#ddd', fontSize: 11 },
});
