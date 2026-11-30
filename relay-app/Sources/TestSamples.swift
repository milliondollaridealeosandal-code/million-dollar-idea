import AppKit
import AVFoundation

/// Real sample files for the self-test (RELAY_AUTOTEST only): a PDF, a Word document, a PNG, a short MP4,
/// a text file and a CSV, each carrying a marker word so the test can check what reached the agent.
enum TestSamples {
    static func make(in dir: URL) async throws -> [String: String] {
        try FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true)
        var out: [String: String] = [:]

        let txt = dir.appendingPathComponent("notes.txt")
        try "TXT_SENTINEL plain notes\nsecond line".write(to: txt, atomically: true, encoding: .utf8)
        out["txt"] = txt.path

        let csv = dir.appendingPathComponent("sales.csv")
        try "month,revenue\nJan,100\nFeb,CSV_SENTINEL\n".write(to: csv, atomically: true, encoding: .utf8)
        out["csv"] = csv.path

        let body = NSAttributedString(string: "DOCX_SENTINEL Meeting notes: ship the landing page on Friday.",
                                      attributes: [.font: NSFont.systemFont(ofSize: 14)])
        let docx = dir.appendingPathComponent("Meeting notes.docx")
        let docxData = try body.data(from: NSRange(location: 0, length: body.length), documentAttributes: [.documentType: NSAttributedString.DocumentType.officeOpenXML])
        try docxData.write(to: docx)
        out["docx"] = docx.path

        let pdf = dir.appendingPathComponent("Quarterly report.pdf")
        let data = NSMutableData()
        var box = CGRect(x: 0, y: 0, width: 612, height: 792)
        if let consumer = CGDataConsumer(data: data), let ctx = CGContext(consumer: consumer, mediaBox: &box, nil) {
            ctx.beginPDFPage(nil)
            let ns = NSGraphicsContext(cgContext: ctx, flipped: false)
            NSGraphicsContext.saveGraphicsState(); NSGraphicsContext.current = ns
            NSAttributedString(string: "PDFSENTINEL Quarterly revenue grew 12 percent.", attributes: [.font: NSFont.systemFont(ofSize: 18)])
                .draw(in: CGRect(x: 72, y: 600, width: 468, height: 100))
            NSGraphicsContext.restoreGraphicsState()
            ctx.endPDFPage(); ctx.closePDF()
        }
        try (data as Data).write(to: pdf)
        out["pdf"] = pdf.path

        let png = dir.appendingPathComponent("mockup.png")
        let image = NSImage(size: NSSize(width: 200, height: 120), flipped: false) { rect in
            NSColor.systemGreen.setFill(); rect.fill(); return true
        }
        if let tiff = image.tiffRepresentation, let rep = NSBitmapImageRep(data: tiff), let pngData = rep.representation(using: .png, properties: [:]) {
            try pngData.write(to: png)
        }
        out["png"] = png.path

        let mp4 = dir.appendingPathComponent("demo clip.mp4")
        try? FileManager.default.removeItem(at: mp4)
        try await writeVideo(to: mp4, seconds: 3)
        out["mp4"] = mp4.path
        return out
    }

    /// A 3-second 320×240 H.264 clip whose colour changes every second.
    private static func writeVideo(to url: URL, seconds: Int) async throws {
        let writer = try AVAssetWriter(outputURL: url, fileType: .mp4)
        let input = AVAssetWriterInput(mediaType: .video, outputSettings: [AVVideoCodecKey: AVVideoCodecType.h264, AVVideoWidthKey: 320, AVVideoHeightKey: 240])
        let adaptor = AVAssetWriterInputPixelBufferAdaptor(assetWriterInput: input, sourcePixelBufferAttributes: [
            kCVPixelBufferPixelFormatTypeKey as String: kCVPixelFormatType_32ARGB, kCVPixelBufferWidthKey as String: 320, kCVPixelBufferHeightKey as String: 240])
        writer.add(input)
        writer.startWriting(); writer.startSession(atSourceTime: .zero)
        let fps = 10
        for frame in 0..<(seconds * fps) {
            while !input.isReadyForMoreMediaData { try await Task.sleep(nanoseconds: 5_000_000) }
            var buffer: CVPixelBuffer?
            CVPixelBufferCreate(nil, 320, 240, kCVPixelFormatType_32ARGB, nil, &buffer)
            guard let buffer else { continue }
            CVPixelBufferLockBaseAddress(buffer, [])
            let colors: [(UInt8, UInt8, UInt8)] = [(220, 40, 40), (40, 180, 60), (40, 80, 220)]
            let c = colors[(frame / fps) % colors.count]
            let base = CVPixelBufferGetBaseAddress(buffer)!.assumingMemoryBound(to: UInt8.self)
            let rowBytes = CVPixelBufferGetBytesPerRow(buffer)
            for y in 0..<240 { for x in 0..<320 { let p = base + y * rowBytes + x * 4; p[0] = 255; p[1] = c.0; p[2] = c.1; p[3] = c.2 } }
            CVPixelBufferUnlockBaseAddress(buffer, [])
            adaptor.append(buffer, withPresentationTime: CMTime(value: CMTimeValue(frame), timescale: CMTimeScale(fps)))
        }
        input.markAsFinished()
        await writer.finishWriting()
        if writer.status != .completed { throw BridgeError("Sample video failed: \(writer.error?.localizedDescription ?? "unknown")") }
    }
}
