import React, { useEffect, useRef, useState } from 'react';
import { AppState, Button, Pressable, SafeAreaView, ScrollView, Share, StyleSheet, Text, View } from 'react-native';
import { WebView } from 'react-native-webview';
import Slider from '@react-native-community/slider';
import { StatusBar } from 'expo-status-bar';
const autopage = require('./src/autopage');
const ocrAutoSave = require('./src/ocrAutoSave');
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
  // OCRは既定オフ。オンのときだけ、ページ送り後に自動で撮影・保存する。
  const [ocrEnabled, setOcrEnabled] = useState(false);
  const [ocrBusy, setOcrBusy] = useState(false);
  const [ocrText, setOcrText] = useState('');
  const [ocrCount, setOcrCount] = useState(0);
  const [ocrDelay, setOcrDelay] = useState(ocrAutoSave.DEFAULT_DELAY_SECONDS);
  const [ocrStatus, setOcrStatus] = useState('');
  const [ocrFilePath, setOcrFilePath] = useState('');
  const ocrEnabledRef = useRef(false);
  ocrEnabledRef.current = ocrEnabled;
  const ocrDelayRef = useRef(ocrDelay);
  ocrDelayRef.current = ocrDelay;
  const ocrBusyRef = useRef(false);
  const ocrCountRef = useRef(0);
  const lastOcrTextRef = useRef('');
  const ocrTimerRef = useRef(null);
  // 開始したら設定UIを隠す。下端タップで一時表示し、5秒で自動で隠れる。
  const [controlsVisible, setControlsVisible] = useState(true);
  const controlsVisibleRef = useRef(true);
  controlsVisibleRef.current = controlsVisible;
  const hideTimerRef = useRef(null);
  const showControlsTemporarily = () => {
    setControlsVisible(true);
    if (hideTimerRef.current) clearTimeout(hideTimerRef.current);
    hideTimerRef.current = setTimeout(() => {
      hideTimerRef.current = null;
      if (stateRef.current.status === 'running') setControlsVisible(false);
    }, 5000);
  };

  // 現在ページをOCRし、重複でなければテキストファイルへ追記保存する。
  // showResult=true（手動テスト）のときだけ結果を画面に出す。自動実行時は
  // 次の撮影に写り込まないようオーバーレイを出さない。
  const captureAndSaveOcr = async (showResult) => {
    if (!KindleOcr || ocrBusyRef.current) return;
    ocrBusyRef.current = true;
    setOcrBusy(true);
    try {
      const text = await KindleOcr.recognizeCurrentPage();
      const decision = ocrAutoSave.shouldSave(text, lastOcrTextRef.current);
      if (!decision.save) {
        setOcrStatus(decision.reason === 'empty' ? 'OCR: 空のため未保存' : 'OCR: 同じページのため未保存');
        if (showResult) setOcrText(text || '（テキストが検出されませんでした）');
        return;
      }
      const n = ocrCountRef.current + 1;
      const entry = ocrAutoSave.formatEntry(n, new Date().toISOString(), text);
      const path = await KindleOcr.appendText(entry);
      ocrCountRef.current = n;
      lastOcrTextRef.current = text;
      setOcrCount(n);
      if (path) setOcrFilePath(path);
      setOcrStatus('OCR: 保存しました（' + n + '件目）');
      if (showResult) setOcrText(text);
    } catch (e) {
      const message = 'OCRエラー: ' + (e && e.message ? e.message : String(e));
      setOcrStatus(message);
      if (showResult) setOcrText(message);
    } finally {
      ocrBusyRef.current = false;
      setOcrBusy(false);
    }
  };
  const runOcrTest = () => {
    setControlsVisible(false);
    setTimeout(() => { captureAndSaveOcr(true); setControlsVisible(true); }, 600);
  };

  // ページ送りの後、画面が落ち着くまで待ってから撮影する。
  const scheduleOcrAfterTurn = () => {
    if (!ocrEnabledRef.current || !KindleOcr) return;
    if (ocrTimerRef.current) clearTimeout(ocrTimerRef.current);
    ocrTimerRef.current = setTimeout(() => {
      ocrTimerRef.current = null;
      if (!ocrEnabledRef.current) return;
      if (controlsVisibleRef.current) { scheduleOcrAfterTurn(); return; }
      captureAndSaveOcr(false);
    }, ocrAutoSave.clampDelaySeconds(ocrDelayRef.current) * 1000);
  };

  const toggleOcr = () => {
    setOcrEnabled((v) => {
      if (v && ocrTimerRef.current) {
        clearTimeout(ocrTimerRef.current);
        ocrTimerRef.current = null;
      }
      return !v;
    });
  };

  // 保存したテキストファイルを共有シートで取り出す。
  const shareOcrFile = async () => {
    try {
      if (ocrFilePath) {
        await Share.share({ url: 'file://' + ocrFilePath });
      } else if (lastOcrTextRef.current) {
        await Share.share({ message: lastOcrTextRef.current });
      }
    } catch (e) {
      setOcrStatus('共有エラー: ' + (e && e.message ? e.message : String(e)));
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
        scheduleOcrAfterTurn();
      }
    }, 500);
    const sub = AppState.addEventListener('change', (next) => {
      setState((s) => autopage.onAppStateChange(s, next, true));
    });
    return () => { clearInterval(timer); sub.remove(); if (ocrTimerRef.current) clearTimeout(ocrTimerRef.current); if (hideTimerRef.current) clearTimeout(hideTimerRef.current); };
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
      <StatusBar style="auto" hidden={!controlsVisible} />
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
      {controlsVisible ? (
      <View style={styles.controls}>
        <View style={styles.controlsRow}>
          <Button
            title={running ? '停止' : '自動送り開始'}
            onPress={() => {
              if (running) { setState((s) => autopage.stop(s)); setControlsVisible(true); }
              else { setState((s) => autopage.start(s)); setControlsVisible(false); }
            }}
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
            onPress={toggleOcr}
          />
          <Button
            title={ocrBusy ? 'OCR中…' : 'OCRテスト'}
            disabled={!ocrEnabled || ocrBusy || !KindleOcr}
            onPress={runOcrTest}
          />
          <Text style={styles.label}>保存{ocrCount}件</Text>
        </View>
        <View style={styles.controlsRow}>
          <Text style={styles.label}>OCR待ち{ocrDelay}秒</Text>
          <Button
            title="−"
            disabled={ocrDelay <= ocrAutoSave.MIN_DELAY_SECONDS}
            onPress={() => setOcrDelay((v) => ocrAutoSave.clampDelaySeconds(v - 0.5))}
          />
          <Button
            title="＋"
            disabled={ocrDelay >= ocrAutoSave.MAX_DELAY_SECONDS}
            onPress={() => setOcrDelay((v) => ocrAutoSave.clampDelaySeconds(v + 0.5))}
          />
          <Button
            title="OCRファイルを共有"
            disabled={!ocrFilePath && !ocrCount}
            onPress={shareOcrFile}
          />
        </View>
        {ocrStatus ? <Text style={styles.ocrStatus}>{ocrStatus}</Text> : null}
        <Slider
          style={styles.slider}
          minimumValue={ocrEnabled ? ocrDelay + 3 : 0.5}
          maximumValue={120}
          step={0.5}
          value={state.interval}
          onValueChange={(v) => setState((s) => autopage.setIntervalSeconds(s, v))}
        />
      </View>
      ) : (
        <Pressable style={styles.tapStrip} onPress={showControlsTemporarily} />
      )}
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
  tapStrip: { height: 28, backgroundColor: 'transparent' },
  controlsRow: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', minHeight: 44 },
  slider: { width: '100%', height: 44 },
  label: { textAlign: 'right', fontSize: 14 },
  ocrStatus: { fontSize: 12, color: '#555', paddingVertical: 2 },
  ocrOverlay: { position: 'absolute', left: 16, right: 16, top: 80, bottom: 160, backgroundColor: '#fff', borderWidth: 1, borderColor: '#999', borderRadius: 8, padding: 12 },
  ocrScroll: { flex: 1 },
  ocrResult: { fontSize: 15, lineHeight: 22 },
  diagButtons: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', paddingHorizontal: 8, gap: 4 },
  logArea: { maxHeight: 140, paddingHorizontal: 12, paddingVertical: 6, backgroundColor: '#111' },
  logText: { color: '#ddd', fontSize: 11 },
});
