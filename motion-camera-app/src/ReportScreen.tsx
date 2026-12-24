import { ScrollView, StyleSheet, Text, View } from 'react-native';

import type { SessionReport } from '../modules/motion-camera';
import { formatDateTime, formatDuration } from './format';

type Props = {
  report: SessionReport | null;
  notices: string[];
};

export function ReportScreen({ report, notices }: Props) {
  return (
    <ScrollView style={styles.container} contentContainerStyle={styles.content}>
      <Text style={styles.heading}>直近の監視結果</Text>
      {report ? (
        <View style={styles.card}>
          <Row label="状態" value={report.monitoring ? '監視中' : '停止'} />
          <Row
            label="開始"
            value={report.startedAt ? formatDateTime(report.startedAt) : '-'}
          />
          <Row
            label="終了"
            value={report.endedAt ? formatDateTime(report.endedAt) : '-'}
          />
          <Row label="稼働時間" value={formatDuration(report.elapsedSec)} />
          <Row label="検知件数" value={`${report.detectionCount} 回`} />
          <Row label="録画開始" value={`${report.recordingStartCount ?? 0} 回`} />
          <Row label="保存成功" value={`${report.savedCount} 件`} />
          <Row label="保存失敗" value={`${report.failedCount} 件`} />
          <Row
            label="最終フレーム受信"
            value={report.lastFrameAt ? formatDateTime(report.lastFrameAt) : '-'}
          />
          <Row
            label="検知スコア（直近）"
            value={`${((report.detectionScore ?? 0) * 100).toFixed(1)}%`}
          />
          <Row
            label="比較間隔 / 連続判定"
            value={`${
              report.comparisonIntervalSec === 0
                ? '毎フレーム'
                : `${report.comparisonIntervalSec}秒`
            } / ${report.requiredConsecutiveCount}回`}
          />
          {report.previousAbnormalTermination ? (
            <Text style={styles.warning}>
              前回の監視は正常終了しませんでした
              {report.previousStartedAt
                ? `（開始 ${formatDateTime(report.previousStartedAt)}）`
                : ''}
              。強制終了・クラッシュ・電源断の可能性があります。
            </Text>
          ) : null}
          <Text style={styles.subHeading}>エラー履歴（直近10件）</Text>
          {(report.errorHistory ?? []).length === 0 ? (
            <Text style={styles.body}>なし</Text>
          ) : (
            (report.errorHistory ?? []).map((entry, index) => (
              <Text key={index} style={styles.body}>
                {formatDateTime(entry.timestamp)} {entry.reason}
              </Text>
            ))
          )}
          <Text style={styles.subHeading}>中断・異常の記録</Text>
          {report.interruptions.length === 0 ? (
            <Text style={styles.body}>なし</Text>
          ) : (
            report.interruptions.map((entry, index) => (
              <Text key={index} style={styles.body}>
                {entry}
              </Text>
            ))
          )}
        </View>
      ) : (
        <Text style={styles.body}>
          まだ監視結果がありません。監視を開始して停止すると、ここに結果が表示されます。
        </Text>
      )}

      <Text style={styles.heading}>通知ログ</Text>
      {notices.length === 0 ? (
        <Text style={styles.body}>なし</Text>
      ) : (
        notices.map((notice, index) => (
          <Text key={index} style={styles.body}>
            {notice}
          </Text>
        ))
      )}

      <Text style={styles.heading}>技術検証の合格基準</Text>
      <Text style={styles.body}>
        連続稼働8時間で異常終了なし／検知前5秒を再生可能／人の通過50回中48回以上検知／
        無人室の誤検知が安定照明下で1時間2件以下／保存100件中100件成功／
        機内モードで正常動作／深刻な発熱停止なし／容量不足で異常終了なし
      </Text>
    </ScrollView>
  );
}

function Row({ label, value }: { label: string; value: string }) {
  return (
    <View style={styles.row}>
      <Text style={styles.rowLabel}>{label}</Text>
      <Text style={styles.rowValue}>{value}</Text>
    </View>
  );
}

const styles = StyleSheet.create({
  container: { flex: 1 },
  content: { padding: 16, gap: 12 },
  heading: { color: '#f3f4f6', fontSize: 17, fontWeight: '700', marginTop: 8 },
  subHeading: { color: '#d1d5db', fontSize: 15, fontWeight: '700', marginTop: 10 },
  card: { backgroundColor: '#111827', borderRadius: 12, padding: 14, gap: 6 },
  row: { flexDirection: 'row', justifyContent: 'space-between' },
  rowLabel: { color: '#9ca3af', fontSize: 14 },
  rowValue: { color: '#f3f4f6', fontSize: 14, fontWeight: '600' },
  body: { color: '#d1d5db', fontSize: 14, lineHeight: 21 },
  warning: { color: '#fbbf24', fontSize: 14, lineHeight: 21, marginTop: 8 }
});
