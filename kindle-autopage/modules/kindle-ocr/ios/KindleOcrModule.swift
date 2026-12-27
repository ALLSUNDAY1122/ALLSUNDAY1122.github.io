import ExpoModulesCore
import UIKit
import Vision
import CoreImage

// 縦書き本文を横書きに直してからOCRする。
// 画像を物理的に90度回転し、帯状に分割して拡大認識することで、
// 全画面一括認識では拾えない小さい縦書き文字を拾う。
private func rotated(_ cg: CGImage, clockwise: Bool) -> CGImage? {
  let ci = CIImage(cgImage: cg)
  let angle = clockwise ? -CGFloat.pi / 2 : CGFloat.pi / 2
  let rotated = ci.transformed(by: CGAffineTransform(rotationAngle: angle))
  let context = CIContext()
  return context.createCGImage(rotated, from: rotated.extent)
}

private func recognize(_ cg: CGImage) -> [String] {
  let request = VNRecognizeTextRequest()
  request.recognitionLevel = .accurate
  request.recognitionLanguages = ["ja-JP", "en-US"]
  request.usesLanguageCorrection = true
  request.minimumTextHeight = 0.008
  let handler = VNImageRequestHandler(cgImage: cg, orientation: .up, options: [:])
  do { try handler.perform([request]) } catch { return [] }
  let observations = (request.results as? [VNRecognizedTextObservation]) ?? []
  // 横書きとして上から下へ（boundingBoxは左下原点）
  let sorted = observations.sorted { a, b in
    if abs(a.boundingBox.midY - b.boundingBox.midY) > 0.02 {
      return a.boundingBox.midY > b.boundingBox.midY
    }
    return a.boundingBox.midX < b.boundingBox.midX
  }
  return sorted.compactMap { $0.topCandidates(1).first?.string }
}

private func recognizeTiled(_ cg: CGImage) -> String {
  // 回転後の画像を横帯3分割（重なり10%）して各帯を認識し、重複行を除いてつなぐ
  let bands = 3
  let h = cg.height
  let bandH = h / bands
  let overlap = bandH / 10
  var lines: [String] = []
  for i in 0..<bands {
    let y = max(0, i * bandH - overlap)
    let height = min(h - y, bandH + overlap * 2)
    guard let tile = cg.cropping(to: CGRect(x: 0, y: y, width: cg.width, height: height)) else { continue }
    for line in recognize(tile) {
      if !lines.contains(line) { lines.append(line) }
    }
  }
  return lines.joined(separator: "\n")
}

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
        // 本文領域だけ切り取る（上部ヘッダーと下部を除く。開始後は操作部が隠れる）
        let scale = image.scale
        let cropRect = CGRect(
          x: bounds.width * 0.02 * scale,
          y: bounds.height * 0.09 * scale,
          width: bounds.width * 0.96 * scale,
          height: bounds.height * 0.82 * scale
        )
        guard let cg = image.cgImage?.cropping(to: cropRect) else {
          promise.reject("CROP_FAILED", "image crop failed")
          return
        }
        DispatchQueue.global(qos: .userInitiated).async {
          var candidates: [String] = []
          // 縦書き: 右回転・左回転の両方を帯分割で試す
          for clockwise in [true, false] {
            if let r = rotated(cg, clockwise: clockwise) {
              candidates.append(recognizeTiled(r))
              candidates.append(recognize(r).joined(separator: "\n"))
            }
          }
          // 横書き
          candidates.append(recognizeTiled(cg))
          candidates.append(recognize(cg).joined(separator: "\n"))
          let best = candidates.max(by: { $0.count < $1.count }) ?? ""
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
