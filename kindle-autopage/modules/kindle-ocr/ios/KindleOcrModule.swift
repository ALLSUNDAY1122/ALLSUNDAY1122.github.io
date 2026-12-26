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
        // 本文領域だけ切り取る（上部ヘッダーと下部操作部を除く）
        let scale = image.scale
        let cropRect = CGRect(
          x: 0,
          y: bounds.height * 0.10 * scale,
          width: bounds.width * scale,
          height: bounds.height * 0.76 * scale
        )
        guard let cg = image.cgImage?.cropping(to: cropRect) else {
          promise.reject("CROP_FAILED", "image crop failed")
          return
        }
        let request = VNRecognizeTextRequest { req, error in
          if let error = error {
            promise.reject("OCR_FAILED", error.localizedDescription)
            return
          }
          let observations = (req.results as? [VNRecognizedTextObservation]) ?? []
          // 縦書き想定: 列を右から左へ、列内は上から下へ
          let sorted = observations.sorted { a, b in
            let ax = a.boundingBox.midX
            let bx = b.boundingBox.midX
            if abs(ax - bx) > 0.03 { return ax > bx }
            return a.boundingBox.midY > b.boundingBox.midY
          }
          let lines = sorted.compactMap { $0.topCandidates(1).first?.string }
          promise.resolve(lines.joined(separator: "\n"))
        }
        request.recognitionLevel = .accurate
        request.recognitionLanguages = ["ja-JP", "en-US"]
        request.usesLanguageCorrection = true
        let handler = VNImageRequestHandler(cgImage: cg, options: [:])
        DispatchQueue.global(qos: .userInitiated).async {
          do {
            try handler.perform([request])
          } catch {
            promise.reject("OCR_FAILED", error.localizedDescription)
          }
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
