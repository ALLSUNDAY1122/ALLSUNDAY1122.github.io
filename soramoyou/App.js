import React, { useEffect, useRef, useState } from 'react';
import {
  Alert, AppState, Linking, Pressable, ScrollView, StyleSheet, Text, TextInput, View,
} from 'react-native';
import { StatusBar } from 'expo-status-bar';
import * as LocalAuthentication from 'expo-local-authentication';
import * as Location from 'expo-location';
import * as SecureStore from 'expo-secure-store';
import { Accelerometer } from 'expo-sensors';
import ProfileWebView from './modules/profile-webview/src/ProfileWebView';
import ProIap from './modules/pro-iap/src/ProIap';

const PRO_PRODUCT_ID = 'jp.allsunday1122.soramoyou.pro';

// そらもよう: weather app with a privacy browser behind biometric unlock.
// All private data stays on device. No external transmission except
// Open-Meteo weather fetch and the web pages the user opens.

const DEFAULT_SERVICES = [
  { id: 'svc1', name: 'Tinder', url: 'https://tinder.com' },
  { id: 'svc3', name: 'Pairs', url: 'https://pairs.lv' },
  { id: 'svc5', name: 'with', url: 'https://with.is' },
  { id: 'svc6', name: 'tapple', url: 'https://tapple.me' },
  { id: 'svc7', name: 'Bumble', url: 'https://bumble.com' },
  { id: 'svc9', name: 'Healmate', url: 'https://healmate.jp' },
  { id: 'svc4', name: 'X', url: 'https://x.com' },
  { id: 'svc8', name: 'Instagram', url: 'https://instagram.com' },
  { id: 'svc10', name: 'Threads', url: 'https://threads.net' },
  { id: 'svc11', name: 'Telegram', url: 'https://web.telegram.org' },
];

const WMO = {
  0: '快晴', 1: '晴れ', 2: '晴れ時々曇り', 3: '曇り', 45: '霧', 48: '霧',
  51: '霧雨', 53: '霧雨', 55: '霧雨', 61: '小雨', 63: '雨', 65: '大雨',
  71: '小雪', 73: '雪', 75: '大雪', 80: 'にわか雨', 81: 'にわか雨',
  82: '豪雨', 95: '雷雨', 96: '雷雨', 99: '雷雨',
};

function uuid() {
  return 'xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx'.replace(/[xy]/g, (c) => {
    const r = (Math.random() * 16) | 0;
    return (c === 'x' ? r : (r & 0x3) | 0x8).toString(16);
  });
}

export default function App() {
  const [weather, setWeather] = useState(null);
  const [place, setPlace] = useState('東京');
  const [unlocked, setUnlocked] = useState(false);
  const [covered, setCovered] = useState(false); // app-switcher cover
  const [services, setServices] = useState(DEFAULT_SERVICES);
  const [active, setActive] = useState(null);
  const [profiles, setProfiles] = useState({});
  const [passcodeMode, setPasscodeMode] = useState(null); // 'set' | 'enter'
  const [pin, setPin] = useState('');
  const [failCount, setFailCount] = useState(0);
  const [lockUntil, setLockUntil] = useState(0);
  const [pro, setPro] = useState(false);
  const [freeServiceId, setFreeServiceId] = useState(null);
  const [showPaywall, setShowPaywall] = useState(false);
  const [showGuide, setShowGuide] = useState(false);
  const [showSettings, setShowSettings] = useState(false);
  const [proPrice, setProPrice] = useState('¥980');
  const [newName, setNewName] = useState('');
  const [newUrl, setNewUrl] = useState('');
  const lastShake = useRef(0);

  // ---- weather (Open-Meteo, no key) ----
  useEffect(() => {
    (async () => {
      let lat = 35.68, lon = 139.69;
      try {
        const { status } = await Location.requestForegroundPermissionsAsync();
        if (status === 'granted') {
          const pos = await Location.getCurrentPositionAsync({});
          lat = pos.coords.latitude; lon = pos.coords.longitude;
          setPlace('現在地');
        }
      } catch (e) { /* keep Tokyo */ }
      try {
        const url = `https://api.open-meteo.com/v1/forecast?latitude=${lat}&longitude=${lon}` +
          '&current=temperature_2m,weather_code,relative_humidity_2m,wind_speed_10m' +
          '&hourly=temperature_2m,precipitation_probability,weather_code' +
          '&daily=weather_code,temperature_2m_max,temperature_2m_min,precipitation_probability_max' +
          '&timezone=auto&forecast_days=7';
        const res = await fetch(url);
        setWeather(await res.json());
      } catch (e) { /* offline: show placeholder */ }
    })();
  }, []);

  // ---- persisted services / profiles ----
  useEffect(() => {
    (async () => {
      const s = await SecureStore.getItemAsync('services');
      if (s) {
        // Migration: remove cocoa from a previously saved list, keep the rest.
        const saved = JSON.parse(s);
        const filtered = saved.filter(
          (svc) => !(svc.name && svc.name.toLowerCase() === 'cocoa')
            && !(svc.url && svc.url.includes('cocoa.app')),
        );
        setServices(filtered);
        if (filtered.length !== saved.length) {
          await SecureStore.setItemAsync('services', JSON.stringify(filtered));
        }
      }
      const p = await SecureStore.getItemAsync('profiles');
      if (p) setProfiles(JSON.parse(p));
      const guide = await SecureStore.getItemAsync('guideShown');
      if (!guide) setShowGuide(true);
      const free = await SecureStore.getItemAsync('freeServiceId');
      if (free) setFreeServiceId(free);
      const savedPro = await SecureStore.getItemAsync('proUnlocked');
      if (savedPro === '1') setPro(true);
      try {
        const owned = await ProIap.checkEntitlement(PRO_PRODUCT_ID);
        if (owned) {
          setPro(true);
          await SecureStore.setItemAsync('proUnlocked', '1');
        }
        const product = await ProIap.getProduct(PRO_PRODUCT_ID);
        if (product && product.displayPrice) setProPrice(product.displayPrice);
      } catch (e) { /* store unavailable; keep saved state */ }
    })();
  }, []);

  const saveServices = async (list) => {
    setServices(list);
    await SecureStore.setItemAsync('services', JSON.stringify(list));
  };

  const profileFor = async (serviceId) => {
    if (profiles[serviceId]) return profiles[serviceId];
    const id = uuid();
    const next = { ...profiles, [serviceId]: id };
    setProfiles(next);
    await SecureStore.setItemAsync('profiles', JSON.stringify(next));
    return id;
  };

  // ---- lock / cover on background, re-auth on return ----
  useEffect(() => {
    const sub = AppState.addEventListener('change', (state) => {
      if (state === 'inactive' || state === 'background') {
        setCovered(true);
        setUnlocked(false);
        setActive(null);
      } else if (state === 'active') {
        setCovered(false);
      }
    });
    return () => sub.remove();
  }, []);

  // ---- shake to return to weather ----
  useEffect(() => {
    if (!unlocked) return undefined;
    Accelerometer.setUpdateInterval(150);
    const sub = Accelerometer.addListener(({ x, y, z }) => {
      const mag = Math.sqrt(x * x + y * y + z * z);
      const now = Date.now();
      if (mag > 1.9 && now - lastShake.current > 800) {
        lastShake.current = now;
        setUnlocked(false);
        setActive(null);
      }
    });
    return () => sub.remove();
  }, [unlocked]);

  // ---- entry: long-press title -> Face ID / passcode ----
  const tryUnlock = async () => {
    if (Date.now() < lockUntil) return;
    const has = await LocalAuthentication.hasHardwareAsync();
    const enrolled = await LocalAuthentication.isEnrolledAsync();
    if (has && enrolled) {
      const r = await LocalAuthentication.authenticateAsync({
        promptMessage: 'プライバシーブラウザを開く',
        fallbackLabel: 'パスコードを使う',
        cancelLabel: 'キャンセル',
        disableDeviceFallback: true,
      });
      if (r.success) { setFailCount(0); setUnlocked(true); return; }
    }
    const saved = await SecureStore.getItemAsync('passcode');
    setPin('');
    setPasscodeMode(saved ? 'enter' : 'set');
  };

  const submitPin = async () => {
    if (passcodeMode === 'set') {
      if (pin.length < 4) return;
      await SecureStore.setItemAsync('passcode', pin);
      setPasscodeMode(null); setUnlocked(true); return;
    }
    const saved = await SecureStore.getItemAsync('passcode');
    if (pin === saved) {
      setFailCount(0); setPasscodeMode(null); setUnlocked(true);
    } else {
      const n = failCount + 1;
      setFailCount(n); setPin('');
      if (n >= 5) { setLockUntil(Date.now() + 60_000); setPasscodeMode(null); }
    }
  };

  const isLocked = (svc) => !pro && freeServiceId && freeServiceId !== svc.id;

  const openService = async (svc) => {
    if (isLocked(svc)) { setShowPaywall(true); return; }
    if (!pro && !freeServiceId) {
      setFreeServiceId(svc.id);
      await SecureStore.setItemAsync('freeServiceId', svc.id);
    }
    const profileId = await profileFor(svc.id);
    setActive({ ...svc, profileId });
  };

  const unlockPro = async () => {
    setPro(true);
    setShowPaywall(false);
    await SecureStore.setItemAsync('proUnlocked', '1');
  };

  const buyPro = async () => {
    try {
      const r = await ProIap.purchase(PRO_PRODUCT_ID);
      if (r && r.status === 'purchased') {
        await unlockPro();
        Alert.alert('購入完了', '全サービスが使えるようになりました。');
      } else if (r && r.status === 'unavailable') {
        Alert.alert('購入できません', '商品がまだ利用できません。しばらくしてからお試しください。');
      }
    } catch (e) {
      Alert.alert('購入できませんでした', String(e && e.message ? e.message : e));
    }
  };

  const restorePro = async () => {
    try {
      const owned = await ProIap.restore(PRO_PRODUCT_ID);
      if (owned) {
        await unlockPro();
        Alert.alert('復元完了', '全サービスが使えるようになりました。');
      } else {
        Alert.alert('復元できませんでした', '購入履歴が見つかりませんでした。');
      }
    } catch (e) {
      Alert.alert('復元できませんでした', String(e && e.message ? e.message : e));
    }
  };

  // ---- cover (app switcher / inactive) ----
  if (covered) {
    return (
      <View style={[styles.root, styles.center]}>
        <Text style={styles.coverIcon}>🌤️</Text>
        <Text style={styles.title}>そらもよう</Text>
      </View>
    );
  }

  // ---- passcode ----
  if (passcodeMode) {
    return (
      <View style={[styles.root, styles.center]}>
        <Text style={styles.title}>
          {passcodeMode === 'set' ? 'パスコードを設定' : 'パスコードを入力'}
        </Text>
        <TextInput
          style={styles.pinInput} value={pin} onChangeText={setPin}
          keyboardType="number-pad" secureTextEntry maxLength={8}
          placeholder="4桁以上" placeholderTextColor="#8aa"
        />
        <Pressable style={styles.button} onPress={submitPin}>
          <Text style={styles.buttonText}>開く</Text>
        </Pressable>
        <Pressable onPress={() => setPasscodeMode(null)}>
          <Text style={styles.link}>キャンセル</Text>
        </Pressable>
      </View>
    );
  }

  // ---- paywall ----
  if (unlocked && showPaywall) {
    return (
      <ScrollView style={styles.root} contentContainerStyle={styles.pad}>
        <Text style={styles.title}>プライバシーブラウザ Pro</Text>
        <Text style={styles.paywallText}>
          無料ではサービス1件だけ使えます。買い切り購入で、プライバシーブラウザの全サービス枠が解放されます。
        </Text>
        <Text style={styles.section}>{proPrice}（買い切り）</Text>
        <Pressable style={styles.button} onPress={buyPro}>
          <Text style={styles.buttonText}>購入する</Text>
        </Pressable>
        <Pressable style={[styles.button, styles.secondary]} onPress={restorePro}>
          <Text style={styles.buttonText}>購入を復元</Text>
        </Pressable>
        <Pressable onPress={() => Linking.openURL('https://allsunday1122.github.io/soramoyou/terms.html')}>
          <Text style={styles.link}>利用規約</Text>
        </Pressable>
        <Pressable onPress={() => Linking.openURL('https://allsunday1122.github.io/soramoyou/privacy.html')}>
          <Text style={styles.link}>プライバシーポリシー</Text>
        </Pressable>
        <Pressable onPress={() => setShowPaywall(false)}>
          <Text style={styles.link}>閉じる</Text>
        </Pressable>
      </ScrollView>
    );
  }

  // ---- private browser ----
  if (unlocked) {
    if (active) {
      return (
        <View style={styles.root}>
          <View style={styles.browserBar}>
            <Pressable onPress={() => setActive(null)}>
              <Text style={styles.link}>‹ 一覧</Text>
            </Pressable>
            <Text style={styles.browserTitle}>{active.name}</Text>
            <Pressable onPress={() => { setUnlocked(false); setActive(null); }}>
              <Text style={styles.link}>天気へ</Text>
            </Pressable>
          </View>
          <ProfileWebView
            style={{ flex: 1 }}
            profileId={active.profileId}
            url={active.url}
          />
        </View>
      );
    }
    return (
      <ScrollView style={styles.root} contentContainerStyle={styles.pad}>
        <Text style={styles.title}>プライバシーブラウザ</Text>
        <Text style={styles.paywallText}>
          {pro ? '購入済み（無制限）' : '未購入（無料1件まで）'}
        </Text>
        {services.map((svc) => (
          <View key={svc.id} style={styles.serviceRow}>
            <Pressable style={{ flex: 1 }} onPress={() => openService(svc)}>
              <Text style={styles.serviceName}>{svc.name}{isLocked(svc) ? ' 🔒' : ''}</Text>
            </Pressable>
            <Pressable onPress={() => saveServices(services.filter((s) => s.id !== svc.id))}>
              <Text style={styles.delete}>削除</Text>
            </Pressable>
          </View>
        ))}
        <Text style={styles.section}>サイトを追加</Text>
        <TextInput style={styles.input} value={newName} onChangeText={setNewName} placeholder="名前" placeholderTextColor="#8aa" />
        <TextInput style={styles.input} value={newUrl} onChangeText={setNewUrl} placeholder="https://example.com" placeholderTextColor="#8aa" autoCapitalize="none" />
        <Pressable
          style={styles.button}
          onPress={() => {
            if (!newName.trim() || !newUrl.trim()) return;
            const url = newUrl.startsWith('http') ? newUrl.trim() : `https://${newUrl.trim()}`;
            saveServices([...services, { id: uuid(), name: newName.trim(), url }]);
            setNewName(''); setNewUrl('');
          }}
        >
          <Text style={styles.buttonText}>追加</Text>
        </Pressable>
        <Pressable style={[styles.button, styles.secondary]} onPress={() => setUnlocked(false)}>
          <Text style={styles.buttonText}>ロックして天気へ戻る</Text>
        </Pressable>
      </ScrollView>
    );
  }

  // ---- external settings (from weather screen) ----
  if (showSettings) {
    return (
      <ScrollView style={styles.root} contentContainerStyle={styles.pad}>
        <Text style={styles.title}>設定</Text>
        <Text style={styles.section}>プライバシーブラウザ Pro</Text>
        <Text style={styles.paywallText}>
          {pro ? '購入済み（無制限）' : `未購入（無料1件まで／Pro ${proPrice} 買い切り）`}
        </Text>
        {!pro && (
          <Pressable style={styles.button} onPress={buyPro}>
            <Text style={styles.buttonText}>Proを購入（{proPrice} 買い切り）</Text>
          </Pressable>
        )}
        <Pressable style={[styles.button, styles.secondary]} onPress={restorePro}>
          <Text style={styles.buttonText}>購入を復元</Text>
        </Pressable>
        <Text style={styles.section}>使い方</Text>
        <Text style={styles.paywallText}>
          天気画面で「そらもよう」を長押しし、Face ID／パスコードでプライバシーブラウザを開きます。サイトごとにプロファイルが分離され、データは端末内のみに保存されます。
        </Text>
        <Pressable onPress={() => Linking.openURL('https://allsunday1122.github.io/soramoyou/terms.html')}>
          <Text style={styles.link}>利用規約</Text>
        </Pressable>
        <Pressable onPress={() => Linking.openURL('https://allsunday1122.github.io/soramoyou/privacy.html')}>
          <Text style={styles.link}>プライバシーポリシー</Text>
        </Pressable>
        <Pressable style={[styles.button, styles.secondary]} onPress={() => setShowSettings(false)}>
          <Text style={styles.buttonText}>天気へ戻る</Text>
        </Pressable>
      </ScrollView>
    );
  }

  // ---- weather (decoy / normal screen) ----
  const cur = weather?.current;
  const hourly = weather?.hourly;
  const daily = weather?.daily;
  const nowHour = new Date().getHours();
  return (
    <ScrollView style={styles.root} contentContainerStyle={styles.pad}>
      <StatusBar style="dark" />
      <View style={styles.headerRow}>
        <Pressable onLongPress={tryUnlock} delayLongPress={700}>
          <Text style={styles.title}>そらもよう</Text>
        </Pressable>
        <Pressable style={styles.settingsButton} onPress={() => setShowSettings(true)}>
          <Text style={styles.settingsButtonText}>⚙️ 設定</Text>
        </Pressable>
      </View>
      {showGuide && (
        <View style={styles.guideCard}>
          <Text style={styles.guideTitle}>🔒 鍵付きプライバシーブラウザ</Text>
          <Text style={styles.guideBig}>
            「そらもよう」を長押しすると開きます
          </Text>
          <Text style={[styles.paywallText, { color: '#d7e9f4' }]}>
            Face ID／パスコードでロック解除。サイトごとにプロファイルを分離し、Cookieやログイン状態が混ざりません。データは端末内のみに保存され、シェイクですぐ天気画面へ戻れます。無料では1件まで、買い切りで全件解放されます。
          </Text>
          <Pressable
            style={styles.button}
            onPress={async () => {
              setShowGuide(false);
              await SecureStore.setItemAsync('guideShown', '1');
            }}
          >
            <Text style={styles.buttonText}>わかりました</Text>
          </Pressable>
        </View>
      )}
      <Text style={styles.place}>{place}</Text>
      {cur ? (
        <>
          <Text style={styles.temp}>{Math.round(cur.temperature_2m)}°</Text>
          <Text style={styles.cond}>
            {WMO[cur.weather_code] ?? ''}　湿度 {cur.relative_humidity_2m}%　風速 {cur.wind_speed_10m} km/h
          </Text>
        </>
      ) : (
        <Text style={styles.cond}>天気を取得しています…</Text>
      )}

      {hourly && (
        <>
          <Text style={styles.section}>時間別</Text>
          <ScrollView horizontal showsHorizontalScrollIndicator={false}>
            {hourly.time.slice(nowHour, nowHour + 24).map((t, i) => (
              <View key={t} style={styles.hourCard}>
                <Text style={styles.hour}>{t.slice(11, 16)}</Text>
                <Text style={styles.hourTemp}>{Math.round(hourly.temperature_2m[nowHour + i])}°</Text>
                <Text style={styles.rain}>☔ {hourly.precipitation_probability?.[nowHour + i] ?? '-'}%</Text>
              </View>
            ))}
          </ScrollView>
        </>
      )}

      {daily && (
        <>
          <Text style={styles.section}>週間</Text>
          {daily.time.map((d, i) => (
            <View key={d} style={styles.dayRow}>
              <Text style={styles.day}>{d.slice(5).replace('-', '/')}</Text>
              <Text style={styles.dayCond}>{WMO[daily.weather_code[i]] ?? ''}</Text>
              <Text style={styles.rain}>☔ {daily.precipitation_probability_max?.[i] ?? '-'}%</Text>
              <Text style={styles.dayTemp}>
                {Math.round(daily.temperature_2m_min[i])}° / {Math.round(daily.temperature_2m_max[i])}°
              </Text>
            </View>
          ))}
        </>
      )}
      {cur && <Text style={styles.credit}>天気データ: Open-Meteo</Text>}
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  root: { flex: 1, backgroundColor: '#eef6fb' },
  pad: { padding: 20, paddingTop: 64, paddingBottom: 48 },
  center: { alignItems: 'center', justifyContent: 'center', padding: 24, gap: 16 },
  coverIcon: { fontSize: 64 },
  title: { fontSize: 30, fontWeight: '800', color: '#17384d' },
  place: { fontSize: 16, color: '#4a6b80', marginTop: 4 },
  temp: { fontSize: 84, fontWeight: '200', color: '#17384d', marginTop: 12 },
  cond: { fontSize: 16, color: '#33566b' },
  paywallText: { fontSize: 16, color: '#345', lineHeight: 24, marginVertical: 12 },
  section: { fontSize: 17, fontWeight: '700', color: '#17384d', marginTop: 28, marginBottom: 10 },
  hourCard: {
    backgroundColor: '#fff', borderRadius: 14, padding: 12, marginRight: 8,
    alignItems: 'center', minWidth: 68,
  },
  hour: { color: '#4a6b80', fontSize: 13 },
  hourTemp: { fontSize: 20, fontWeight: '700', color: '#17384d', marginVertical: 4 },
  rain: { color: '#2b7fb8', fontSize: 13 },
  dayRow: {
    flexDirection: 'row', alignItems: 'center', backgroundColor: '#fff',
    borderRadius: 12, padding: 12, marginBottom: 8, gap: 12,
  },
  day: { fontWeight: '700', color: '#17384d', width: 52 },
  dayCond: { flex: 1, color: '#33566b' },
  dayTemp: { color: '#17384d', fontWeight: '600' },
  headerRow: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between' },
  privacyButton: { backgroundColor: '#17384d', borderRadius: 999, paddingVertical: 10, paddingHorizontal: 16 },
  privacyButtonText: { color: '#fff', fontWeight: '800', fontSize: 15 },
  guideCard: { backgroundColor: '#17384d', borderRadius: 20, padding: 24, marginTop: 20 },
  guideTitle: { fontSize: 24, fontWeight: '800', color: '#fff' },
  guideBig: { fontSize: 34, fontWeight: '800', color: '#ffd54f', lineHeight: 44, marginVertical: 16 },
  settingsButton: { backgroundColor: '#fff', borderRadius: 999, paddingVertical: 10, paddingHorizontal: 16 },
  settingsButtonText: { color: '#17384d', fontWeight: '800', fontSize: 15 },
  credit: { color: '#8aa5b5', fontSize: 12, marginTop: 24 },
  serviceRow: {
    flexDirection: 'row', alignItems: 'center', backgroundColor: '#fff',
    borderRadius: 14, padding: 16, marginTop: 12,
  },
  serviceName: { fontSize: 18, fontWeight: '700', color: '#17384d' },
  delete: { color: '#c62828', fontWeight: '600' },
  input: {
    backgroundColor: '#fff', borderRadius: 12, padding: 14, marginTop: 10,
    fontSize: 16, color: '#17384d',
  },
  pinInput: {
    backgroundColor: '#fff', borderRadius: 12, padding: 14, width: 220,
    fontSize: 22, textAlign: 'center', color: '#17384d',
  },
  button: {
    backgroundColor: '#2b7fb8', borderRadius: 14, padding: 15,
    alignItems: 'center', marginTop: 16,
  },
  secondary: { backgroundColor: '#5b7d92' },
  buttonText: { color: '#fff', fontWeight: '800', fontSize: 16 },
  link: { color: '#2b7fb8', fontWeight: '700', fontSize: 16, padding: 8 },
  browserBar: {
    flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between',
    paddingTop: 52, paddingHorizontal: 12, paddingBottom: 8, backgroundColor: '#eef6fb',
  },
  browserTitle: { fontWeight: '800', color: '#17384d', fontSize: 16 },
});
