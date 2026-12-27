import ExpoModulesCore
import ReplayKit
import AVFoundation
import AVKit
import Photos
import UIKit

public class ScreenRecorderModule: Module {
    private let appGroup = "group.jp.allsunday1122.screenrec"

    private func recordingsDir() -> URL? {
        FileManager.default.containerURL(forSecurityApplicationGroupIdentifier: appGroup)?
            .appendingPathComponent("Recordings", isDirectory: true)
    }

    public func definition() -> ModuleDefinition {
        Name("ScreenRecorder")

        AsyncFunction("listRecordings") { () -> [[String: Any]] in
            guard let dir = self.recordingsDir() else { return [] }
            let files = (try? FileManager.default.contentsOfDirectory(
                at: dir, includingPropertiesForKeys: [.fileSizeKey, .creationDateKey])) ?? []
            return files
                .filter { $0.pathExtension == "mp4" }
                .sorted { $0.lastPathComponent > $1.lastPathComponent }
                .map { url in
                    let values = try? url.resourceValues(forKeys: [.fileSizeKey, .creationDateKey])
                    return [
                        "name": url.lastPathComponent,
                        "path": url.path,
                        "size": values?.fileSize ?? 0,
                        "createdAt": (values?.creationDate ?? Date()).timeIntervalSince1970,
                    ]
                }
        }

        AsyncFunction("deleteRecording") { (path: String) in
            try FileManager.default.removeItem(atPath: path)
        }

        AsyncFunction("playRecording") { (path: String) in
            DispatchQueue.main.async {
                let player = AVPlayer(url: URL(fileURLWithPath: path))
                let vc = AVPlayerViewController()
                vc.player = player
                UIApplication.shared.connectedScenes
                    .compactMap { $0 as? UIWindowScene }
                    .flatMap { $0.windows }
                    .first { $0.isKeyWindow }?
                    .rootViewController?
                    .present(vc, animated: true) { player.play() }
            }
        }

        AsyncFunction("saveToPhotos") { (path: String, promise: Promise) in
            PHPhotoLibrary.requestAuthorization(for: .addOnly) { status in
                guard status == .authorized || status == .limited else {
                    promise.reject("PERMISSION", "写真ライブラリへの保存が許可されていません")
                    return
                }
                PHPhotoLibrary.shared().performChanges({
                    PHAssetCreationRequest.creationRequestForAssetFromVideo(
                        atFileURL: URL(fileURLWithPath: path))
                }) { success, error in
                    if success {
                        promise.resolve(true)
                    } else {
                        promise.reject("SAVE_FAILED", error?.localizedDescription ?? "保存に失敗しました")
                    }
                }
            }
        }

        View(BroadcastPickerNativeView.self) {}
    }
}

class BroadcastPickerNativeView: ExpoView {
    private let picker = RPSystemBroadcastPickerView()

    required init(appContext: AppContext? = nil) {
        super.init(appContext: appContext)
        picker.preferredExtension = "jp.allsunday1122.screenrec.broadcast"
        picker.showsMicrophoneButton = false
        picker.backgroundColor = .systemRed
        picker.layer.cornerRadius = 12
        picker.clipsToBounds = true
        addSubview(picker)
    }

    override func layoutSubviews() {
        super.layoutSubviews()
        picker.frame = bounds
        // RPSystemBroadcastPickerViewの内蔵ボタンは中央の小さい領域しか
        // 占めず、赤い面の大部分をタップしても反応しない。ボタンを全面に広げる。
        for sub in picker.subviews {
            if let button = sub as? UIButton {
                button.frame = picker.bounds
                button.imageView?.contentMode = .scaleAspectFit
                button.contentHorizontalAlignment = .fill
                button.contentVerticalAlignment = .fill
            }
        }
    }
}
