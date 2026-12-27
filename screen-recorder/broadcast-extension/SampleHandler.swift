import ReplayKit
import AVFoundation
import CoreMedia

// Broadcast Upload Extension: ユーザーが明示的に開始したときだけ動く。
// 映像＋アプリ音声＋マイク音声を App Group 共有コンテナへ MP4 保存する。
final class SampleHandler: RPBroadcastSampleHandler {
    private let appGroup = "group.jp.allsunday1122.screenrec"
    private var writer: AVAssetWriter?
    private var videoInput: AVAssetWriterInput?
    private var appAudioInput: AVAssetWriterInput?
    private var segmentIndex = 0
    private var segmentStart = CMTime.zero
    private var finishingWriters: [AVAssetWriter] = []
    private var recordingsDir: URL?
    private var baseName = ""
    private var sessionStarted = false
    private var startTime = CMTime.zero
    private var outputURL: URL?

    override func broadcastStarted(withSetupInfo setupInfo: [String: NSObject]?) {
        guard let container = FileManager.default.containerURL(
            forSecurityApplicationGroupIdentifier: appGroup) else { return }
        let dir = container.appendingPathComponent("Recordings", isDirectory: true)
        try? FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true)
        recordingsDir = dir
        let fmt = DateFormatter()
        fmt.dateFormat = "yyyyMMdd-HHmmss"
        baseName = "rec-\(fmt.string(from: Date()))"
        segmentIndex = 0
        startSegment()
    }

    private func startSegment() {
        guard let dir = recordingsDir else { return }
        segmentIndex += 1
        let url = dir.appendingPathComponent(String(format: "%@-%03d.mp4", baseName, segmentIndex))
        outputURL = url
        writer = try? AVAssetWriter(outputURL: url, fileType: .mp4)
        videoInput = nil
        appAudioInput = nil
        sessionStarted = false
    }

    // 30秒ごとにファイルを確定する。途中で落ちても確定済み分は残る。
    private func rotateSegment() {
        guard let old = writer, old.status == .writing else { startSegment(); return }
        videoInput?.markAsFinished()
        appAudioInput?.markAsFinished()
        finishingWriters.append(old)
        old.finishWriting { [weak self] in
            self?.finishingWriters.removeAll { $0 === old }
        }
        startSegment()
    }

    override func broadcastPaused() {}
    override func broadcastResumed() {}

    override func broadcastFinished() {
        guard let writer, writer.status == .writing else { return }
        videoInput?.markAsFinished()
        appAudioInput?.markAsFinished()
        let sem = DispatchSemaphore(value: 0)
        writer.finishWriting { sem.signal() }
        _ = sem.wait(timeout: .now() + 8)
    }

    private func setupInputs(videoBuffer: CMSampleBuffer) {
        guard let writer, videoInput == nil,
              let format = CMSampleBufferGetFormatDescription(videoBuffer) else { return }
        let dims = CMVideoFormatDescriptionGetDimensions(format)
        // 低画質優先: 長辺854px（480p相当）へ縮小、約0.8Mbps
        let scale = min(1.0, 854.0 / Double(max(dims.width, dims.height)))
        let outW = max(2, Int(Double(dims.width) * scale) / 2 * 2)
        let outH = max(2, Int(Double(dims.height) * scale) / 2 * 2)
        let videoSettings: [String: Any] = [
            AVVideoCodecKey: AVVideoCodecType.h264,
            AVVideoWidthKey: outW,
            AVVideoHeightKey: outH,
            AVVideoCompressionPropertiesKey: [
                AVVideoAverageBitRateKey: 800_000,
                AVVideoExpectedSourceFrameRateKey: 30,
                AVVideoMaxKeyFrameIntervalKey: 60,
            ],
        ]
        let v = AVAssetWriterInput(mediaType: .video, outputSettings: videoSettings)
        v.expectsMediaDataInRealTime = true
        if writer.canAdd(v) { writer.add(v) }
        videoInput = v

        let audioSettings: [String: Any] = [
            AVFormatIDKey: kAudioFormatMPEG4AAC,
            AVSampleRateKey: 44100,
            AVNumberOfChannelsKey: 2,
            AVEncoderBitRateKey: 64_000,
        ]
        let a = AVAssetWriterInput(mediaType: .audio, outputSettings: audioSettings)
        a.expectsMediaDataInRealTime = true
        if writer.canAdd(a) { writer.add(a) }
        appAudioInput = a

    }

    override func processSampleBuffer(_ sampleBuffer: CMSampleBuffer, with sampleBufferType: RPSampleBufferType) {
        guard let writer else { return }
        switch sampleBufferType {
        case .video:
            let pts = CMSampleBufferGetPresentationTimeStamp(sampleBuffer)
            if sessionStarted && CMTimeGetSeconds(pts - segmentStart) >= 30 {
                rotateSegment()
            }
            guard let writer else { return }
            if videoInput == nil { setupInputs(videoBuffer: sampleBuffer) }
            if !sessionStarted {
                guard writer.startWriting() else { return }
                startTime = pts
                segmentStart = pts
                writer.startSession(atSourceTime: startTime)
                sessionStarted = true
            }
            if let input = videoInput, input.isReadyForMoreMediaData {
                input.append(sampleBuffer)
            }
        case .audioApp:
            guard sessionStarted,
                  CMSampleBufferGetPresentationTimeStamp(sampleBuffer) >= startTime,
                  let input = appAudioInput, input.isReadyForMoreMediaData else { return }
            input.append(sampleBuffer)
        case .audioMic:
            break // マイクは録らない（アプリ音声のみ）
        @unknown default:
            break
        }
    }
}
