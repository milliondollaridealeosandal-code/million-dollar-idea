import AppKit
import AVFoundation
import Foundation
import PDFKit
import UniformTypeIdentifiers

/// A file the user attached to a task. Relay keeps its own copy, so agents never touch the original.
struct Upload: Codable {
    var id: String
    var name: String            // original file name
    var kind: String            // image · video · document · text · audio · other
    var path: String            // Relay's copy, in uploads/<id>/
    var bytes: Int
    var detail: String?         // e.g. "1920×1080", "0:42 · 1280×720", "12 pages"
    var textPath: String?       // extracted text (documents, text files), for agents that can't open files
    var textChars: Int?
    var frames: [String]?       // stills from a video, so agents that see images can see it
    var addedAt: Double
}

/// Takes files in: copies them into Relay's uploads folder, pulls out text from documents and stills from videos.
/// Everything runs off the main thread; nothing is uploaded anywhere.
final class Uploads {
    let root: URL
    static let maxBytes = 2_000_000_000        // 2 GB per file
    static let maxTextChars = 200_000          // kept per document
    static let videoFrames = 6

    init(root: URL) { self.root = root.appendingPathComponent("uploads", isDirectory: true) }

    func folder(for id: String) -> URL { root.appendingPathComponent(id, isDirectory: true) }

    /// Loads an upload's record, if the id is one of Relay's.
    func find(_ id: String) -> Upload? {
        guard id.range(of: "^upl_[a-z0-9]+$", options: .regularExpression) != nil,
              let data = try? Data(contentsOf: folder(for: id).appendingPathComponent("upload.json")) else { return nil }
        return try? JSONDecoder().decode(Upload.self, from: data)
    }

    /// Copies a file in (or moves a staged drop in) and prepares it for agents.
    func ingest(_ source: URL, name: String? = nil, move: Bool = false) async throws -> Upload {
        let values = try source.resourceValues(forKeys: [.fileSizeKey, .isDirectoryKey, .contentTypeKey])
        guard values.isDirectory != true else { throw BridgeError("“\(source.lastPathComponent)” is a folder. Attach the files inside it, or choose it as the working folder.") }
        let bytes = values.fileSize ?? 0
        guard bytes <= Uploads.maxBytes else { throw BridgeError("“\(source.lastPathComponent)” is larger than 2 GB.") }
        let id = newId("upl").replacingOccurrences(of: "-", with: "")
        let dir = folder(for: id)
        try FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true)
        let original = Uploads.safeName(name ?? source.lastPathComponent)
        let copy = dir.appendingPathComponent(original)
        if move { try FileManager.default.moveItem(at: source, to: copy) } else { try FileManager.default.copyItem(at: source, to: copy) }

        // The type comes from the real file name (a dropped file is staged under a temporary name), then from the file itself.
        let type = (copy.pathExtension.isEmpty ? nil : UTType(filenameExtension: copy.pathExtension)) ?? values.contentType ?? .data
        var upload = Upload(id: id, name: original, kind: Uploads.kind(type), path: copy.path, bytes: bytes, detail: nil,
                            textPath: nil, textChars: nil, frames: nil, addedAt: now())
        let prepared = await Task.detached(priority: .userInitiated) { () -> Upload in
            var u = upload
            switch u.kind {
            case "image":
                if let image = NSImage(contentsOf: copy), let rep = image.representations.first { u.detail = "\(rep.pixelsWide)×\(rep.pixelsHigh)" }
            case "video", "audio":
                let (detail, frames) = await Uploads.describeMedia(copy, into: dir, frames: u.kind == "video")
                u.detail = detail; u.frames = frames.isEmpty ? nil : frames
            case "document", "text":
                if let (text, detail) = Uploads.extractText(copy, type: type) {
                    let trimmed = String(text.prefix(Uploads.maxTextChars))
                    let file = dir.appendingPathComponent("extracted.txt")
                    if (try? trimmed.write(to: file, atomically: true, encoding: .utf8)) != nil {
                        u.textPath = file.path; u.textChars = trimmed.count
                    }
                    u.detail = detail
                }
            default: break
            }
            return u
        }.value
        upload = prepared
        let data = try JSONEncoder().encode(upload)
        try data.write(to: dir.appendingPathComponent("upload.json"), options: .atomic)
        return upload
    }

    func remove(_ id: String) {
        guard find(id) != nil else { return }
        try? FileManager.default.removeItem(at: folder(for: id))
    }

    // MARK: Drag and drop: bytes arrive from the page in chunks

    private var staging: [String: (url: URL, name: String, expected: Int, received: Int)] = [:]

    func beginStaged(name: String, bytes: Int) throws -> String {
        guard bytes > 0, bytes <= Uploads.maxBytes else { throw BridgeError("“\(name)” is empty or larger than 2 GB.") }
        let token = UUID().uuidString
        let dir = root.appendingPathComponent("staging", isDirectory: true)
        try FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true)
        let url = dir.appendingPathComponent(token)
        FileManager.default.createFile(atPath: url.path, contents: nil)
        staging[token] = (url, name, bytes, 0)
        return token
    }

    func appendStaged(_ token: String, base64: String) throws {
        guard var entry = staging[token] else { throw BridgeError("That upload was cancelled.") }
        guard let data = Data(base64Encoded: base64) else { throw BridgeError("Relay couldn't read part of that file.") }
        guard entry.received + data.count <= entry.expected else { staging[token] = nil; try? FileManager.default.removeItem(at: entry.url); throw BridgeError("“\(entry.name)” sent more data than expected.") }
        let handle = try FileHandle(forWritingTo: entry.url)
        try handle.seekToEnd(); try handle.write(contentsOf: data); try handle.close()
        entry.received += data.count
        staging[token] = entry
    }

    func finishStaged(_ token: String) async throws -> Upload {
        guard let entry = staging.removeValue(forKey: token) else { throw BridgeError("That upload was cancelled.") }
        guard entry.received == entry.expected else { try? FileManager.default.removeItem(at: entry.url); throw BridgeError("“\(entry.name)” didn't arrive completely.") }
        return try await ingest(entry.url, name: entry.name, move: true)
    }

    // MARK: Helpers

    static func safeName(_ name: String) -> String {
        let cleaned = name.replacingOccurrences(of: "/", with: "-").replacingOccurrences(of: ":", with: "-")
            .trimmingCharacters(in: .whitespacesAndNewlines)
        let base = cleaned.isEmpty || cleaned.hasPrefix(".") ? "file" + cleaned : cleaned
        return String(base.prefix(180))
    }

    static func kind(_ type: UTType) -> String {
        if type.conforms(to: .image) { return "image" }
        if type.conforms(to: .movie) || type.conforms(to: .video) { return "video" }
        if type.conforms(to: .audio) { return "audio" }
        if type.conforms(to: .pdf) || type.conforms(to: .rtf) || type.conforms(to: .rtfd) || type.conforms(to: .html)
            || ["docx", "doc", "odt", "pages", "wordml"].contains(type.preferredFilenameExtension ?? "")
            || type.identifier.contains("wordprocessingml") || type.identifier == "com.microsoft.word.doc" { return "document" }
        if type.conforms(to: .text) || type.conforms(to: .sourceCode) || type.conforms(to: .json) || type.conforms(to: .commaSeparatedText) || type.conforms(to: .xml) { return "text" }
        return "other"
    }

    /// Plain text from text files, PDFs and word-processing documents.
    static func extractText(_ url: URL, type: UTType) -> (String, String?)? {
        if type.conforms(to: .pdf) {
            guard let pdf = PDFDocument(url: url) else { return nil }
            return (pdf.string ?? "", "\(pdf.pageCount) page\(pdf.pageCount == 1 ? "" : "s")")
        }
        if type.conforms(to: .text) && !type.conforms(to: .rtf) && !type.conforms(to: .html) || type.conforms(to: .sourceCode) || type.conforms(to: .json) {
            guard let data = try? Data(contentsOf: url, options: .mappedIfSafe) else { return nil }
            let text = String(decoding: data.prefix(4_000_000), as: UTF8.self)
            return (text, "\(text.split(separator: "\n", omittingEmptySubsequences: false).count) lines")
        }
        // Word (.docx/.doc), RTF, ODT and HTML through AppKit's document readers.
        if let doc = try? NSAttributedString(url: url, options: [:], documentAttributes: nil) {
            let words = doc.string.split { $0.isWhitespace }.count
            return (doc.string, "\(words) words")
        }
        return nil
    }

    /// Duration and size, plus evenly spaced stills for videos.
    static func describeMedia(_ url: URL, into dir: URL, frames wantFrames: Bool) async -> (String?, [String]) {
        let asset = AVURLAsset(url: url)
        guard let duration = try? await asset.load(.duration), duration.isNumeric else { return (nil, []) }
        let seconds = CMTimeGetSeconds(duration)
        var detail = String(format: "%d:%02d", Int(seconds) / 60, Int(seconds) % 60)
        guard wantFrames else { return (detail, []) }
        if let track = try? await asset.loadTracks(withMediaType: .video).first, let size = try? await track.load(.naturalSize) {
            detail += " · \(Int(abs(size.width)))×\(Int(abs(size.height)))"
        }
        let generator = AVAssetImageGenerator(asset: asset)
        generator.appliesPreferredTrackTransform = true
        generator.maximumSize = CGSize(width: 1280, height: 1280)
        var out: [String] = []
        let count = seconds < 2 ? 1 : videoFrames
        for i in 0..<count {
            let t = CMTime(seconds: seconds * (Double(i) + 0.5) / Double(count), preferredTimescale: 600)
            guard let image = try? await generator.image(at: t).image else { continue }
            let rep = NSBitmapImageRep(cgImage: image)
            guard let jpg = rep.representation(using: .jpeg, properties: [.compressionFactor: 0.8]) else { continue }
            let file = dir.appendingPathComponent(String(format: "frame-%02d-%ds.jpg", i + 1, Int(CMTimeGetSeconds(t))))
            if (try? jpg.write(to: file)) != nil { out.append(file.path) }
        }
        return (detail, out)
    }
}
