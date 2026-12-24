import AVFoundation
import ExpoModulesCore
import UIKit

public final class MotionCameraModule: Module {
  public func definition() -> ModuleDefinition {
    Name("MotionCamera")

    Events(
      "onStateChanged",
      "onMotionDetected",
      "onClipSaved",
      "onClipFailed",
      "onInterruption"
    )

    OnCreate {
      CameraEngine.shared.eventHandler = { [weak self] name, body in
        self?.sendEvent(name, body)
      }
    }

    OnDestroy {
      CameraEngine.shared.eventHandler = nil
    }

    Function("getCameraPermissionStatus") { () -> String in
      CameraEngine.shared.permissionStatus()
    }

    AsyncFunction("requestCameraPermission") { (promise: Promise) in
      CameraEngine.shared.requestPermission { granted in
        promise.resolve(granted)
      }
    }

    Function("startPreview") {
      CameraEngine.shared.startPreview()
    }

    Function("startMonitoring") { (sensitivity: String, dimScreen: Bool) in
      CameraEngine.shared.startMonitoring(
        sensitivity: Sensitivity(rawValue: sensitivity) ?? .medium,
        dimScreen: dimScreen
      )
    }

    Function("setSensitivity") { (sensitivity: String) in
      CameraEngine.shared.setSensitivity(Sensitivity(rawValue: sensitivity) ?? .medium)
    }

    Function("setDetectionTuning") { (comparisonIntervalSec: Double, requiredConsecutiveCount: Int) in
      CameraEngine.shared.setDetectionTuning(
        comparisonIntervalSec: comparisonIntervalSec,
        requiredConsecutiveCount: requiredConsecutiveCount
      )
    }

    AsyncFunction("stopMonitoring") { (promise: Promise) in
      CameraEngine.shared.stopMonitoring { report in
        promise.resolve(report)
      }
    }

    Function("getReport") { () -> [String: Any] in
      CameraEngine.shared.currentReport()
    }

    Function("getSettings") { () -> [String: Any] in
      CameraEngine.shared.currentSettings()
    }

    Function("getSetupInfo") { () -> [String: Any] in
      CameraEngine.shared.setupInfo()
    }

    // 検知エリアはプレビュー表示（縦向き）の正規化座標で受け取る
    Function("setDetectionArea") { (x: Double, y: Double, width: Double, height: Double) in
      let clampedX = min(max(x, 0), 1)
      let clampedY = min(max(y, 0), 1)
      let clampedWidth = min(max(width, 0.05), 1 - clampedX)
      let clampedHeight = min(max(height, 0.05), 1 - clampedY)
      CameraEngine.shared.setDetectionArea(
        DetectionArea(x: clampedX, y: clampedY, width: clampedWidth, height: clampedHeight)
      )
    }

    Function("clearDetectionArea") {
      CameraEngine.shared.setDetectionArea(nil)
    }

    Function("listClips") { () -> [[String: Any]] in
      ClipStore.shared.listClips()
    }

    Function("deleteClip") { (id: String) -> Bool in
      ClipStore.shared.deleteClip(id: id)
    }

    Function("setClipProtected") { (id: String, protected: Bool) -> Bool in
      ClipStore.shared.setProtected(id: id, protected: protected)
    }

    Function("getStorageInfo") { () -> [String: Any] in
      CameraEngine.shared.storageInfo()
    }

    Function("setCapacityLimit") { (bytes: Double) -> [String: Any] in
      CameraEngine.shared.setCapacityLimit(Int64(bytes))
    }

    View(MotionCameraPreviewView.self) {}
  }
}

/// カメラプレビュー用ネイティブビュー。
/// 検知エリアのドラッグ選択と座標を一致させるため resizeAspect（全体表示）にする。
/// JS 側は 9:16 の映像矩形を計算してオーバーレイを重ねる。
final class MotionCameraPreviewView: ExpoView {
  private let previewLayer = AVCaptureVideoPreviewLayer(session: CameraEngine.shared.session)

  required init(appContext: AppContext? = nil) {
    super.init(appContext: appContext)
    backgroundColor = .black
    previewLayer.videoGravity = .resizeAspect
    layer.addSublayer(previewLayer)
  }

  override func layoutSubviews() {
    super.layoutSubviews()
    previewLayer.frame = bounds
    if let connection = previewLayer.connection {
      if #available(iOS 17.0, *) {
        if connection.isVideoRotationAngleSupported(90) {
          connection.videoRotationAngle = 90
        }
      } else if connection.isVideoOrientationSupported {
        connection.videoOrientation = .portrait
      }
    }
  }

  override func didMoveToWindow() {
    super.didMoveToWindow()
    if window != nil {
      CameraEngine.shared.startPreview()
    }
  }
}
