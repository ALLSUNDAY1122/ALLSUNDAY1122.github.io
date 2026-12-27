import ExpoModulesCore
import UIKit
import Vision

public class KindleOcrModule: Module {
  public func definition() -> ModuleDefinition {
    Name("KindleOcr")

    AsyncFunction("recognizeCurrentPage") { (promise: Promise) in
      DispatchQueue.main.async {
        guard let window = UIApplication.shared.connectedScenes
          .compactMap({ $0 as? UIWindowScene })
          .flatMap({ $0.windows })
          .first(where: { $0.isKeyWindow }) else {
          promise.reject("NO_WINDOW", "key window not found")
          return
        }
        let bounds = window.bounds
        let renderer = UIGraphicsImageRenderer(bounds: bounds)
        let image = renderer.image { _ in
          window.drawHierarchy(in: bounds, afterScreenUpdates: false)
        }
        // 本文領域だけ切り取る（開始後は操作部が隠れるため画面のほぼ全体が本文）
        let scale = image.scale
        let cropRect = CGRect(
          x: 0,
          y: bounds.height * 0.06 * scale,
          width: bounds.width * scale,
          height: bounds.height * 0.88 * scale
        )
        guard let cg = image.cgImage?.cropping(to: cropRect) else {
          promise.reject("CROP_FAILED", "image crop failed")
          return
        }
        // 縦書き本文はそのままでは認識されないため、向きを変えて複数回試し
        // 最も長く読めた結果を採用する
        DispatchQueue.global(qos: .userInitiated).async {
          var best = ""
          for orientation in [CGImagePropertyOrientation.right, .left, .up] {
            let request = VNRecognizeTextRequest()
            request.recognitionLevel = .accurate
            request.recognitionLanguages = ["ja-JP", "en-US"]
            request.usesLanguageCorrection = true
            let handler = VNImageRequestHandler(cgImage: cg, orientation: orientation, options: [:])
            do {
              try handler.perform([request])
            } catch {
              continue
            }
            let observations = (request.results as? [VNRecognizedTextObservation]) ?? []
            let sorted = observations.sorted { a, b in
              if orientation == .up {
                let ax = a.boundingBox.midX
                let bx = b.boundingBox.midX
                if abs(ax - bx) > 0.03 { return ax > bx }
                return a.boundingBox.midY > b.boundingBox.midY
              }
              // 回転後は横書きとして上から下へ
              return a.boundingBox.midY > b.boundingBox.midY
            }
            let text = sorted.compactMap { $0.topCandidates(1).first?.string }
              .joined(separator: "\n")
            if text.count > best.count { best = text }
          }
          promise.resolve(best)
        }
      }
    }

    AsyncFunction("appendText") { (text: String) -> String in
      let dir = FileManager.default.urls(for: .documentDirectory, in: .userDomainMask)[0]
      let file = dir.appendingPathComponent("kindle-ocr.txt")
      let chunk = text + "\n"
      if let handle = try? FileHandle(forWritingTo: file) {
        handle.seekToEndOfFile()
        handle.write(chunk.data(using: .utf8)!)
        try? handle.close()
      } else {
        try? chunk.write(to: file, atomically: true, encoding: .utf8)
      }
      return file.path
    }
  }
}
