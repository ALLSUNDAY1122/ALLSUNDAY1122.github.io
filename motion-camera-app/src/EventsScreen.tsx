import { useCallback, useEffect, useState } from 'react';
import {
  Alert,
  FlatList,
  Image,
  Modal,
  Pressable,
  StyleSheet,
  Text,
  View
} from 'react-native';
import { VideoView, useVideoPlayer } from 'expo-video';

import {
  deleteClip,
  getStorageInfo,
  listClips,
  setCapacityLimit,
  setClipProtected,
  type Clip,
  type StorageInfo
} from '../modules/motion-camera';
import { formatBytes, formatDateTime, formatDuration } from './format';

const CAPACITY_OPTIONS: { bytes: number; label: string }[] = [
  { bytes: 2 * 1024 * 1024 * 1024, label: '2GB' },
  { bytes: 5 * 1024 * 1024 * 1024, label: '5GB' },
  { bytes: 10 * 1024 * 1024 * 1024, label: '10GB' }
];

type Props = {
  /** クリップ保存のたびに増えるカウンタ。一覧の再読み込みに使う。 */
  refreshKey: number;
};

export function EventsScreen({ refreshKey }: Props) {
  const [clips, setClips] = useState<Clip[]>([]);
  const [storage, setStorage] = useState<StorageInfo | null>(null);
  const [selected, setSelected] = useState<Clip | null>(null);

  const reload = useCallback(() => {
    try {
      setClips(listClips());
      setStorage(getStorageInfo());
    } catch {
      setClips([]);
      setStorage(null);
    }
  }, []);

  useEffect(() => {
    reload();
  }, [reload, refreshKey]);

  const handleDelete = useCallback(
    (clip: Clip) => {
      Alert.alert('クリップを削除しますか', formatDateTime(clip.createdAt), [
        { text: 'キャンセル', style: 'cancel' },
        {
          text: '削除',
          style: 'destructive',
          onPress: () => {
            deleteClip(clip.id);
            reload();
          }
        }
      ]);
    },
    [reload]
  );

  const handleCapacity = useCallback(
    (bytes: number) => {
      try {
        setStorage(setCapacityLimit(bytes));
        setClips(listClips());
      } catch {
        reload();
      }
    },
    [reload]
  );

  const handleToggleProtected = useCallback(
    (clip: Clip) => {
      try {
        setClipProtected(clip.id, !clip.protected);
      } catch {
        // モジュール不在時は無視
      }
      reload();
    },
    [reload]
  );

  return (
    <View style={styles.container}>
      <Text style={styles.storageText}>
        {storage
          ? `保存 ${storage.clipCount} 件（保護 ${storage.protectedCount} 件）/ ${formatBytes(storage.usedBytes)}（上限 ${formatBytes(storage.limitBytes)}、超えたら古い順に自動削除。保護したクリップは消えません）`
          : '保存情報を取得できません'}
      </Text>
      {storage?.lastDeletionReason ? (
        <Text style={styles.storageText}>
          直近の削除: {storage.lastDeletionReason}
          {storage.lastDeletionAt ? `（${formatDateTime(storage.lastDeletionAt)}）` : ''}
        </Text>
      ) : null}
      <View style={styles.capacityRow}>
        <Text style={styles.capacityLabel}>容量上限</Text>
        <View style={styles.segmented}>
          {CAPACITY_OPTIONS.map((option) => (
            <Pressable
              key={option.label}
              style={[
                styles.segment,
                storage?.limitBytes === option.bytes && styles.segmentActive
              ]}
              onPress={() => handleCapacity(option.bytes)}
            >
              <Text
                style={[
                  styles.segmentText,
                  storage?.limitBytes === option.bytes && styles.segmentTextActive
                ]}
              >
                {option.label}
              </Text>
            </Pressable>
          ))}
        </View>
      </View>
      <FlatList
        data={clips}
        keyExtractor={(item) => item.id}
        ListEmptyComponent={
          <Text style={styles.empty}>
            まだクリップがありません。監視を開始して、カメラの前を横切ってみてください。
          </Text>
        }
        renderItem={({ item }) => (
          <Pressable style={styles.item} onPress={() => setSelected(item)}>
            {item.thumbnailPath ? (
              <Image
                source={{ uri: `file://${item.thumbnailPath}` }}
                style={styles.thumbnail}
              />
            ) : (
              <View style={[styles.thumbnail, styles.thumbnailPlaceholder]}>
                <Text style={styles.thumbnailPlaceholderText}>動画</Text>
              </View>
            )}
            <View style={styles.itemBody}>
              <Text style={styles.itemTitle}>{formatDateTime(item.createdAt)}</Text>
              <Text style={styles.itemSub}>
                長さ {formatDuration(item.durationSec)} / {formatBytes(item.sizeBytes)}
                {item.motionCount ? ` / 検知 ${item.motionCount} 回` : ''}
                {item.protected ? ' / 保護中' : ''}
              </Text>
            </View>
            <Pressable
              style={styles.deleteButton}
              onPress={() => handleToggleProtected(item)}
              hitSlop={8}
            >
              <Text style={item.protected ? styles.protectedText : styles.protectText}>
                {item.protected ? '保護中' : '保護'}
              </Text>
            </Pressable>
            <Pressable
              style={styles.deleteButton}
              onPress={() => handleDelete(item)}
              hitSlop={8}
            >
              <Text style={styles.deleteText}>削除</Text>
            </Pressable>
          </Pressable>
        )}
      />
      <Modal visible={selected !== null} animationType="slide">
        <View style={styles.playerContainer}>
          {selected ? <ClipPlayer clip={selected} /> : null}
          <Pressable style={styles.closeButton} onPress={() => setSelected(null)}>
            <Text style={styles.closeText}>閉じる</Text>
          </Pressable>
        </View>
      </Modal>
    </View>
  );
}

function ClipPlayer({ clip }: { clip: Clip }) {
  const player = useVideoPlayer(`file://${clip.path}`, (p) => {
    p.loop = false;
    p.play();
  });
  return (
    <View style={styles.playerBox}>
      <Text style={styles.playerTitle}>{formatDateTime(clip.createdAt)}</Text>
      <VideoView
        player={player}
        style={styles.video}
        contentFit="contain"
        nativeControls
      />
    </View>
  );
}

const styles = StyleSheet.create({
  container: { flex: 1, padding: 16 },
  storageText: { color: '#9ca3af', fontSize: 13, marginBottom: 8, lineHeight: 19 },
  capacityRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    marginBottom: 12
  },
  capacityLabel: { color: '#e5e7eb', fontSize: 14 },
  segmented: { flexDirection: 'row', borderRadius: 8, overflow: 'hidden' },
  segment: { paddingHorizontal: 16, paddingVertical: 8, backgroundColor: '#1f2937' },
  segmentActive: { backgroundColor: '#0284c7' },
  segmentText: { color: '#9ca3af', fontSize: 14 },
  segmentTextActive: { color: '#fff', fontWeight: '700' },
  protectText: { color: '#9ca3af', fontSize: 14 },
  protectedText: { color: '#38bdf8', fontSize: 14, fontWeight: '700' },
  empty: { color: '#9ca3af', fontSize: 14, lineHeight: 21, paddingVertical: 24 },
  item: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 12,
    paddingVertical: 10,
    borderBottomWidth: StyleSheet.hairlineWidth,
    borderBottomColor: '#1f2937'
  },
  thumbnail: { width: 72, height: 96, borderRadius: 8, backgroundColor: '#111827' },
  thumbnailPlaceholder: { alignItems: 'center', justifyContent: 'center' },
  thumbnailPlaceholderText: { color: '#6b7280', fontSize: 13 },
  itemBody: { flex: 1, gap: 4 },
  itemTitle: { color: '#f3f4f6', fontSize: 15, fontWeight: '600' },
  itemSub: { color: '#9ca3af', fontSize: 13 },
  deleteButton: { paddingHorizontal: 10, paddingVertical: 6 },
  deleteText: { color: '#f87171', fontSize: 14 },
  playerContainer: { flex: 1, backgroundColor: '#000', padding: 16, gap: 16 },
  playerBox: { flex: 1, gap: 12 },
  playerTitle: { color: '#f3f4f6', fontSize: 16, fontWeight: '700' },
  video: { flex: 1 },
  closeButton: {
    backgroundColor: '#1f2937',
    borderRadius: 10,
    paddingVertical: 14,
    alignItems: 'center'
  },
  closeText: { color: '#fff', fontSize: 16, fontWeight: '700' }
});
