import React, { useCallback, useEffect, useState } from 'react';
import { Alert, Button, FlatList, StyleSheet, Text, View } from 'react-native';
import { StatusBar } from 'expo-status-bar';
import { BroadcastPickerView, ScreenRecorderNative } from './modules/screen-recorder/src';

function formatSize(bytes) {
  if (!bytes) return '0 MB';
  return `${(bytes / 1024 / 1024).toFixed(1)} MB`;
}

export default function App() {
  const [items, setItems] = useState([]);

  const reload = useCallback(async () => {
    try {
      setItems(await ScreenRecorderNative.listRecordings());
    } catch (e) {
      Alert.alert('一覧取得に失敗', String(e?.message ?? e));
    }
  }, []);

  useEffect(() => { reload(); }, [reload]);

  return (
    <View style={styles.container}>
      <StatusBar style="auto" />
      <Text style={styles.title}>画面録画 PoC</Text>
      <Text style={styles.note}>
        下の赤いボタンを押して開始すると、他アプリを使っている間も全画面を録画します。
        停止はステータスバーの赤い表示、またはコントロールセンターから。
        低画質（480p相当）で30秒ごとに分割保存します。音声はアプリ音声のみです。
      </Text>
      <BroadcastPickerView style={styles.picker} />
      <Button title="録画一覧を更新" onPress={reload} />
      <FlatList
        data={items}
        keyExtractor={(i) => i.path}
        ListEmptyComponent={<Text style={styles.empty}>録画はまだありません</Text>}
        renderItem={({ item }) => (
          <View style={styles.row}>
            <Text style={styles.name}>{item.name}</Text>
            <Text style={styles.meta}>{formatSize(item.size)}</Text>
            <View style={styles.actions}>
              <Button title="再生" onPress={() => ScreenRecorderNative.playRecording(item.path)} />
              <Button
                title="写真へ保存"
                onPress={async () => {
                  try {
                    await ScreenRecorderNative.saveToPhotos(item.path);
                    Alert.alert('保存しました');
                  } catch (e) {
                    Alert.alert('保存に失敗', String(e?.message ?? e));
                  }
                }}
              />
              <Button
                title="削除"
                color="#c00"
                onPress={async () => { await ScreenRecorderNative.deleteRecording(item.path); reload(); }}
              />
            </View>
          </View>
        )}
      />
    </View>
  );
}

const styles = StyleSheet.create({
  container: { flex: 1, paddingTop: 64, paddingHorizontal: 20, gap: 12 },
  title: { fontSize: 28, fontWeight: '700' },
  note: { fontSize: 14, lineHeight: 20, color: '#444' },
  picker: { width: 72, height: 72, alignSelf: 'center' },
  empty: { textAlign: 'center', color: '#888', marginTop: 24 },
  row: { borderTopWidth: StyleSheet.hairlineWidth, borderColor: '#ccc', paddingVertical: 12, gap: 4 },
  name: { fontSize: 15, fontWeight: '600' },
  meta: { fontSize: 13, color: '#666' },
  actions: { flexDirection: 'row', gap: 8 },
});
