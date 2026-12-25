import React, { useEffect, useRef, useState } from 'react';
import { AppState, Button, StyleSheet, Text, View } from 'react-native';
import { WebView } from 'react-native-webview';
import Slider from '@react-native-community/slider';
import { StatusBar } from 'expo-status-bar';
const autopage = require('./src/autopage');
const { buildNextPageScript } = require('./src/nextPageScript');

const KINDLE_URL = 'https://read.amazon.co.jp';

export default function App() {
  const webViewRef = useRef(null);
  const [state, setState] = useState(() => autopage.createState(20));
  const stateRef = useRef(state);
  stateRef.current = state;

  useEffect(() => {
    const timer = setInterval(() => {
      const result = autopage.tick(stateRef.current);
      setState(result.state);
      if (result.shouldTurnPage && webViewRef.current) {
        webViewRef.current.injectJavaScript(buildNextPageScript());
      }
    }, 1000);
    const sub = AppState.addEventListener('change', (next) => {
      setState((s) => autopage.onAppStateChange(s, next, true));
    });
    return () => { clearInterval(timer); sub.remove(); };
  }, []);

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
      />
      <View style={styles.controls}>
        <Button
          title={running ? '停止' : '自動送り開始'}
          onPress={() => setState((s) => (running ? autopage.stop(s) : autopage.start(s)))}
        />
        <Slider
          style={styles.slider}
          minimumValue={5}
          maximumValue={120}
          step={1}
          value={state.interval}
          onValueChange={(v) => setState((s) => autopage.setIntervalSeconds(s, v))}
        />
        <Text style={styles.label}>
          {state.interval}秒 / 残り{state.remaining}秒
          {state.status === 'paused' ? '（一時停止中）' : ''}
        </Text>
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  container: { flex: 1 },
  webview: { flex: 1 },
  controls: { flexDirection: 'row', alignItems: 'center', padding: 12, gap: 8 },
  slider: { flex: 1 },
  label: { minWidth: 120, textAlign: 'right' },
});
