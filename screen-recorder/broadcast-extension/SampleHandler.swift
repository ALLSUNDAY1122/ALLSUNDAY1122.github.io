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
    private var micInput: AVAssetWriterInput?
    private var sessionStarted = false
    private var startTime = CMTime.zero
    private var outputURL: URL?

    override func broadcastStarted(withSetupInfo setupInfo: [String: NSObject]?) {
        guard let container = FileManager.default.containerURL(
            forSecurityApplicationGroupIdentifier: appGroup) else { return }
        let dir = container.appendingPathComponent("Recordings", isDirectory: true)
        try? FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true)
        let fmt = DateFormatter()
        fmt.dateFormat = "yyyyMMdd-HHmmss"
        let url = dir.appendingPathComponent("rec-\(fmt.string(from: Date())).mp4")
        outputURL = url
        writer = try? AVAssetWriter(outputURL: url, fileType: .mp4)
    }

    override func broadcastPaused() {}
    override func broadcastResumed() {}

    override func broadcastFinished() {
        guard let writer, writer.status == .writing else { return }
        videoInput?.markAsFinished()
        appAudioInput?.markAsFinished()
        micInput?.markAsFinished()
        let sem = DispatchSemaphore(value: 0)
        writer.finishWriting { sem.signal() }
        _ = sem.wait(timeout: .now() + 8)
    }

    private func setupInputs(videoBuffer: CMSampleBuffer) {
        guard let writer, videoInput == nil,
              let format = CMSampleBufferGetFormatDescription(videoBuffer) else { return }
        let dims = CMVideoFormatDescriptionGetDimensions(format)
        let videoSettings: [String: Any] = [
            AVVideoCodecKey: AVVideoCodecType.h264,
            AVVideoWidthKey: Int(dims.width),
            AVVideoHeightKey: Int(dims.height),
            AVVideoCompressionPropertiesKey: [
                AVVideoAverageBitRateKey: 6_000_000,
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
            AVEncoderBitRateKey: 128_000,
        ]
        let a = AVAssetWriterInput(mediaType: .audio, outputSettings: audioSettings)
        a.expectsMediaDataInRealTime = true
        if writer.canAdd(a) { writer.add(a) }
        appAudioInput = a

        let m = AVAssetWriterInput(mediaType: .audio, outputSettings: audioSettings)
        m.expectsMediaDataInRealTime = true
        if writer.canAdd(m) { writer.add(m) }
        micInput = m
    }

    override func processSampleBuffer(_ sampleBuffer: CMSampleBuffer, with sampleBufferType: RPSampleBufferType) {
        guard let writer else { return }
        switch sampleBufferType {
        case .video:
            if videoInput == nil { setupInputs(videoBuffer: sampleBuffer) }
            if !sessionStarted {
                guard writer.startWriting() else { return }
                startTime = CMSampleBufferGetPresentationTimeStamp(sampleBuffer)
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
            guard sessionStarted,
                  CMSampleBufferGetPresentationTimeStamp(sampleBuffer) >= startTime,
                  let input = micInput, input.isReadyForMoreMediaData else { return }
            input.append(sampleBuffer)
        @unknown default:
            break
        }
    }
}
