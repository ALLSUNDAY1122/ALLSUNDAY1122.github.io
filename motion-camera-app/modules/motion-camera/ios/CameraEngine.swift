import AVFoundation
import Foundation
import UIKit

/// カメラ取得・検知・録画の統括。シングルトン。
/// 映像は端末外へ送信しない。マイクは使わない（無音）。
///
/// スレッド方針: 状態はすべて captureQueue 上で直列に扱う。
/// JS からの同期取得（getReport 等）は captureQueue.sync で読む。
/// 稼働時間・検知間隔は単調時計（systemUptime）で測り、壁時計は表示用にだけ使う。
final class CameraEngine: NSObject {
  static let shared = CameraEngine()

  private enum DefaultsKey {
    static let sensitivity = "motioncamera.sensitivity"
    static let capacityLimitBytes = "motioncamera.capacityLimitBytes"
    static let areaX = "motioncamera.area.x"
    static let areaY = "motioncamera.area.y"
    static let areaWidth = "motioncamera.area.width"
    static let areaHeight = "motioncamera.area.height"
    static let hasArea = "motioncamera.area.hasArea"
    static let comparisonIntervalSec = "motioncamera.detection.comparisonIntervalSec"
    static let requiredConsecutiveCount = "motioncamera.detection.requiredConsecutiveCount"
    static let monitoringActive = "motioncamera.session.active"
    static let monitoringStartedAt = "motioncamera.session.startedAt"
  }

  /// JSへ送るイベント。モジュール側で設定する。
  private let eventHandlerLock = NSLock()
  private var _eventHandler: ((String, [String: Any]) -> Void)?
  var eventHandler: ((String, [String: Any]) -> Void)? {
    get {
      eventHandlerLock.lock()
      defer { eventHandlerLock.unlock() }
      return _eventHandler
    }
    set {
      eventHandlerLock.lock()
      _eventHandler = newValue
      eventHandlerLock.unlock()
    }
  }

  let session = AVCaptureSession()
  private let captureQueue = DispatchQueue(label: "jp.allsunday1122.motioncamera.capture")
  private let detector = MotionDetector()
  private lazy var recorder = ClipRecorder(queue: captureQueue)
  private let store = ClipStore.shared
  private let defaults = UserDefaults.standard

  private var configured = false
  private(set) var isMonitoring = false
  private var savedBrightness: CGFloat?

  /// 容量上限（既定2GB）。永続化し、再起動後も復元する。captureQueue 上で扱う。
  private var capacityLimitBytes: Int64 = 2 * 1024 * 1024 * 1024

  // 監視セッションの統計（レポート用）
  private var monitoringStartedAt: Date?
  private var monitoringStartedUptime: TimeInterval = 0
  private var detectionCount = 0
  private var savedCount = 0
  private var failedCount = 0
  private var interruptions: [String] = []
  /// 8時間検証用統計: 録画開始回数・最終フレーム受信時刻・エラー履歴（直近10件）
  private var recordingStartCount = 0
  private var lastFrameAt: Date?
  private var errorHistory: [(timestamp: Date, reason: String)] = []
  private var lastMotionEventSentUptime: TimeInterval = 0

  // 設置テスト（監視していないプレビュー中の検知反応）
  private var testDetectionCount = 0
  private var lastTestDetectionAt: Date?
  private var lastTestDetectionUptime: TimeInterval = 0

  /// このプロセスで監視を開始したか（異常終了判定用）
  private var didStartMonitoringThisProcess = false
  private var abnormalTerminationRecorded = false

  private override init() {
    super.init()
    restoreSettings()
    recorder.delegate = self
    recorder.capacityLimitBytes = capacityLimitBytes
    observeSessionNotifications()
  }

  // MARK: - 設定の永続化・復元

  private func restoreSettings() {
    if let raw = defaults.string(forKey: DefaultsKey.sensitivity),
       let sensitivity = Sensitivity(rawValue: raw) {
      detector.sensitivity = sensitivity
    }
    let storedCapacity = defaults.object(forKey: DefaultsKey.capacityLimitBytes) as? NSNumber
    if let storedCapacity, storedCapacity.int64Value > 0 {
      capacityLimitBytes = storedCapacity.int64Value
    }
    if let storedInterval = defaults.object(forKey: DefaultsKey.comparisonIntervalSec) as? NSNumber {
      detector.comparisonIntervalSec = min(max(storedInterval.doubleValue, 0), 5)
    }
    let storedConsecutive = defaults.integer(forKey: DefaultsKey.requiredConsecutiveCount)
    if storedConsecutive > 0 {
      detector.requiredConsecutiveCount = min(max(storedConsecutive, 1), 5)
    }
    if defaults.bool(forKey: DefaultsKey.hasArea) {
      detector.area = DetectionArea(
        x: defaults.double(forKey: DefaultsKey.areaX),
        y: defaults.double(forKey: DefaultsKey.areaY),
        width: defaults.double(forKey: DefaultsKey.areaWidth),
        height: defaults.double(forKey: DefaultsKey.areaHeight)
      )
    }
  }

  /// 現在の設定（感度・エリア・容量上限）。JS の初期表示復元用。
  func currentSettings() -> [String: Any] {
    captureQueue.sync {
      var dict: [String: Any] = [
        "sensitivity": detector.sensitivity.rawValue,
        "capacityLimitBytes": Int(capacityLimitBytes),
        "comparisonIntervalSec": detector.comparisonIntervalSec,
        "requiredConsecutiveCount": detector.requiredConsecutiveCount,
        "hasArea": detector.area != nil
      ]
      if let area = detector.area {
        dict["areaX"] = area.x
        dict["areaY"] = area.y
        dict["areaWidth"] = area.width
        dict["areaHeight"] = area.height
      }
      return dict
    }
  }

  func setDetectionArea(_ area: DetectionArea?) {
    captureQueue.async {
      self.detector.area = area
      self.detector.reset()
      if let area {
        self.defaults.set(true, forKey: DefaultsKey.hasArea)
        self.defaults.set(area.x, forKey: DefaultsKey.areaX)
        self.defaults.set(area.y, forKey: DefaultsKey.areaY)
        self.defaults.set(area.width, forKey: DefaultsKey.areaWidth)
        self.defaults.set(area.height, forKey: DefaultsKey.areaHeight)
      } else {
        self.defaults.set(false, forKey: DefaultsKey.hasArea)
      }
    }
  }

  func capacityLimit() -> Int64 {
    captureQueue.sync { capacityLimitBytes }
  }

  /// 容量上限を変更し、超過分を古い順（保護クリップを除く）に削除して保存情報を返す。
  func setCapacityLimit(_ bytes: Int64) -> [String: Any] {
    captureQueue.sync {
      capacityLimitBytes = bytes
      recorder.capacityLimitBytes = bytes
      defaults.set(NSNumber(value: bytes), forKey: DefaultsKey.capacityLimitBytes)
      store.enforceCapacity(limitBytes: bytes)
      return store.storageInfo(limitBytes: bytes)
    }
  }

  func storageInfo() -> [String: Any] {
    captureQueue.sync {
      store.storageInfo(limitBytes: capacityLimitBytes)
    }
  }

  // MARK: - 権限・プレビュー

  func permissionStatus() -> String {
    switch AVCaptureDevice.authorizationStatus(for: .video) {
    case .authorized: return "authorized"
    case .notDetermined: return "notDetermined"
    case .denied: return "denied"
    case .restricted: return "restricted"
    @unknown default: return "unknown"
    }
  }

  func requestPermission(completion: @escaping (Bool) -> Void) {
    AVCaptureDevice.requestAccess(for: .video) { granted in
      if granted {
        self.startPreview()
      }
      completion(granted)
    }
  }

  /// プレビュー用にセッションを開始する（監視は別途 startMonitoring）。
  /// プレビュー中も検知器は回し、設置テスト（明るさ・検知反応）に使う。録画はしない。
  func startPreview() {
    guard AVCaptureDevice.authorizationStatus(for: .video) == .authorized else { return }
    captureQueue.async {
      self.configureIfNeeded()
      if !self.session.isRunning {
        self.session.startRunning()
      }
    }
  }

  private func configureIfNeeded() {
    guard !configured else { return }
    session.beginConfiguration()
    if session.canSetSessionPreset(.hd1280x720) {
      session.sessionPreset = .hd1280x720
    } else if session.canSetSessionPreset(.high) {
      session.sessionPreset = .high
    }

    guard let device = AVCaptureDevice.default(
      .builtInWideAngleCamera,
      for: .video,
      position: .back
    ), let input = try? AVCaptureDeviceInput(device: device),
       session.canAddInput(input) else {
      session.commitConfiguration()
      recordInterruption("背面カメラを初期化できませんでした")
      return
    }
    session.addInput(input)

    // 発熱・消費電力対策として15fpsに制限する
    if device.activeFormat.videoSupportedFrameRateRanges.contains(where: {
      $0.minFrameRate <= 15 && $0.maxFrameRate >= 15
    }) {
      do {
        try device.lockForConfiguration()
        device.activeVideoMinFrameDuration = CMTime(value: 1, timescale: 15)
        device.activeVideoMaxFrameDuration = CMTime(value: 1, timescale: 15)
        device.unlockForConfiguration()
      } catch {
        // フレームレート制限に失敗しても監視自体は続行する
      }
    }

    let output = AVCaptureVideoDataOutput()
    output.videoSettings = [
      kCVPixelBufferPixelFormatTypeKey as String: kCVPixelFormatType_420YpCbCr8BiPlanarVideoRange
    ]
    output.alwaysDiscardsLateVideoFrames = true
    output.setSampleBufferDelegate(self, queue: captureQueue)
    if session.canAddOutput(output) {
      session.addOutput(output)
    }
    session.commitConfiguration()
    configured = true
  }

  // MARK: - 監視制御

  func startMonitoring(sensitivity: Sensitivity, dimScreen: Bool) {
    startPreview()
    captureQueue.async {
      self.detector.sensitivity = sensitivity
      self.defaults.set(sensitivity.rawValue, forKey: DefaultsKey.sensitivity)
      self.detector.reset()
      self.recorder.resetRing()
      let startedAt = Date()
      self.monitoringStartedAt = startedAt
      self.monitoringStartedUptime = ProcessInfo.processInfo.systemUptime
      self.detectionCount = 0
      self.savedCount = 0
      self.failedCount = 0
      self.interruptions = []
      self.recordingStartCount = 0
      self.errorHistory = []
      self.isMonitoring = true
      self.didStartMonitoringThisProcess = true
      // 異常終了検出用: 正常停止で false に戻す。kill されると true のまま残る。
      self.defaults.set(true, forKey: DefaultsKey.monitoringActive)
      self.defaults.set(
        startedAt.timeIntervalSince1970,
        forKey: DefaultsKey.monitoringStartedAt
      )
      self.store.appendLedger([
        "type": "monitoringStarted",
        "sensitivity": sensitivity.rawValue
      ])
      self.sendState()
    }
    DispatchQueue.main.async {
      UIApplication.shared.isIdleTimerDisabled = true
      if dimScreen {
        self.savedBrightness = UIScreen.main.brightness
        UIScreen.main.brightness = 0.15
      }
    }
  }

  func setSensitivity(_ sensitivity: Sensitivity) {
    captureQueue.async {
      self.detector.sensitivity = sensitivity
      self.defaults.set(sensitivity.rawValue, forKey: DefaultsKey.sensitivity)
    }
  }

  /// 比較間隔と連続判定回数を変更し永続化する。基準フレームは取り直す。
  func setDetectionTuning(comparisonIntervalSec: Double, requiredConsecutiveCount: Int) {
    captureQueue.async {
      let interval = min(max(comparisonIntervalSec, 0), 5)
      let consecutive = min(max(requiredConsecutiveCount, 1), 5)
      self.detector.comparisonIntervalSec = interval
      self.detector.requiredConsecutiveCount = consecutive
      self.detector.reset()
      self.defaults.set(interval, forKey: DefaultsKey.comparisonIntervalSec)
      self.defaults.set(consecutive, forKey: DefaultsKey.requiredConsecutiveCount)
    }
  }

  /// 監視を停止し、録画中のクリップを確定させてからレポートを返す。
  func stopMonitoring(completion: @escaping ([String: Any]) -> Void) {
    DispatchQueue.main.async {
      UIApplication.shared.isIdleTimerDisabled = false
      if let saved = self.savedBrightness {
        UIScreen.main.brightness = saved
        self.savedBrightness = nil
      }
    }
    captureQueue.async {
      self.isMonitoring = false
      self.recorder.finishIfRecording {
        // ここは captureQueue 上。保存/失敗の確定後に呼ばれる。
        self.defaults.set(false, forKey: DefaultsKey.monitoringActive)
        self.store.appendLedger([
          "type": "monitoringStopped",
          "detectionCount": self.detectionCount,
          "savedCount": self.savedCount,
          "failedCount": self.failedCount
        ])
        self.sendState()
        completion(self.reportDictionary(endedAt: Date()))
      }
    }
  }

  func currentReport() -> [String: Any] {
    captureQueue.sync {
      reportDictionary(endedAt: isMonitoring ? nil : Date())
    }
  }

  /// 前回監視が正常終了しなかったか（このプロセスで監視を開始しておらず、
  /// 前回の active フラグが残っている場合）。
  private func previousAbnormalTermination() -> (Bool, Date?) {
    guard !didStartMonitoringThisProcess,
          defaults.bool(forKey: DefaultsKey.monitoringActive) else {
      return (false, nil)
    }
    let started = defaults.double(forKey: DefaultsKey.monitoringStartedAt)
    let date = started > 0 ? Date(timeIntervalSince1970: started) : nil
    if !abnormalTerminationRecorded {
      abnormalTerminationRecorded = true
      store.appendLedger([
        "type": "abnormalTerminationDetected",
        "previousStartedAt": date.map { Int($0.timeIntervalSince1970 * 1000) } ?? 0
      ])
    }
    return (true, date)
  }

  private func reportDictionary(endedAt: Date?) -> [String: Any] {
    // 稼働時間は単調時計で測る（壁時計の変更に影響されない）
    let elapsed = monitoringStartedAt == nil
      ? 0
      : max(0, ProcessInfo.processInfo.systemUptime - monitoringStartedUptime)
    let (abnormal, previousStarted) = previousAbnormalTermination()
    var dict: [String: Any] = [
      "monitoring": isMonitoring,
      "recording": recorder.isRecording,
      "detectionCount": detectionCount,
      "savedCount": savedCount,
      "failedCount": failedCount,
      "interruptions": interruptions,
      "recordingStartCount": recordingStartCount,
      "errorHistory": errorHistory.map {
        [
          "timestamp": Int($0.timestamp.timeIntervalSince1970 * 1000),
          "reason": $0.reason
        ] as [String: Any]
      },
      "detectionScore": detector.lastScore,
      "comparisonIntervalSec": detector.comparisonIntervalSec,
      "requiredConsecutiveCount": detector.requiredConsecutiveCount,
      "elapsedSec": elapsed,
      "previousAbnormalTermination": abnormal
    ]
    if let started = monitoringStartedAt {
      dict["startedAt"] = Int(started.timeIntervalSince1970 * 1000)
    }
    if let endedAt {
      dict["endedAt"] = Int(endedAt.timeIntervalSince1970 * 1000)
    }
    if let previousStarted {
      dict["previousStartedAt"] = Int(previousStarted.timeIntervalSince1970 * 1000)
    }
    if let lastFrameAt {
      dict["lastFrameAt"] = Int(lastFrameAt.timeIntervalSince1970 * 1000)
    }
    return dict
  }

  /// 設置テスト情報: 明るさ・空き容量・テスト検知の反応。
  func setupInfo() -> [String: Any] {
    captureQueue.sync {
      let info = store.storageInfo(limitBytes: capacityLimitBytes)
      var dict: [String: Any] = [
        "meanLuminance": detector.lastMeanLuminance,
        "freeBytes": info["freeBytes"] ?? 0,
        "usedBytes": info["usedBytes"] ?? 0,
        "limitBytes": info["limitBytes"] ?? 0,
        "testDetectionCount": testDetectionCount
      ]
      if let lastTestDetectionAt {
        dict["lastTestDetectionAt"] = Int(lastTestDetectionAt.timeIntervalSince1970 * 1000)
      }
      return dict
    }
  }

  private func sendState() {
    eventHandler?("onStateChanged", [
      "monitoring": isMonitoring,
      "recording": recorder.isRecording,
      "detectionCount": detectionCount,
      "detectionScore": detector.lastScore
    ])
  }

  /// エラー履歴へ追加する（直近10件）。captureQueue 上で呼ぶこと。
  private func recordError(_ reason: String) {
    errorHistory.append((timestamp: Date(), reason: reason))
    if errorHistory.count > 10 {
      errorHistory.removeFirst(errorHistory.count - 10)
    }
  }

  private func recordInterruption(_ reason: String) {
    recordError(reason)
    let formatter = DateFormatter()
    formatter.dateFormat = "HH:mm:ss"
    let entry = "\(formatter.string(from: Date())) \(reason)"
    interruptions.append(entry)
    eventHandler?("onInterruption", [
      "reason": reason,
      "timestamp": Int(Date().timeIntervalSince1970 * 1000)
    ])
  }

  // MARK: - セッション通知

  private func observeSessionNotifications() {
    let center = NotificationCenter.default
    center.addObserver(
      forName: AVCaptureSession.wasInterruptedNotification,
      object: session,
      queue: nil
    ) { [weak self] notification in
      guard let self else { return }
      var reason = "カメラセッションが中断されました"
      if let value = notification.userInfo?[AVCaptureSessionInterruptionReasonKey] as? Int,
         let interruptionReason = AVCaptureSession.InterruptionReason(rawValue: value) {
        switch interruptionReason {
        case .videoDeviceNotAvailableInBackground:
          reason = "アプリがバックグラウンドになりカメラが停止しました"
        case .audioDeviceInUseByAnotherClient:
          reason = "音声デバイスが他で使用中です"
        case .videoDeviceInUseByAnotherClient:
          reason = "カメラが他で使用中です"
        case .videoDeviceNotAvailableWithMultipleForegroundApps:
          reason = "複数アプリ表示のためカメラが使えません"
        case .videoDeviceNotAvailableDueToSystemPressure:
          reason = "システム負荷（発熱等）でカメラが停止しました"
        @unknown default:
          break
        }
      }
      self.captureQueue.async { self.recordInterruption(reason) }
    }
    center.addObserver(
      forName: AVCaptureSession.interruptionEndedNotification,
      object: session,
      queue: nil
    ) { [weak self] _ in
      guard let self else { return }
      self.captureQueue.async {
        self.recordInterruption("カメラセッションが再開しました")
        self.detector.reset()
      }
    }
    center.addObserver(
      forName: AVCaptureSession.runtimeErrorNotification,
      object: session,
      queue: nil
    ) { [weak self] notification in
      guard let self else { return }
      let error = notification.userInfo?[AVCaptureSessionErrorKey] as? Error
      self.captureQueue.async {
        self.recordInterruption(
          "カメラエラー: \(error?.localizedDescription ?? "不明")"
        )
        if self.isMonitoring, !self.session.isRunning {
          self.session.startRunning()
        }
      }
    }
    center.addObserver(
      forName: ProcessInfo.thermalStateDidChangeNotification,
      object: nil,
      queue: nil
    ) { [weak self] _ in
      guard let self else { return }
      let state = ProcessInfo.processInfo.thermalState
      if state == .serious || state == .critical {
        self.captureQueue.async {
          self.recordInterruption(
            "端末が高温状態です（thermalState=\(state == .critical ? "critical" : "serious")）"
          )
        }
      }
    }
  }
}

// MARK: - フレーム受信

extension CameraEngine: AVCaptureVideoDataOutputSampleBufferDelegate {
  func captureOutput(
    _ output: AVCaptureOutput,
    didOutput sampleBuffer: CMSampleBuffer,
    from connection: AVCaptureConnection
  ) {
    guard let pixelBuffer = CMSampleBufferGetImageBuffer(sampleBuffer) else { return }
    lastFrameAt = Date()
    let pts = CMSampleBufferGetPresentationTimeStamp(sampleBuffer)
    let detected = detector.process(
      pixelBuffer: pixelBuffer,
      uptime: ProcessInfo.processInfo.systemUptime
    )

    guard isMonitoring else {
      // 設置テスト: プレビュー中の検知反応を記録する（録画はしない）。
      // 連続した動きは1回の反応として数える（2秒空いたら次を数える）。
      if detected {
        let now = ProcessInfo.processInfo.systemUptime
        lastTestDetectionAt = Date()
        if now - lastTestDetectionUptime >= 2.0 {
          testDetectionCount += 1
        }
        lastTestDetectionUptime = now
      }
      return
    }

    recorder.encode(pixelBuffer: pixelBuffer, pts: pts)

    if detected {
      detectionCount += 1
      recorder.handleMotion(eventPTS: pts, eventDate: Date())
      // JSへの通知は1秒に1回まで（録画延長は毎回行う）。間隔は単調時計で測る。
      let now = ProcessInfo.processInfo.systemUptime
      if now - lastMotionEventSentUptime >= 1.0 {
        lastMotionEventSentUptime = now
        eventHandler?("onMotionDetected", [
          "timestamp": Int(Date().timeIntervalSince1970 * 1000),
          "detectionCount": detectionCount
        ])
      }
    }
  }
}

// MARK: - 録画結果

extension CameraEngine: ClipRecorderDelegate {
  func recorderDidStartRecording() {
    recordingStartCount += 1
    sendState()
  }

  func recorderDidSaveClip(_ clip: [String: Any]) {
    savedCount += 1
    store.appendLedger([
      "type": "clipSaved",
      "id": clip["id"] ?? "",
      "sizeBytes": clip["sizeBytes"] ?? 0,
      "durationSec": clip["durationSec"] ?? 0,
      "motionCount": clip["motionCount"] ?? 0,
      "droppedFrames": clip["droppedFrames"] ?? 0
    ])
    store.enforceCapacity(limitBytes: capacityLimitBytes)
    eventHandler?("onClipSaved", clip)
    sendState()
  }

  func recorderDidFail(reason: String) {
    failedCount += 1
    recordError(reason)
    store.appendLedger([
      "type": "clipFailed",
      "reason": reason
    ])
    eventHandler?("onClipFailed", [
      "reason": reason,
      "timestamp": Int(Date().timeIntervalSince1970 * 1000)
    ])
    sendState()
  }
}
