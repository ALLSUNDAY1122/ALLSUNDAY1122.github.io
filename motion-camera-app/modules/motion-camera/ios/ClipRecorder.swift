import AVFoundation
import CoreMedia
import CoreVideo
import Foundation
import VideoToolbox

protocol ClipRecorderDelegate: AnyObject {
  func recorderDidStartRecording()
  func recorderDidSaveClip(_ clip: [String: Any])
  func recorderDidFail(reason: String)
}

/// 圧縮済みサンプルバッファのリングバッファ＋AVAssetWriter書き出し。
///
/// 仕組み:
/// - VTCompressionSession で H.264 圧縮し、直近数秒分の圧縮サンプルを保持する。
/// - 検知時に、リング内のキーフレーム（検知の約5秒前）から
///   AVAssetWriter（パススルー）へ書き出しを始め、検知後15秒まで続ける。
/// - 録画中に再度検知したら終了時刻を延長する（上限60秒）。
///
/// すべての状態は queue（キャプチャキュー）上で直列に扱う。
/// VTCompressionSession のコールバックは queue へディスパッチしてから処理する。
final class ClipRecorder {
  weak var delegate: ClipRecorderDelegate?

  /// 容量上限。録画開始前の見込み判定（追加後の容量で判断）に使う。
  var capacityLimitBytes: Int64 = 2 * 1024 * 1024 * 1024

  private let queue: DispatchQueue
  private let store = ClipStore.shared

  /// リング保持秒数（検知前5秒＋キーフレーム探索の余裕）
  private let ringSeconds: Double = 7.0
  /// 検知前として目指す秒数
  private let preRollSeconds: Double = 5.0
  /// 検知後の録画秒数
  private let postRollSeconds: Double = 15.0
  /// 延長込みの最大クリップ長
  private let maxClipSeconds: Double = 60.0

  private var compressionSession: VTCompressionSession?
  private var sessionWidth: Int32 = 0
  private var sessionHeight: Int32 = 0
  /// 圧縮セッション作成失敗の通知を間引くための時刻
  private var lastCreateFailureAt: Date = .distantPast

  private struct CompressedSample {
    let buffer: CMSampleBuffer
    let pts: CMTime
    let isKeyframe: Bool
  }
  private var ring: [CompressedSample] = []

  private var writer: AVAssetWriter?
  private var writerInput: AVAssetWriterInput?
  private var temporaryURL: URL?
  private var eventDate: Date?
  private var clipStartPTS: CMTime = .zero
  private var recordingEndPTS: CMTime = .zero
  /// 書き出し済みの最後のPTS。これ以前のサンプルは順序逆転防止のため捨てる。
  private var lastAppendedPTS: CMTime = .invalid
  private(set) var isRecording = false
  private var droppedFrames = 0
  /// この活動項目（クリップ）内の検知回数。連続検知は1クリップに束ねる。
  private var activityMotionCount = 0
  /// writer が受け付けられず保留中のサンプル。確定書き出しまで上書き・破棄しない。
  private var pendingAppend: [CompressedSample] = []
  /// finishIfRecording の完了待ちコールバック（保存/失敗の確定後に1回だけ呼ぶ）
  private var pendingFinishCompletions: [() -> Void] = []
  /// finishWriting 完了待ちか（録画終了直後の停止でも保存確定を待つため）
  private var isFinishing = false

  init(queue: DispatchQueue) {
    self.queue = queue
  }

  // MARK: - エンコード

  /// 監視中は全フレームをここへ渡す（リングバッファ維持のため）。
  func encode(pixelBuffer: CVPixelBuffer, pts: CMTime) {
    let width = Int32(CVPixelBufferGetWidth(pixelBuffer))
    let height = Int32(CVPixelBufferGetHeight(pixelBuffer))
    if compressionSession == nil || width != sessionWidth || height != sessionHeight {
      createCompressionSession(width: width, height: height)
    }
    guard let session = compressionSession else { return }
    VTCompressionSessionEncodeFrame(
      session,
      imageBuffer: pixelBuffer,
      presentationTimeStamp: pts,
      duration: .invalid,
      frameProperties: nil,
      sourceFrameRefCon: nil,
      infoFlagsOut: nil
    )
  }

  private func createCompressionSession(width: Int32, height: Int32) {
    if let old = compressionSession {
      VTCompressionSessionInvalidate(old)
      compressionSession = nil
    }
    sessionWidth = width
    sessionHeight = height

    // コールバックはC関数ポインタ変換のため何もキャプチャしない。
    // self は refcon 経由で受け取る（ClipRecorder はシングルトン CameraEngine が保持し続ける）。
    let refCon = Unmanaged.passUnretained(self).toOpaque()
    var session: VTCompressionSession?
    let status = VTCompressionSessionCreate(
      kCFAllocatorDefault,
      width: width,
      height: height,
      codecType: kCMVideoCodecType_H264,
      encoderSpecification: nil,
      imageBufferAttributes: nil,
      compressedDataAllocator: nil,
      outputCallback: { refCon, _, status, _, sampleBuffer in
        guard status == noErr, let sampleBuffer, let refCon else { return }
        let recorder = Unmanaged<ClipRecorder>.fromOpaque(refCon).takeUnretainedValue()
        recorder.queue.async {
          recorder.handleCompressed(sampleBuffer)
        }
      },
      refcon: refCon,
      compressionSessionOut: &session
    )
    guard status == noErr, let session else {
      // 毎フレーム再試行になるため、失敗通知は5秒に1回まで
      let now = Date()
      if now.timeIntervalSince(lastCreateFailureAt) >= 5.0 {
        lastCreateFailureAt = now
        delegate?.recorderDidFail(reason: "圧縮セッションを作成できませんでした (status \(status))")
      }
      return
    }
    VTSessionSetProperty(session, key: kVTCompressionPropertyKey_RealTime, value: kCFBooleanTrue)
    VTSessionSetProperty(
      session,
      key: kVTCompressionPropertyKey_AverageBitRate,
      value: NSNumber(value: 2_000_000)
    )
    VTSessionSetProperty(
      session,
      key: kVTCompressionPropertyKey_MaxKeyFrameInterval,
      value: NSNumber(value: 15)
    )
    VTSessionSetProperty(
      session,
      key: kVTCompressionPropertyKey_MaxKeyFrameIntervalDuration,
      value: NSNumber(value: 1.0)
    )
    VTSessionSetProperty(
      session,
      key: kVTCompressionPropertyKey_ProfileLevel,
      value: kVTProfileLevel_H264_High_AutoLevel
    )
    // Bフレームなし（PTS順＝デコード順にしてパススルー書き出しを単純化）
    VTSessionSetProperty(
      session,
      key: kVTCompressionPropertyKey_AllowFrameReordering,
      value: kCFBooleanFalse
    )
    VTCompressionSessionPrepareToEncodeFrames(session)
    compressionSession = session
  }

  private func handleCompressed(_ sampleBuffer: CMSampleBuffer) {
    let pts = CMSampleBufferGetPresentationTimeStamp(sampleBuffer)
    guard pts.isValid else { return }
    let sample = CompressedSample(
      buffer: sampleBuffer,
      pts: pts,
      isKeyframe: ClipRecorder.isKeyframe(sampleBuffer)
    )
    ring.append(sample)
    var cutoff = CMTimeSubtract(pts, CMTime(seconds: ringSeconds, preferredTimescale: 600))
    if isRecording, CMTimeCompare(clipStartPTS, cutoff) < 0 {
      // 書き出し確定までは、クリップ開始以降の範囲をリングから上書き削除しない
      cutoff = clipStartPTS
    }
    ring.removeAll { CMTimeCompare($0.pts, cutoff) < 0 }

    if isRecording {
      if CMTimeCompare(pts, recordingEndPTS) <= 0 {
        appendToWriter(sample)
      } else {
        finishRecording()
      }
    }
  }

  private static func isKeyframe(_ sampleBuffer: CMSampleBuffer) -> Bool {
    guard let attachments = CMSampleBufferGetSampleAttachmentsArray(
      sampleBuffer,
      createIfNecessary: false
    ), CFArrayGetCount(attachments) > 0 else {
      return true
    }
    let dict = unsafeBitCast(
      CFArrayGetValueAtIndex(attachments, 0),
      to: CFDictionary.self
    )
    let key = Unmanaged.passUnretained(kCMSampleAttachmentKey_NotSync).toOpaque()
    guard let value = CFDictionaryGetValue(dict, key) else {
      return true
    }
    let notSync = unsafeBitCast(value, to: CFBoolean.self)
    return !CFBooleanGetValue(notSync)
  }

  // MARK: - 録画制御

  /// 動体検知時に呼ぶ。録画中でなければ検知前5秒から書き出し開始、
  /// 録画中なら終了時刻を延長する。
  func handleMotion(eventPTS: CMTime, eventDate: Date) {
    if isRecording {
      activityMotionCount += 1
      let extended = CMTimeAdd(eventPTS, CMTime(seconds: 10, preferredTimescale: 600))
      let cap = CMTimeAdd(clipStartPTS, CMTime(seconds: maxClipSeconds, preferredTimescale: 600))
      let candidate = CMTimeCompare(extended, cap) < 0 ? extended : cap
      if CMTimeCompare(candidate, recordingEndPTS) > 0 {
        recordingEndPTS = candidate
      }
      return
    }
    startRecording(eventPTS: eventPTS, eventDate: eventDate)
  }

  private func startRecording(eventPTS: CMTime, eventDate: Date) {
    // 検知の約5秒前以降で最初のキーフレームを探す。
    // 見つからなければリング内の最初のキーフレームを使う。
    let target = CMTimeSubtract(
      eventPTS,
      CMTime(seconds: preRollSeconds + 1.0, preferredTimescale: 600)
    )
    var startIndex: Int?
    for (index, sample) in ring.enumerated() where sample.isKeyframe {
      if CMTimeCompare(sample.pts, target) >= 0 {
        startIndex = index
        break
      }
      startIndex = index
    }
    guard let startIndex, startIndex < ring.count else {
      // 監視開始直後で検知前映像が未蓄積の場合は失敗ではなく静かに見送る
      // （次の検知で録画が始まる。失敗件数を水増ししない）。
      return
    }
    let first = ring[startIndex]
    guard let formatDescription = CMSampleBufferGetFormatDescription(first.buffer) else {
      delegate?.recorderDidFail(reason: "映像フォーマットを取得できませんでした")
      return
    }

    // 容量判定は追加後の見込みで行う: クリップ見込み約6MB分を先に空ける
    // （古い順、保護クリップは削除しない）。
    let estimatedClipBytes: Int64 = 6 * 1024 * 1024
    if capacityLimitBytes > estimatedClipBytes {
      store.enforceCapacity(limitBytes: capacityLimitBytes - estimatedClipBytes)
    }

    let tempURL = store.temporaryClipURL()
    do {
      let writer = try AVAssetWriter(url: tempURL, fileType: .mp4)
      let input = AVAssetWriterInput(
        mediaType: .video,
        outputSettings: nil,
        sourceFormatHint: formatDescription
      )
      input.expectsMediaDataInRealTime = true
      // 背面カメラの横向きバッファ（1280x720）を縦向き表示にする回転。
      // 縦持ちで背面カメラを録画したときの AVAssetTrack.preferredTransform は
      // (a=0, b=1, c=-1, d=0) で、これは rotationAngle = +π/2 と等しい。
      // プレビュー側の videoRotationAngle = 90 とも同じ向きになる。
      input.transform = CGAffineTransform(rotationAngle: .pi / 2)
      guard writer.canAdd(input) else {
        delegate?.recorderDidFail(reason: "書き出し入力を追加できませんでした")
        return
      }
      writer.add(input)
      guard writer.startWriting() else {
        delegate?.recorderDidFail(
          reason: "書き出しを開始できませんでした: \(writer.error?.localizedDescription ?? "不明")"
        )
        return
      }
      writer.startSession(atSourceTime: first.pts)

      self.writer = writer
      self.writerInput = input
      self.temporaryURL = tempURL
      self.eventDate = eventDate
      self.clipStartPTS = first.pts
      self.recordingEndPTS = CMTimeAdd(
        eventPTS,
        CMTime(seconds: postRollSeconds, preferredTimescale: 600)
      )
      self.lastAppendedPTS = .invalid
      self.droppedFrames = 0
      self.activityMotionCount = 1
      self.pendingAppend = []
      self.isRecording = true
      delegate?.recorderDidStartRecording()

      for sample in ring[startIndex...] {
        appendToWriter(sample)
      }
    } catch {
      delegate?.recorderDidFail(reason: "書き出し初期化に失敗しました: \(error.localizedDescription)")
    }
  }

  private func appendToWriter(_ sample: CompressedSample) {
    guard writer != nil else { return }
    // 保留分を先に書き出してから新しいサンプルを扱う（順序維持）
    flushPendingAppend()
    if !pendingAppend.isEmpty {
      pendingAppend.append(sample)
      return
    }
    appendOne(sample)
  }

  private func flushPendingAppend() {
    while let first = pendingAppend.first {
      if appendOne(first) {
        pendingAppend.removeFirst()
      } else {
        break
      }
    }
  }

  /// 1サンプルを書き出す。writer が受け付けられない間は false を返し保留に回す。
  /// 順序逆転サンプルと append 失敗は破棄して true（処理済み）を返す。
  @discardableResult
  private func appendOne(_ sample: CompressedSample) -> Bool {
    guard let input = writerInput, let writer else { return true }
    if writer.status == .failed {
      if isRecording {
        finishRecording()
      }
      return true
    }
    guard writer.status == .writing else { return true }
    // エンコード完了の非同期到着で、書き出し済みより古いPTSが後から来ることがある。
    // 順序逆転したサンプルを append すると writer が失敗し得るため捨てる。
    if lastAppendedPTS.isValid, CMTimeCompare(sample.pts, lastAppendedPTS) <= 0 {
      droppedFrames += 1
      return true
    }
    guard input.isReadyForMoreMediaData else {
      return false
    }
    if input.append(sample.buffer) {
      lastAppendedPTS = sample.pts
    } else {
      droppedFrames += 1
    }
    return true
  }

  /// 監視停止時などに、録画中なら即座に確定させる。
  /// completion は保存/失敗が確定し delegate 通知が終わった後に queue 上で呼ばれる。
  /// 録画中でなければ即座に呼ばれる。writer が応答しない場合に備え10秒で打ち切る。
  func finishIfRecording(completion: @escaping () -> Void) {
    if !isRecording && !isFinishing {
      completion()
      return
    }
    pendingFinishCompletions.append(completion)
    if isRecording {
      finishRecording()
    }
    queue.asyncAfter(deadline: .now() + 10.0) { [weak self] in
      self?.flushPendingFinishCompletions()
    }
  }

  private func flushPendingFinishCompletions() {
    let completions = pendingFinishCompletions
    pendingFinishCompletions = []
    for completion in completions {
      completion()
    }
  }

  private func finishRecording() {
    guard isRecording, let writer, let input = writerInput,
          let tempURL = temporaryURL, let eventDate else {
      isRecording = false
      flushPendingFinishCompletions()
      return
    }
    // 先に録画状態を落としてから保留分を書き出す（appendOne の失敗時再入防止）
    isRecording = false
    isFinishing = true
    flushPendingAppend()
    pendingAppend = []
    self.writer = nil
    self.writerInput = nil
    self.temporaryURL = nil
    self.eventDate = nil
    // 次の録画が始まって値がリセットされても混ざらないよう捕捉する
    let dropped = droppedFrames
    let motionCount = activityMotionCount

    input.markAsFinished()
    writer.finishWriting { [weak self] in
      guard let self else { return }
      self.queue.async {
        if writer.status == .completed {
          let finalURL = self.store.finalClipURL(eventDate: eventDate)
          do {
            if FileManager.default.fileExists(atPath: finalURL.path) {
              try FileManager.default.removeItem(at: finalURL)
            }
            try FileManager.default.moveItem(at: tempURL, to: finalURL)
            _ = self.store.makeThumbnail(for: finalURL)
            var clip = self.store.clipDictionary(for: finalURL)
            clip["droppedFrames"] = dropped
            clip["motionCount"] = motionCount
            self.delegate?.recorderDidSaveClip(clip)
          } catch {
            try? FileManager.default.removeItem(at: tempURL)
            self.delegate?.recorderDidFail(
              reason: "クリップ保存に失敗しました: \(error.localizedDescription)"
            )
          }
        } else {
          try? FileManager.default.removeItem(at: tempURL)
          self.delegate?.recorderDidFail(
            reason: "書き出しに失敗しました: \(writer.error?.localizedDescription ?? "不明")"
          )
        }
        self.isFinishing = false
        self.flushPendingFinishCompletions()
      }
    }
  }

  /// 監視開始時にリングを空にする（古い映像を持ち越さない）。
  func resetRing() {
    ring.removeAll()
  }
}
