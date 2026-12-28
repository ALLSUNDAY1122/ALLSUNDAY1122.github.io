import React, { useEffect, useRef, useState } from 'react';
import { AppState, Button, Pressable, SafeAreaView, ScrollView, StyleSheet, Text, View } from 'react-native';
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
// 本文両端の文字欠け対策: ページ全体を少し縮小して描画させる
const ZOOM_SCRIPT = `(function(){try{var m=document.querySelector('meta[name=viewport]');if(!m){m=document.createElement('meta');m.name='viewport';document.head.appendChild(m);}m.setAttribute('content','width=device-width, initial-scale=1.0, maximum-scale=1.0, user-scalable=no');document.documentElement.style.zoom='1';var css='html,body{margin:0!important;padding:0!important;width:100%!important;}[id*="pageTurn" i],[class*="pageTurn" i],[aria-label*="Next page" i],[aria-label*="Previous page" i]{display:none!important;opacity:0!important;width:0!important;min-width:0!important;pointer-events:none!important;}';var apply=function(){var st=document.getElementById('kindle-autopage-style');if(!st){st=document.createElement('style');st.id='kindle-autopage-style';document.head.appendChild(st);}if(st.textContent!==css)st.textContent=css;};apply();if(!window.__kindleAutoPageStyleTimer){window.__kindleAutoPageStyleTimer=setInterval(apply,2000);}}catch(e){}return true;})(); true;`;

export default function App() {
  const webViewRef = useRef(null);
  const [state, setState] = useState(() => autopage.createState(20));
  // 初期値は左送り（日本語縦書きの次ページ方向）
  const [direction, setDirection] = useState('left');
  const [logs, setLogs] = useState([]);
  const [controlsVisible, setControlsVisible] = useState(true);
  const hideTimerRef = useRef(null);
  const scheduleHide = () => {
    if (hideTimerRef.current) clearTimeout(hideTimerRef.current);
    hideTimerRef.current = setTimeout(() => setControlsVisible(false), 5000);
  };
  const showControls = () => { setControlsVisible(true); scheduleHide(); };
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
      {controlsVisible ? (
      <View style={styles.controls}>
        <View style={styles.controlsRow}>
          <Button
            title={running ? '停止' : '自動送り開始'}
            onPress={() => {
              if (running) {
                setState((s) => autopage.stop(s));
                if (hideTimerRef.current) clearTimeout(hideTimerRef.current);
                setControlsVisible(true);
              } else {
                setState((s) => autopage.start(s));
                setControlsVisible(false);
              }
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
        <Slider
          style={styles.slider}
          minimumValue={0.5}
          maximumValue={120}
          step={0.5}
          value={state.interval}
          onValueChange={(v) => setState((s) => autopage.setIntervalSeconds(s, v))}
        />
      </View>
      ) : (
        <Pressable style={styles.bottomTap} onPress={showControls} />
      )}
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  container: { flex: 1, backgroundColor: '#fff' },
  webviewWrap: { flex: 1, paddingHorizontal: 0, backgroundColor: '#fff' },
  webview: { flex: 1 },
  controls: { position: 'absolute', left: 0, right: 0, bottom: 0, paddingHorizontal: 28, paddingTop: 4, paddingBottom: 34, backgroundColor: '#fff' },
  controlsRow: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', minHeight: 44 },
  slider: { width: '100%', height: 44 },
  label: { textAlign: 'right', fontSize: 14 },
  bottomTap: { position: 'absolute', left: 0, right: 0, bottom: 0, height: 60 },
  diagButtons: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', paddingHorizontal: 8, gap: 4 },
  logArea: { maxHeight: 140, paddingHorizontal: 12, paddingVertical: 6, backgroundColor: '#111' },
  logText: { color: '#ddd', fontSize: 11 },
});
