import CoreVideo
import Foundation

enum Sensitivity: String {
  case low
  case medium
  case high

  /// セル単位の輝度差しきい値
  var cellThreshold: Int {
    switch self {
    case .low: return 28
    case .medium: return 20
    case .high: return 14
    }
  }

  /// 変化したセルの割合しきい値
  var ratioThreshold: Double {
    switch self {
    case .low: return 0.10
    case .medium: return 0.05
    case .high: return 0.02
    }
  }
}

/// 検知エリア。プレビュー表示（縦向き）の正規化座標（0〜1）で保持する。
/// x: 左→右、y: 上→下。width/height は正の値。
struct DetectionArea {
  var x: Double
  var y: Double
  var width: Double
  var height: Double
}

/// フレーム差分による動体検知。
/// Y平面を 64x48 のグリッドに間引き、前フレームと比較する。
/// 検知エリア内の平均輝度が大きく変わったフレーム（照明のオン/オフ等）は
/// 誤検知として除外し、比較基準だけを更新する。
///
/// 座標系の注意:
/// カメラバッファは横向き（1280x720）で、表示・録画では +90° 回転して縦向きになる
/// （ClipRecorder の writer transform、プレビューの videoRotationAngle=90 と整合）。
/// 表示座標 (dx, dy) とバッファ座標 (bx, by) の対応は
///   bx = dy,  by = 1 - dx
/// なので、表示上のエリア矩形はグリッドでは
///   gx 範囲 = y ..< y+height、gy 範囲 = (1-(x+width)) ..< (1-x)
/// に対応する。グリッドはバッファ座標で gx が横（64）、gy が縦（48）。
final class MotionDetector {
  static let gridWidth = 64
  static let gridHeight = 48
  /// 平均輝度変化がこれを超えたら照明変化とみなして検知しない
  static let meanLuminanceExclusion: Double = 14.0

  var sensitivity: Sensitivity = .medium

  /// フレーム差分の比較間隔（秒）。0 は毎フレーム比較（従来動作）。
  /// 大きくするとゆっくりした動きを捉えやすくなる代わりに反応が遅れる。
  var comparisonIntervalSec: Double = 0

  /// しきい値超過が何回連続したら検知とするか（1〜5）。既定1は従来動作。
  var requiredConsecutiveCount: Int = 1

  /// 直近の比較での変化セル割合（0〜1）。調整画面のスコア表示用。
  private(set) var lastScore: Double = 0

  /// nil なら全画面が検知対象。
  var area: DetectionArea?

  /// 直近フレームの検知エリア内平均輝度（0〜255）。設置テストの明るさ表示用。
  private(set) var lastMeanLuminance: Double = 0

  private var previousGrid: [UInt8]?
  private var previousMean: Double = 0
  private var lastComparisonUptime: TimeInterval = 0
  private var consecutiveOverCount = 0

  func reset() {
    previousGrid = nil
    previousMean = 0
    lastComparisonUptime = 0
    consecutiveOverCount = 0
    lastScore = 0
  }

  /// エリアに対応するグリッド範囲 (gxRange, gyRange)。全画面なら全体。
  private func gridRanges() -> (Range<Int>, Range<Int>) {
    let gw = MotionDetector.gridWidth
    let gh = MotionDetector.gridHeight
    guard let area else {
      return (0..<gw, 0..<gh)
    }
    // 表示座標 → バッファ座標への変換（上記コメント参照）
    let gxStart = Int((area.y * Double(gw)).rounded(.down))
    let gxEnd = Int(((area.y + area.height) * Double(gw)).rounded(.up))
    let gyStart = Int(((1.0 - (area.x + area.width)) * Double(gh)).rounded(.down))
    let gyEnd = Int(((1.0 - area.x) * Double(gh)).rounded(.up))
    let gxLower = max(0, min(gw - 1, gxStart))
    let gyLower = max(0, min(gh - 1, gyStart))
    let gx = gxLower..<max(gxLower + 1, min(gw, gxEnd))
    let gy = gyLower..<max(gyLower + 1, min(gh, gyEnd))
    return (gx, gy)
  }

  /// 検知したら true。呼び出しはキャプチャキュー上を想定。
  /// uptime は単調時計（systemUptime）。比較間隔の判定に使う。
  func process(pixelBuffer: CVPixelBuffer, uptime: TimeInterval) -> Bool {
    guard CVPixelBufferGetPlaneCount(pixelBuffer) >= 1 else { return false }
    CVPixelBufferLockBaseAddress(pixelBuffer, .readOnly)
    defer { CVPixelBufferUnlockBaseAddress(pixelBuffer, .readOnly) }

    guard let base = CVPixelBufferGetBaseAddressOfPlane(pixelBuffer, 0) else {
      return false
    }
    let width = CVPixelBufferGetWidthOfPlane(pixelBuffer, 0)
    let height = CVPixelBufferGetHeightOfPlane(pixelBuffer, 0)
    let bytesPerRow = CVPixelBufferGetBytesPerRowOfPlane(pixelBuffer, 0)
    guard width > 0, height > 0 else { return false }
    let plane = base.assumingMemoryBound(to: UInt8.self)

    let gw = MotionDetector.gridWidth
    let gh = MotionDetector.gridHeight
    var grid = [UInt8](repeating: 0, count: gw * gh)
    for gy in 0..<gh {
      let y = min(height - 1, (gy * height) / gh + height / (gh * 2))
      let rowOffset = y * bytesPerRow
      for gx in 0..<gw {
        let x = min(width - 1, (gx * width) / gw + width / (gw * 2))
        grid[gy * gw + gx] = plane[rowOffset + x]
      }
    }

    let (gxRange, gyRange) = gridRanges()
    var sum = 0
    var cellCount = 0
    for gy in gyRange {
      for gx in gxRange {
        sum += Int(grid[gy * gw + gx])
        cellCount += 1
      }
    }
    guard cellCount > 0 else { return false }
    let mean = Double(sum) / Double(cellCount)
    lastMeanLuminance = mean

    guard let previous = previousGrid else {
      previousGrid = grid
      previousMean = mean
      lastComparisonUptime = uptime
      return false
    }

    // 比較間隔が経過していないフレームは比較しない（基準も更新しない）
    if comparisonIntervalSec > 0,
       uptime - lastComparisonUptime < comparisonIntervalSec {
      return false
    }

    defer {
      previousGrid = grid
      previousMean = mean
      lastComparisonUptime = uptime
    }

    // 照明変化の除外: エリア内の明るさが急変したフレームでは検知しない
    if abs(mean - previousMean) > MotionDetector.meanLuminanceExclusion {
      consecutiveOverCount = 0
      lastScore = 0
      return false
    }

    let cellThreshold = sensitivity.cellThreshold
    var changed = 0
    for gy in gyRange {
      for gx in gxRange {
        let i = gy * gw + gx
        if abs(Int(grid[i]) - Int(previous[i])) > cellThreshold {
          changed += 1
        }
      }
    }
    let ratio = Double(changed) / Double(cellCount)
    lastScore = ratio
    guard ratio >= sensitivity.ratioThreshold else {
      consecutiveOverCount = 0
      return false
    }
    consecutiveOverCount += 1
    guard consecutiveOverCount >= max(1, requiredConsecutiveCount) else {
      return false
    }
    consecutiveOverCount = 0
    return true
  }
}
