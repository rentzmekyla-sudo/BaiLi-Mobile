import AVFoundation
import Compression
import Foundation
import ImageIO
import PDFKit
import Photos
import PhotosUI
import UIKit
import UniformTypeIdentifiers
import Vision

private enum Selection {
    case photo(NSItemProvider), camera(UIImage), file(URL)
}

@MainActor
final class Media: NSObject, PHPickerViewControllerDelegate, UIImagePickerControllerDelegate,
                   UINavigationControllerDelegate, UIDocumentPickerDelegate, UIAdaptivePresentationControllerDelegate {
    private weak var host: UIViewController?
    private weak var active: UIViewController?
    private var pending: CheckedContinuation<[Selection], Error>?

    init(host: UIViewController) {
        self.host = host
        super.init()
    }

    func perform(_ method: String, params: [String: Any],
                 onItem: (([String: Any]) async -> Void)? = nil) async throws -> [String: Any] {
        let limit = min(20, max(1, params["limit"] as? Int ?? 1))
        let items: [Selection]
        switch method {
        case "image", "scanAlbum":
            var config = PHPickerConfiguration()
            config.filter = .images
            config.selectionLimit = method == "scanAlbum" ? 1 : limit
            if config.selectionLimit > 1 { config.selection = .ordered }
            let picker = PHPickerViewController(configuration: config)
            picker.delegate = self
            items = try await present(picker)
        case "camera", "scan":
            guard UIImagePickerController.isSourceTypeAvailable(.camera) else {
                throw AppError("无法打开相机，请从相册选择图片。")
            }
            guard await AVCaptureDevice.requestAccess(for: .video) else {
                throw AppError("请在系统设置中允许使用相机，或从相册选择图片。")
            }
            let picker = UIImagePickerController()
            picker.sourceType = .camera
            picker.mediaTypes = [UTType.image.identifier]
            picker.delegate = self
            picker.modalPresentationStyle = .fullScreen
            items = try await present(picker)
        case "document":
            let picker = UIDocumentPickerViewController(forOpeningContentTypes: [.data], asCopy: false)
            picker.allowsMultipleSelection = limit > 1
            picker.delegate = self
            items = try await present(picker)
        case "saveGenerated":
            try await saveGenerated(params["file"] as? String ?? "")
            return [:]
        case "saveText":
            guard let text = params["text"] as? String, !text.isEmpty else { throw AppError("没有可操作的文字。") }
            try await write(Data(text.utf8), name: "白璃文字.txt", share: false)
            return [:]
        default:
            throw AppError("不支持此操作。")
        }
        guard let first = items.first else { throw AppError("已取消") }
        if items.count == 1 {
            return try await Attachment.read(first, scan: method == "scan" || method == "scanAlbum")
        }

        // Send one item at a time, in selection order, so a large batch never needs a single JSON payload.
        var buffered = [[String: Any]]()
        for (index, item) in items.prefix(limit).enumerated() {
            guard !Task.isCancelled else { throw AppError("已取消") }
            let result: [String: Any]
            do { result = try await Attachment.read(item, scan: false) }
            catch { result = ["error": "第 \(index + 1) 项：\(error.localizedDescription)"] }
            if let onItem { await onItem(result) } else { buffered.append(result) }
        }
        if items.count > limit {
            let warning = ["error": "已选 \(items.count) 项，超出剩余名额的 \(items.count - limit) 项未添加。"]
            if let onItem { await onItem(warning) } else { buffered.append(warning) }
        }
        if onItem == nil { return ["batch": true, "items": buffered] }
        return ["batch": true]
    }

    private func presenter() throws -> UIViewController {
        guard let host, host.viewIfLoaded?.window != nil, host.presentedViewController == nil,
              pending == nil else { throw AppError("请先关闭当前窗口。") }
        return host
    }

    private func present(_ controller: UIViewController) async throws -> [Selection] {
        let host = try presenter()
        return try await withCheckedThrowingContinuation { continuation in
            active = controller
            pending = continuation
            host.present(controller, animated: true)
            controller.presentationController?.delegate = self
        }
    }

    private func finish(_ controller: UIViewController, _ result: Result<[Selection], Error>) {
        guard active === controller, let continuation = pending else { return }
        active = nil
        pending = nil
        if controller.presentingViewController != nil && !controller.isBeingDismissed {
            controller.dismiss(animated: true) { continuation.resume(with: result) }
        } else {
            continuation.resume(with: result)
        }
    }

    func presentationControllerDidDismiss(_ controller: UIPresentationController) {
        finish(controller.presentedViewController, .failure(AppError("已取消")))
    }

    func picker(_ picker: PHPickerViewController, didFinishPicking results: [PHPickerResult]) {
        finish(picker, .success(results.map { .photo($0.itemProvider) }))
    }

    func imagePickerController(_ picker: UIImagePickerController,
                               didFinishPickingMediaWithInfo info: [UIImagePickerController.InfoKey: Any]) {
        guard let image = info[.originalImage] as? UIImage else {
            finish(picker, .failure(AppError("没有读到照片，请重新拍摄。")))
            return
        }
        finish(picker, .success([.camera(image)]))
    }

    func imagePickerControllerDidCancel(_ picker: UIImagePickerController) {
        finish(picker, .failure(AppError("已取消")))
    }

    func documentPicker(_ controller: UIDocumentPickerViewController, didPickDocumentsAt urls: [URL]) {
        finish(controller, .success(urls.map(Selection.file)))
    }

    func documentPickerWasCancelled(_ controller: UIDocumentPickerViewController) {
        finish(controller, .failure(AppError("已取消")))
    }

    private func saveGenerated(_ name: String) async throws {
        let file = try Generated.url(name)
        guard FileManager.default.fileExists(atPath: file.path) else { throw AppError("这张图已不在手机里了。") }
        let status = await PHPhotoLibrary.requestAuthorization(for: .addOnly)
        if status == .authorized || status == .limited {
            do {
                try await PHPhotoLibrary.shared().performChanges {
                    PHAssetCreationRequest.forAsset().addResource(with: .photo, fileURL: file, options: nil)
                }
                return
            } catch {
                // Photos may reject a format such as WebP. Export the original bytes to Files.
            }
        }
        try await export(file)
    }

    private func export(_ file: URL) async throws {
        let picker = UIDocumentPickerViewController(forExporting: [file], asCopy: true)
        picker.delegate = self
        _ = try await present(picker)
    }

    func share(data: Data, name: String) async throws -> [String: Any] {
        try await write(data, name: name, share: true)
        return [:]
    }

    private func write(_ data: Data, name: String, share: Bool) async throws {
        let temp = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString, isDirectory: true)
        let file = temp.appendingPathComponent(Attachment.safeName(name))
        defer { try? FileManager.default.removeItem(at: temp) }
        do {
            try await Task.detached(priority: .userInitiated) {
                try FileManager.default.createDirectory(at: temp, withIntermediateDirectories: false)
                try data.write(to: file, options: [.atomic, .completeFileProtection])
            }.value
        } catch { throw AppError("文件写入失败，请检查手机剩余空间。") }
        if !share {
            try await export(file)
            return
        }
        let host = try presenter()
        let sheet = UIActivityViewController(activityItems: [file], applicationActivities: nil)
        if let popover = sheet.popoverPresentationController {
            popover.sourceView = host.view
            popover.sourceRect = CGRect(x: host.view.bounds.midX, y: host.view.bounds.midY, width: 1, height: 1)
        }
        try await withCheckedThrowingContinuation { (continuation: CheckedContinuation<Void, Error>) in
            sheet.completionWithItemsHandler = { _, completed, _, error in
                if error != nil { continuation.resume(throwing: AppError("文件分享失败，请重试。")) }
                else if !completed { continuation.resume(throwing: AppError("已取消")) }
                else { continuation.resume() }
            }
            host.present(sheet, animated: true)
        }
    }
}

private enum Attachment {
    // Run image decoding, file coordination and parsing off the UI actor.
    static func read(_ item: Selection, scan: Bool) async throws -> [String: Any] {
        switch item {
        case .photo(let provider):
            return try await withCheckedThrowingContinuation { continuation in
                provider.loadFileRepresentation(forTypeIdentifier: UTType.image.identifier) { url, _ in
                    // The provider can remove the file as soon as this callback returns.
                    continuation.resume(with: Result {
                        guard let url else { throw AppError("无法读取照片，请下载到手机后重新选择。") }
                        return try autoreleasepool {
                            try picture(CGImageSourceCreateWithURL(url as CFURL, nil), scan: scan)
                        }
                    })
                }
            }
        case .camera(let image):
            return try autoreleasepool { try process(image, scan: scan) }
        case .file(let url):
            return try autoreleasepool { try document(url) }
        }
    }

    private static func picture(_ source: CGImageSource?, scan: Bool) throws -> [String: Any] {
        let options: [CFString: Any] = [
            kCGImageSourceCreateThumbnailFromImageAlways: true,
            kCGImageSourceCreateThumbnailWithTransform: true,
            kCGImageSourceThumbnailMaxPixelSize: scan ? 2880 : 2048
        ]
        guard let source, let cg = CGImageSourceCreateThumbnailAtIndex(source, 0, options as CFDictionary)
        else { throw AppError("无法读取图片，请换一张。") }
        return try process(UIImage(cgImage: cg), scan: scan)
    }

    private static func process(_ image: UIImage, scan: Bool) throws -> [String: Any] {
        let edge = max(image.size.width, image.size.height)
        guard edge > 0, edge.isFinite else { throw AppError("图片尺寸无效。") }
        let ratio = min(image.scale, (scan ? 2880 : 2048) / edge)
        let size = CGSize(width: max(1, (image.size.width * ratio).rounded()),
                          height: max(1, (image.size.height * ratio).rounded()))
        let format = UIGraphicsImageRendererFormat()
        format.scale = 1
        format.opaque = true
        format.preferredRange = .standard
        // Drawing normalizes camera orientation, removes metadata and flattens alpha on white.
        let output = UIGraphicsImageRenderer(size: size, format: format).image { context in
            let rect = CGRect(origin: .zero, size: size)
            UIColor.white.setFill()
            context.fill(rect)
            image.draw(in: rect)
        }
        if scan {
            let request = VNDetectBarcodesRequest()
            request.symbologies = [.qr]
            guard let cg = output.cgImage else { throw AppError("无法读取二维码图片。") }
            do { try VNImageRequestHandler(cgImage: cg, options: [:]).perform([request]) }
            catch { throw AppError("二维码识别失败，请重新拍摄。") }
            guard let raw = request.results?.first?.payloadStringValue, !raw.isEmpty else {
                throw AppError("没有找到二维码，请选取清晰、带白边的完整配对码。")
            }
            return ["raw": raw]
        }
        for quality: CGFloat in [0.9, 0.78, 0.65] {
            if let data = output.jpegData(compressionQuality: quality), data.count <= 2 * 1024 * 1024 {
                return ["data": "data:image/jpeg;base64," + data.base64EncodedString(), "size": data.count]
            }
        }
        throw AppError("图片过大，请裁剪后重试。")
    }

    static func safeName(_ input: String) -> String {
        let invalid = CharacterSet.controlCharacters.union(CharacterSet(charactersIn: "/\\:*?\"<>|"))
        var name = input.components(separatedBy: invalid).joined(separator: "_")
            .trimmingCharacters(in: .whitespacesAndNewlines)
        if name.utf8.count > 240 { name = "…" + String(decoding: name.utf8.suffix(230), as: UTF8.self) }
        return name.allSatisfy { $0 == "." } ? "白璃文件" : name
    }

    private static func document(_ url: URL) throws -> [String: Any] {
        let scoped = url.startAccessingSecurityScopedResource()
        defer { if scoped { url.stopAccessingSecurityScopedResource() } }
        var result: Result<[String: Any], Error>?
        var failure: NSError?
        let coordinator = NSFileCoordinator(filePresenter: nil)
        coordinator.coordinate(readingItemAt: url, options: [], error: &failure) { source in
            result = Result { try readFile(source) }
        }
        let unreadable = AppError("无法读取所选文件，请下载到手机后重新选择。")
        guard failure == nil, let result else { throw unreadable }
        return try result.mapError { $0 as? AppError ?? unreadable }.get()
    }

    private static func readFile(_ url: URL) throws -> [String: Any] {
        let maxBytes = 6 * 1024 * 1024
        let info = try url.resourceValues(forKeys: [.fileSizeKey, .isRegularFileKey, .contentTypeKey])
        guard info.isRegularFile == true else { throw AppError("请选取普通文件。") }
        let tooLarge = AppError("单个文件最多 6 MB，请压缩或拆分后添加。")
        guard (info.fileSize ?? 0) <= maxBytes else { throw tooLarge }
        let file = try FileHandle(forReadingFrom: url)
        defer { try? file.close() }
        var data = Data()
        while let part = try file.read(upToCount: 65536), !part.isEmpty {
            guard data.count + part.count <= maxBytes else { throw tooLarge }
            data.append(part)
        }
        guard !data.isEmpty else { throw AppError("所选文件是空的。") }
        guard data.count >= (info.fileSize ?? 0) else { throw AppError("文件未读完整，请下载到手机后重试。") }

        let ext = url.pathExtension.lowercased()
        let type = info.contentType ?? UTType(filenameExtension: ext)
        if type?.conforms(to: .image) == true || ["png", "jpg", "jpeg", "gif", "heic", "heif", "bmp", "webp", "avif"].contains(ext) {
            return try picture(CGImageSourceCreateWithData(data as CFData, nil), scan: false)
        }
        let name = safeName(url.lastPathComponent)
        if ext == "pdf" || type?.conforms(to: .pdf) == true {
            guard data.prefix(1024).range(of: Data("%PDF-".utf8)) != nil else {
                throw AppError("未能识别 PDF，请重新导出文件后添加。")
            }
            var result: [String: Any] = [
                "name": ext == "pdf" ? name : name + ".pdf", "mime": "application/pdf", "size": data.count,
                "data": "data:application/pdf;base64," + data.base64EncodedString()
            ]
            if let pdf = PDFDocument(data: data), !pdf.isLocked, pdf.pageCount > 0, let page = pdf.page(at: 0) {
                result["pages"] = pdf.pageCount
                let thumb = page.thumbnail(of: CGSize(width: 480, height: 480), for: .cropBox)
                if let preview = thumb.jpegData(compressionQuality: 0.8) {
                    result["preview"] = "data:image/jpeg;base64," + preview.base64EncodedString()
                }
            }
            return result
        }
        let text: String
        if ["docx", "pptx", "xlsx"].contains(ext) {
            text = try OfficeText.extract(data, ext)
        } else if type?.conforms(to: .text) == true || textExtensions.contains(ext) {
            text = try plain(data)
        } else {
            throw AppError("请转换为 PDF、DOCX、XLSX、PPTX 或纯文本后添加。")
        }
        guard !text.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty else {
            throw AppError("没有可读取的文字，请另存为 PDF 或照片。")
        }
        return ["name": name, "mime": type?.preferredMIMEType ?? "text/plain", "text": text, "size": data.count]
    }

    private static let textExtensions: Set<String> = Set("""
    txt md markdown csv tsv json jsonl xml html htm css scss js mjs cjs jsx ts tsx vue svelte sql py ipynb
    java kt kts c cpp cc cxx h hpp cs go rs swift rb php dart lua r sh bat ps1 tex log ini cfg conf
    properties toml yaml yml gradle diff patch srt vtt
    """.split(whereSeparator: \.isWhitespace).map(String.init))

    private static func plain(_ data: Data) throws -> String {
        guard data.count <= 4 * OfficeText.maxText + 3 else { throw AppError(OfficeText.tooLong) }
        let utf16 = data.starts(with: [0xff, 0xfe]) || data.starts(with: [0xfe, 0xff])
        let gb = CFStringConvertEncodingToNSStringEncoding(CFStringEncoding(CFStringEncodings.GB_18030_2000.rawValue))
        guard var text = String(data: data, encoding: utf16 ? .utf16 : .utf8)
                ?? (utf16 ? nil : String(data: data, encoding: String.Encoding(rawValue: gb))) else {
            throw AppError("无法识别文字编码，请另存为 UTF-8 文本后添加。")
        }
        if text.hasPrefix("\u{feff}") { text.removeFirst() }
        guard text.utf16.count <= OfficeText.maxText else { throw AppError(OfficeText.tooLong) }
        guard !text.unicodeScalars.contains(where: { $0.properties.generalCategory == .control && !$0.properties.isWhitespace }) else {
            throw AppError("文件包含非文本内容，请转换为纯文本或 PDF 后添加。")
        }
        return text
    }
}

// OOXML is a ZIP of XML parts. Inspect its central directory first, then inflate only
// the document, sheet or slide text. No archive path is written to disk.
private final class OfficeText: NSObject, XMLParserDelegate {
    static let maxText = 100_000
    static let tooLong = "正文超过 10 万字符，请拆分为较小的文件后添加。"
    private static let tooBig = "文档展开后过大，请拆分或导出为 PDF。"
    private static let invalid = "文档无法读取，请解除加密或重新导出为 Office 文档或 PDF。"

    private static func parts(_ data: Data) throws -> [String: Data] {
        func u16(_ i: Int) -> Int { Int(data[i]) | (Int(data[i + 1]) << 8) }
        func u32(_ i: Int) -> Int { u16(i) | (u16(i + 2) << 16) }
        let invalidFile = AppError(invalid)
        let search = max(0, data.count - 65557)..<data.count
        guard let end = data.range(of: Data([0x50, 0x4b, 0x05, 0x06]), options: .backwards, in: search)?.lowerBound,
              end + 22 <= data.count, end + 22 + u16(end + 20) == data.count,
              u32(end + 4) == 0 else { throw invalidFile }
        let count = u16(end + 10)
        let directory = u32(end + 16)
        guard directory + u32(end + 12) == end else { throw invalidFile }
        guard count <= 2048 else { throw AppError(tooBig) }
        var cursor = directory, total = 0, kept = 0, inputSize = 0
        var offsets = Set<Int>()
        var result = [String: Data]()
        for _ in 0..<count {
            guard cursor + 46 <= end, u32(cursor) == 0x02014b50 else { throw invalidFile }
            let nameStart = cursor + 46
            let nameEnd = nameStart + u16(cursor + 28)
            let next = nameEnd + u16(cursor + 30) + u16(cursor + 32)
            guard next <= end else { throw invalidFile }
            let flags = u16(cursor + 8), method = u16(cursor + 10)
            let compressed = u32(cursor + 20), size = u32(cursor + 24), local = u32(cursor + 42)
            cursor = next
            total += size
            guard total <= 32 * 1024 * 1024 else { throw AppError(tooBig) }
            guard nameEnd - nameStart <= 255 else { continue }
            let path = String(decoding: data[nameStart..<nameEnd], as: UTF8.self)
            guard path.range(of: #"^(word/document\.xml|xl/(workbook\.xml|_rels/workbook\.xml\.rels|sharedStrings\.xml|worksheets/sheet[0-9]+\.xml)|ppt/(presentation\.xml|_rels/presentation\.xml\.rels|slides/slide[0-9]+\.xml))$"#,
                             options: .regularExpression) != nil else { continue }
            kept += size
            guard kept <= 10 * 1024 * 1024 else { throw AppError(tooBig) }
            inputSize += compressed
            guard result[path] == nil, flags & 1 == 0, local + 30 <= directory,
                  offsets.insert(local).inserted, inputSize <= directory,
                  u32(local) == 0x04034b50, u16(local + 8) == method else { throw invalidFile }
            let start = local + 30 + u16(local + 26) + u16(local + 28)
            guard start + compressed <= directory, compressed > 0, size > 0 else { throw invalidFile }
            if method == 0, compressed == size {
                result[path] = data.subdata(in: start..<(start + size))
            } else if method == 8 {
                // Leave one extra byte so a false uncompressed size cannot silently truncate a part.
                var xml = Data(count: size + 1)
                let decoded = xml.withUnsafeMutableBytes { (output: UnsafeMutableRawBufferPointer) in
                    data.withUnsafeBytes { (input: UnsafeRawBufferPointer) -> Int in
                        guard let dst = output.bindMemory(to: UInt8.self).baseAddress,
                              let src = input.bindMemory(to: UInt8.self).baseAddress else { return 0 }
                        return compression_decode_buffer(dst, size + 1, src + start, compressed, nil, COMPRESSION_ZLIB)
                    }
                }
                guard decoded == size else { throw invalidFile }
                xml.removeLast()
                result[path] = xml
            } else { throw invalidFile }
        }
        return result
    }

    private enum Part { case relationships, order, strings, cells, body }
    private var part = Part.body
    private var failure: AppError?
    private var targets = [String: String]()
    private var order = [(id: String, name: String)]()
    private var shared = [String]()
    private var sharedSize = 0
    private var output = "", value = "", expression = "", ref = "", cellType = ""
    private var outputLength = 0, valueLength = 0
    private var reading = false, hasText = false

    static func extract(_ data: Data, _ ext: String) throws -> String {
        let files = try parts(data)
        let reader = OfficeText()
        if ext == "docx" {
            try reader.parse(files["word/document.xml"], as: .body)
        } else {
            let excel = ext == "xlsx"
            let folder = excel ? "xl/" : "ppt/"
            let master = excel ? "workbook.xml" : "presentation.xml"
            try reader.parse(files[folder + "_rels/" + master + ".rels"], as: .relationships)
            try reader.parse(files[folder + master], as: .order)
            if excel, let strings = files["xl/sharedStrings.xml"] { try reader.parse(strings, as: .strings) }
            var seen = Set<String>()
            for (index, item) in reader.order.enumerated() {
                guard let target = reader.targets[item.id] else { throw AppError(invalid) }
                let path = target.hasPrefix("/") ? String(target.dropFirst()) : folder + target
                guard path.hasPrefix(excel ? "xl/worksheets/" : "ppt/slides/"),
                      seen.insert(path).inserted else { throw AppError(invalid) }
                reader.append(excel ? "\n【工作表：\(item.name)】\n" : "\n【第 \(index + 1) 页】\n")
                try reader.parse(files[path], as: excel ? .cells : .body)
            }
        }
        return reader.hasText ? reader.output.trimmingCharacters(in: .whitespacesAndNewlines) : ""
    }

    private func parse(_ data: Data?, as section: Part) throws {
        guard let data else { throw AppError(Self.invalid) }
        let utf16 = data.starts(with: [0xff, 0xfe]) || data.starts(with: [0xfe, 0xff])
        guard var xml = String(data: data, encoding: utf16 ? .utf16 : .utf8),
              !xml.contains("\0"), !xml.contains("<!DOCTYPE"), !xml.contains("<!ENTITY") else {
            throw AppError(Self.invalid)
        }
        if xml.hasPrefix("\u{feff}") { xml.removeFirst() }
        if xml.hasPrefix("<?xml "), let end = xml.range(of: "?>") {
            xml.removeSubrange(xml.startIndex..<end.upperBound)
        }
        part = section
        reading = false
        let parser = XMLParser(data: Data(xml.utf8))
        parser.shouldResolveExternalEntities = false
        parser.externalEntityResolvingPolicy = .never
        parser.delegate = self
        let ok = parser.parse()
        if let failure { throw failure }
        if !ok { throw AppError(Self.invalid) }
    }

    private func append(_ text: String) {
        outputLength += text.utf16.count
        guard outputLength <= Self.maxText else { failure = AppError(Self.tooLong); return }
        output += text
    }

    private func tag(_ name: String) -> String {
        String(name.split(separator: ":").last ?? "")
    }

    func parser(_ parser: XMLParser, didStartElement elementName: String, namespaceURI: String?,
                qualifiedName qName: String?, attributes attrs: [String: String]) {
        guard failure == nil else { parser.abortParsing(); return }
        let element = tag(elementName)
        switch part {
        case .relationships:
            if element == "Relationship", attrs["TargetMode"] != "External",
               let id = attrs["Id"], let target = attrs["Target"] {
                if targets.count >= 4096 { failure = AppError(Self.tooBig); return }
                targets[id] = target
            }
        case .order:
            if element == "sheet" || element == "sldId",
               let id = attrs.first(where: { $0.key.hasSuffix(":id") })?.value {
                if order.count >= 2048 { failure = AppError(Self.tooBig); return }
                order.append((id, attrs["name"] ?? ""))
            }
        case .body:
            if element == "t" { reading = true }
            else if element == "tab" { append("\t") }
            else if element == "br" { append("\n") }
        case .strings, .cells:
            if element == "si" || element == "c" {
                cellType = attrs["t"] ?? ""
                ref = attrs["r"] ?? ""
                expression = ""
                value = ""
                valueLength = 0
            }
            if element == "t" || element == "v" || element == "f" { reading = true }
        }
    }

    func parser(_ parser: XMLParser, foundCharacters string: String) {
        guard reading, failure == nil else { return }
        if part == .body {
            if !string.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty { hasText = true }
            append(string)
        } else {
            valueLength += string.utf16.count
            guard valueLength <= Self.maxText else { failure = AppError(Self.tooLong); return }
            value += string
        }
    }

    func parser(_ parser: XMLParser, didEndElement elementName: String, namespaceURI: String?,
                qualifiedName qName: String?) {
        guard failure == nil else { parser.abortParsing(); return }
        let element = tag(elementName)
        if element == "t" || element == "v" || element == "f" { reading = false }
        if part == .body {
            if element == "p" || element == "tr" { append("\n") }
            if element == "tc" { append("\t") }
        } else if part == .strings && element == "si" {
            sharedSize += valueLength + 1
            guard sharedSize <= Self.maxText * 2 else { failure = AppError(Self.tooBig); return }
            shared.append(value)
        } else if part == .cells {
            switch element {
            case "row": append("\n")
            case "f":
                expression = value
                value = ""
                valueLength = 0
            case "c":
                if value.isEmpty {
                    if !expression.isEmpty { value = "=" + expression }
                } else if cellType == "s" {
                    guard let i = Int(value.trimmingCharacters(in: .whitespacesAndNewlines)), shared.indices.contains(i)
                    else { failure = AppError(Self.invalid); return }
                    value = shared[i]
                } else if cellType == "b" {
                    value = value == "1" ? "TRUE" : "FALSE"
                }
                if !value.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty {
                    hasText = true
                    append((ref.isEmpty ? "" : ref + ": ") + value + "\t")
                }
            default: break
            }
        }
    }
}
