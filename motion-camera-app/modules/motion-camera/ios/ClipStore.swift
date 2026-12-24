import AVFoundation
import Foundation
import UIKit

/// クリップ保存先の管理。アプリ専用領域（Application Support配下）に保存し、
/// バックアップ除外属性を設定する。写真アプリへは保存しない。
///
/// イベント台帳（ledger.jsonl）は追記型のJSON Lines。1行1イベントで、
/// 書き込み途中で強制終了して破損した行があっても、読み込み時に
/// その行だけ読み飛ばして復旧できる。
/// 保護（pin）したクリップは容量上限の自動削除対象から外す。
/// 保護条件の判定はこのファイルの isProtected に一本化する。
final class ClipStore {
  static let shared = ClipStore()

  private let fileManager = FileManager.default
  /// ファイル操作の直列化（保存・一覧・削除・台帳追記が別スレッドから来ても壊れない）
  private let lock = NSRecursiveLock()
  private let defaults = UserDefaults.standard
  private let protectedKey = "motioncamera.protectedClipIds"

  var clipsDirectory: URL {
    let base = fileManager.urls(for: .applicationSupportDirectory, in: .userDomainMask).first
      ?? fileManager.temporaryDirectory
    return base.appendingPathComponent("MotionCamera/clips", isDirectory: true)
  }

  var ledgerURL: URL {
    clipsDirectory.deletingLastPathComponent().appendingPathComponent("ledger.jsonl")
  }

  private init() {
    ensureDirectory()
  }

  func ensureDirectory() {
    var dir = clipsDirectory
    if !fileManager.fileExists(atPath: dir.path) {
      try? fileManager.createDirectory(at: dir, withIntermediateDirectories: true)
    }
    // iCloudバックアップ対象から除外する（完全な保証ではないが、設計意図として設定する）
    var values = URLResourceValues()
    values.isExcludedFromBackup = true
    try? dir.setResourceValues(values)
  }

  func temporaryClipURL() -> URL {
    ensureDirectory()
    return clipsDirectory.appendingPathComponent("tmp_\(UUID().uuidString).mp4")
  }

  func finalClipURL(eventDate: Date) -> URL {
    ensureDirectory()
    let ms = Int(eventDate.timeIntervalSince1970 * 1000)
    return clipsDirectory.appendingPathComponent("clip_\(ms).mp4")
  }

  func thumbnailURL(for clipURL: URL) -> URL {
    clipURL.deletingPathExtension().appendingPathExtension("jpg")
  }

  // MARK: - イベント台帳（追記型）

  /// 台帳へ1イベント追記する。失敗しても監視は止めない。
  func appendLedger(_ event: [String: Any]) {
    lock.lock()
    defer { lock.unlock() }
    ensureDirectory()
    var record = event
    record["at"] = Int(Date().timeIntervalSince1970 * 1000)
    guard JSONSerialization.isValidJSONObject(record),
          let data = try? JSONSerialization.data(withJSONObject: record),
          var line = String(data: data, encoding: .utf8) else {
      return
    }
    line += "\n"
    guard let lineData = line.data(using: .utf8) else { return }
    if let handle = try? FileHandle(forWritingTo: ledgerURL) {
      defer { try? handle.close() }
      _ = try? handle.seekToEnd()
      try? handle.write(contentsOf: lineData)
    } else {
      try? lineData.write(to: ledgerURL, options: .atomic)
    }
  }

  /// 台帳の直近イベントを読む。破損行（書き込み途中の強制終了等）は読み飛ばす。
  func recentLedgerEvents(limit: Int) -> [[String: Any]] {
    lock.lock()
    defer { lock.unlock() }
    guard let text = try? String(contentsOf: ledgerURL, encoding: .utf8) else {
      return []
    }
    var events: [[String: Any]] = []
    for line in text.split(separator: "\n") {
      guard let data = line.data(using: .utf8),
            let object = try? JSONSerialization.jsonObject(with: data),
            let dict = object as? [String: Any] else {
        continue
      }
      events.append(dict)
    }
    return Array(events.suffix(limit))
  }

  // MARK: - 保護（pin）

  private var protectedIds: Set<String> {
    get { Set(defaults.stringArray(forKey: protectedKey) ?? []) }
    set { defaults.set(Array(newValue), forKey: protectedKey) }
  }

  /// 保護条件はここで一本化する。自動削除はこの判定を通ったものだけを消す。
  func isProtected(id: String) -> Bool {
    protectedIds.contains(id)
  }

  @discardableResult
  func setProtected(id: String, protected: Bool) -> Bool {
    lock.lock()
    defer { lock.unlock() }
    var ids = protectedIds
    if protected {
      ids.insert(id)
    } else {
      ids.remove(id)
    }
    protectedIds = ids
    appendLedger([
      "type": protected ? "clipProtected" : "clipUnprotected",
      "id": id
    ])
    return protected
  }

  // MARK: - クリップ

  /// サムネイルJPEGを生成して保存する。失敗時は nil。
  func makeThumbnail(for clipURL: URL) -> URL? {
    let asset = AVURLAsset(url: clipURL)
    let generator = AVAssetImageGenerator(asset: asset)
    generator.appliesPreferredTrackTransform = true
    generator.maximumSize = CGSize(width: 320, height: 320)
    let time = CMTime(seconds: 0.5, preferredTimescale: 600)
    guard let cgImage = try? generator.copyCGImage(at: time, actualTime: nil) else {
      return nil
    }
    let image = UIImage(cgImage: cgImage)
    guard let data = image.jpegData(compressionQuality: 0.7) else {
      return nil
    }
    let url = thumbnailURL(for: clipURL)
    do {
      try data.write(to: url, options: .atomic)
      return url
    } catch {
      return nil
    }
  }

  func clipDictionary(for url: URL) -> [String: Any] {
    let attrs = try? fileManager.attributesOfItem(atPath: url.path)
    let size = (attrs?[.size] as? NSNumber)?.int64Value ?? 0
    let created = (attrs?[.creationDate] as? Date) ?? Date(timeIntervalSince1970: 0)
    // ファイル名 clip_<epochMs>.mp4 からイベント時刻を復元する
    var eventMs = Int(created.timeIntervalSince1970 * 1000)
    let name = url.deletingPathExtension().lastPathComponent
    if name.hasPrefix("clip_"), let ms = Int(name.dropFirst(5)) {
      eventMs = ms
    }
    let asset = AVURLAsset(url: url)
    let duration = CMTimeGetSeconds(asset.duration)
    var dict: [String: Any] = [
      "id": name,
      "path": url.path,
      "createdAt": eventMs,
      "durationSec": duration.isFinite ? duration : 0,
      "sizeBytes": Int(size),
      "protected": isProtected(id: name)
    ]
    let thumb = thumbnailURL(for: url)
    if fileManager.fileExists(atPath: thumb.path) {
      dict["thumbnailPath"] = thumb.path
    }
    return dict
  }

  func listClips() -> [[String: Any]] {
    lock.lock()
    defer { lock.unlock() }
    ensureDirectory()
    let urls = (try? fileManager.contentsOfDirectory(
      at: clipsDirectory,
      includingPropertiesForKeys: [.creationDateKey],
      options: [.skipsHiddenFiles]
    )) ?? []
    return urls
      .filter { $0.pathExtension.lowercased() == "mp4" && !$0.lastPathComponent.hasPrefix("tmp_") }
      .map { clipDictionary(for: $0) }
      .sorted { (($0["createdAt"] as? Int) ?? 0) > (($1["createdAt"] as? Int) ?? 0) }
  }

  /// クリップを削除し、理由を台帳に残す。
  @discardableResult
  func deleteClip(id: String, reason: String = "手動削除") -> Bool {
    lock.lock()
    defer { lock.unlock() }
    // id はファイル名（拡張子なし）。パストラバーサル防止のため英数とアンダースコアのみ許可
    let allowed = CharacterSet.alphanumerics.union(CharacterSet(charactersIn: "_-"))
    guard !id.isEmpty, id.unicodeScalars.allSatisfy({ allowed.contains($0) }) else {
      return false
    }
    let url = clipsDirectory.appendingPathComponent("\(id).mp4")
    let thumb = thumbnailURL(for: url)
    var ok = false
    if fileManager.fileExists(atPath: url.path) {
      do {
        try fileManager.removeItem(at: url)
        ok = true
      } catch {
        ok = false
      }
    }
    try? fileManager.removeItem(at: thumb)
    if ok {
      var ids = protectedIds
      ids.remove(id)
      protectedIds = ids
      appendLedger([
        "type": "clipDeleted",
        "id": id,
        "reason": reason
      ])
    }
    return ok
  }

  func totalBytes() -> Int64 {
    lock.lock()
    defer { lock.unlock() }
    ensureDirectory()
    let urls = (try? fileManager.contentsOfDirectory(
      at: clipsDirectory,
      includingPropertiesForKeys: [.fileSizeKey],
      options: [.skipsHiddenFiles]
    )) ?? []
    return urls.reduce(Int64(0)) { sum, url in
      let size = (try? url.resourceValues(forKeys: [.fileSizeKey]).fileSize) ?? 0
      return sum + Int64(size)
    }
  }

  /// 端末の空き容量（バイト）。取得できなければ0。
  func freeBytes() -> Int64 {
    let attrs = try? fileManager.attributesOfFileSystem(forPath: clipsDirectory.path)
    return (attrs?[.systemFreeSize] as? NSNumber)?.int64Value ?? 0
  }

  /// 容量上限を超えたら古いクリップから削除する。保護クリップは消さない。
  /// 削除件数を返す。
  @discardableResult
  func enforceCapacity(limitBytes: Int64) -> Int {
    lock.lock()
    defer { lock.unlock() }
    guard limitBytes > 0 else { return 0 }
    var deleted = 0
    var clips = listClips()
      .filter { !(($0["protected"] as? Bool) ?? false) }
      .sorted {
        (($0["createdAt"] as? Int) ?? 0) < (($1["createdAt"] as? Int) ?? 0)
      }
    while totalBytes() > limitBytes, let oldest = clips.first {
      clips.removeFirst()
      if let id = oldest["id"] as? String,
         deleteClip(id: id, reason: "容量上限のため自動削除") {
        deleted += 1
      } else {
        break
      }
    }
    return deleted
  }

  func storageInfo(limitBytes: Int64) -> [String: Any] {
    lock.lock()
    defer { lock.unlock() }
    let clips = listClips()
    var dict: [String: Any] = [
      "usedBytes": Int(totalBytes()),
      "limitBytes": Int(limitBytes),
      "freeBytes": Int(freeBytes()),
      "clipCount": clips.count,
      "protectedCount": clips.filter { ($0["protected"] as? Bool) ?? false }.count
    ]
    // 直近の削除理由（台帳から。破損行は読み飛ばし済み）
    if let lastDeletion = recentLedgerEvents(limit: 200).last(where: {
      ($0["type"] as? String) == "clipDeleted"
    }) {
      dict["lastDeletionReason"] = lastDeletion["reason"] ?? ""
      dict["lastDeletionAt"] = lastDeletion["at"] ?? 0
    }
    return dict
  }
}
