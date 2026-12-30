import Foundation
import CoreFoundation
#if canImport(Darwin)
import Darwin
#elseif canImport(Glibc)
import Glibc
#endif
#if canImport(FoundationNetworking)
import FoundationNetworking
#endif
#if canImport(FoundationXML)
import FoundationXML
#endif

private typealias APIObject = [String: Any]
private let megabyte = 1_048_576

private func trimmed(_ value: Any?) -> String {
    (value as? String ?? "").trimmingCharacters(in: .whitespacesAndNewlines)
}

private func hasValue(_ value: Any?) -> Bool {
    value != nil && !(value is NSNull)
}

private func parseObject(_ data: Data) throws -> APIObject {
    guard let obj = (try? JSONSerialization.jsonObject(with: data)) as? APIObject else {
        throw AppError("接口返回格式无效，请检查模型名称和接口类型。")
    }
    return obj
}

private func webURL(_ raw: String) -> URL? {
    guard !raw.isEmpty, raw.utf8.count <= 16384, !raw.contains("\\"),
          let url = URL(string: raw), ["https", "http"].contains(url.scheme?.lowercased() ?? ""),
          let host = url.host, !host.isEmpty, url.user == nil, url.password == nil,
          (1...65535).contains(url.port ?? 443) else { return nil }
    return url
}

struct ModelAPI {
    static func run(_ method: String, params: [String: Any], api: [String: String],
                    image: [String: String], picpi: [String: String],
                    delta: @escaping (String) -> Void) async throws -> [String: Any] {
        do {
            try Task.checkCancellation()
            switch method {
            case "chat":
                guard let endpoint = params["endpoint"] as? String,
                      ["responses", "chat/completions"].contains(endpoint),
                      let body = params["body"] as? APIObject else {
                    throw AppError("请检查聊天接口类型和消息格式。")
                }
                let request = try authorized(api, endpoint, body, timeout: 240)
                let reply = ChatStream(delta: delta)
                _ = try await load(request, limit: 16 * megabyte, service: "聊天接口", chat: reply)
                return try reply.result()
            case "generate":
                let provider = params["provider"] as? String
                if provider == "picpi" {
                    guard picpi["base"] == "https://api.picpi.top/v1" else {
                        throw AppError("请先在生图设置中保存 PicPi 密钥。")
                    }
                    return try await generate(params, picpi)
                }
                guard provider == nil, let useChat = params["useChat"] as? Bool else {
                    throw AppError("请检查生图服务设置。")
                }
                return try await generate(params, useChat ? api : image)
            case "orangeUsage":
                guard api["base"] == "https://api.orange30.top/v1" else {
                    throw AppError("仅支持查询橘子聊天接口的账单。")
                }
                let request = try authorized(api, "usage", nil, timeout: 15)
                let data = try await load(request, limit: 65536, service: "橘子账单")
                return try orangeSummary(parseObject(data))
            case "webLookup":
                return try await lookup(trimmed(params["query"]))
            default: throw AppError("当前版本不支持这个操作。")
            }
        } catch let error as AppError {
            throw error
        } catch {
            if Task.isCancelled || error is CancellationError || (error as? URLError)?.code == .cancelled {
                throw AppError("已取消")
            }
            if (error as? URLError)?.code == .timedOut { throw AppError("连接或等待回复超时，请稍后重试。") }
            // URLSession errors may contain the URL, including signed download parameters.
            throw AppError("连接中断，请检查网络和服务地址后重试。")
        }
    }

    private static func authorized(_ config: [String: String], _ endpoint: String,
                                   _ body: APIObject?, timeout: TimeInterval) throws -> URLRequest {
        let key = trimmed(config["key"])
        guard !key.isEmpty, key.rangeOfCharacter(from: .controlCharacters) == nil else {
            throw AppError("请先在设置中填写所选接口的密钥。")
        }
        guard let base = webURL(trimmed(config["base"])), base.scheme?.lowercased() == "https",
              base.query == nil, base.fragment == nil else {
            throw AppError("请填写有效的 HTTPS 接口地址。")
        }
        var request = URLRequest(url: base.appendingPathComponent(endpoint), timeoutInterval: timeout)
        request.setValue("Bearer " + key, forHTTPHeaderField: "Authorization")
        let streaming = body?["stream"] as? Bool == true
        request.setValue(streaming ? "text/event-stream" : "application/json", forHTTPHeaderField: "Accept")
        if let body {
            guard JSONSerialization.isValidJSONObject(body) else { throw AppError("请求参数格式无效。") }
            request.httpMethod = "POST"
            request.setValue("application/json; charset=utf-8", forHTTPHeaderField: "Content-Type")
            request.httpBody = try JSONSerialization.data(withJSONObject: body)
        }
        return request
    }

    private static func load(_ request: URLRequest, limit: Int, service: String,
                             chat: ChatStream? = nil) async throws -> Data {
        let config = URLSessionConfiguration.ephemeral
        config.httpCookieStorage = nil
        config.httpShouldSetCookies = false
        config.urlCache = nil
        config.urlCredentialStorage = nil
        config.timeoutIntervalForResource = max(request.timeoutInterval, 15) * 2
        let receiver = APIReceiver(limit: limit, service: service)
        let chunks = AsyncThrowingStream<Data, Error> { continuation in
            receiver.continuation = continuation
        }
        let session = URLSession(configuration: config, delegate: receiver, delegateQueue: nil)
        defer { session.invalidateAndCancel() }
        let task = session.dataTask(with: request)
        task.resume()
        var data = Data()
        var tailStarted = false
        do {
            for try await chunk in chunks {
                try Task.checkCancellation()
                guard let chat else { data.append(chunk); continue }
                try chat.receive(chunk)
                if chat.closed { break }
                if chat.finished && !tailStarted {
                    // Chat Completions can send optional billing details after finish_reason.
                    tailStarted = true
                    let wait = chat.usage.hasTokens ? 0.25 : 1.5
                    DispatchQueue.global().asyncAfter(deadline: .now() + wait) { task.cancel() }
                }
            }
        } catch {
            if chat?.finished != true { throw error }
        }
        try Task.checkCancellation()
        return data
    }
}

// URLSession delivers these callbacks on a serial queue; parse on the consuming task.
private final class APIReceiver: NSObject, URLSessionDataDelegate, @unchecked Sendable {
    var continuation: AsyncThrowingStream<Data, Error>.Continuation?
    private var remaining: Int
    private let service: String

    init(limit: Int, service: String) {
        remaining = limit
        self.service = service
    }

    func urlSession(_ session: URLSession, task: URLSessionTask,
                    willPerformHTTPRedirection response: HTTPURLResponse, newRequest request: URLRequest,
                    completionHandler: @escaping (URLRequest?) -> Void) {
        completionHandler(nil)
    }

    func urlSession(_ session: URLSession, dataTask: URLSessionDataTask, didReceive response: URLResponse,
                    completionHandler: @escaping (URLSession.ResponseDisposition) -> Void) {
        let status = (response as? HTTPURLResponse)?.statusCode ?? 0
        guard (200...299).contains(status) else {
            let reason: String
            switch status {
            case 300...399: reason = "接口要求跳转，请核对 HTTPS 地址。"
            case 400, 422: reason = "请检查模型、接口类型及所选功能是否兼容。"
            case 401, 403: reason = "请检查密钥和访问权限。"
            case 404, 405: reason = "请检查服务地址、接口类型和模型名称。"
            case 413: reason = "请求过大，请减少附件或分批发送。"
            case 429: reason = "请求太频繁或额度不足，请稍后重试。"
            default: reason = "请求失败，请稍后重试。"
            }
            continuation?.finish(throwing: AppError("\(service)（\(status)）：\(reason)"))
            completionHandler(.cancel)
            return
        }
        guard response.expectedContentLength <= Int64(remaining) else {
            continuation?.finish(throwing: AppError("\(service)返回内容超过大小限制。"))
            completionHandler(.cancel)
            return
        }
        completionHandler(.allow)
    }

    func urlSession(_ session: URLSession, dataTask: URLSessionDataTask, didReceive data: Data) {
        guard data.count <= remaining else {
            continuation?.finish(throwing: AppError("\(service)返回内容超过大小限制。"))
            dataTask.cancel()
            return
        }
        remaining -= data.count
        continuation?.yield(data)
    }

    func urlSession(_ session: URLSession, task: URLSessionTask, didCompleteWithError error: Error?) {
        continuation?.finish(throwing: error)
    }
}

private func number(_ value: Any?) -> Double? {
    guard let n = value as? NSNumber, CFGetTypeID(n) != CFBooleanGetTypeID(),
          n.doubleValue.isFinite else { return nil }
    return n.doubleValue
}

private struct APIUsage {
    private(set) var values = APIObject()
    private var cachePriority = 0
    private var writePriority = 0
    var hasTokens: Bool { values["input"] != nil || values["output"] != nil || values["total"] != nil }

    mutating func model(_ response: APIObject) {
        let name = trimmed(response["model"])
        if !name.isEmpty && name.utf16.count <= 256 { values["model"] = name }
    }

    private mutating func cost(_ source: APIObject) {
        let cost = source["cost"] as? APIObject
        let usd = !hasValue(source["cost"]) && hasValue(source["cost_usd"])
        let amount = usd ? source["cost_usd"] : (cost?["amount"] ?? source["cost"])
        let currency = usd ? "USD" : trimmed(cost?["currency"] ?? source["currency"]).uppercased()
        guard let n = number(amount), n >= 0,
              Locale.Currency.isoCurrencies.contains(where: { $0.identifier == currency }) else { return }
        values["cost"] = n
        values["currency"] = currency
    }

    @discardableResult
    private mutating func read(_ source: APIObject, _ name: String, _ keys: String...) -> Bool {
        for key in keys {
            guard let n = number(source[key]), (0...9_007_199_254_740_991).contains(n),
                  n.rounded() == n else { continue }
            values[name] = Int64(n)
            return true
        }
        return false
    }

    // Snapshots can repeat across terminal events; never sum them. A protocol-specific
    // detail (including zero) takes precedence over a relay's fallback field.
    mutating func accept(_ response: APIObject, chat: Bool = false) {
        model(response)
        cost(response)
        guard let raw = response["usage"] as? APIObject else { return }
        read(raw, "input", "input_tokens", "prompt_tokens")
        read(raw, "output", "output_tokens", "completion_tokens")
        read(raw, "total", "total_tokens")
        read(raw, "reasoning", "reasoning_tokens")
        for name in ["completion_tokens_details", "output_tokens_details"] {
            if let details = raw[name] as? APIObject { read(details, "reasoning", "reasoning_tokens") }
        }
        let prompt = raw["prompt_tokens_details"] as? APIObject ?? [:]
        let input = raw["input_tokens_details"] as? APIObject ?? [:]
        let sources = [raw, chat ? input : prompt, chat ? prompt : input]
        for (index, source) in sources.enumerated() {
            let priority = index + 1
            if priority >= cachePriority,
               read(source, "cached", index == 0 ? "prompt_cache_hit_tokens" : "cached_tokens", "cached_tokens") {
                cachePriority = priority
            }
            if priority >= writePriority,
               read(source, "cacheWrite", "cache_write_tokens", "cache_write_input_tokens", "cache_creation_input_tokens") {
                writePriority = priority
                values["cacheWriteStandalone"] = index == 0 ? true : nil
            }
        }
        cost(raw)
    }

    func attach(_ result: inout APIObject) {
        if !values.isEmpty { result["usage"] = values }
    }
}

private final class ChatStream {
    private let delta: (String) -> Void
    private var partial = Data()
    private var json = Data()
    private var streaming = false
    private var text = ""
    private var pending = ""
    private var lastFlush: TimeInterval = 0
    private var draw = DrawingTool()
    private var sources = APISources()
    private(set) var usage = APIUsage()
    private(set) var finished = false
    private(set) var closed = false

    init(delta: @escaping (String) -> Void) { self.delta = delta }

    func receive(_ data: Data) throws {
        // Split bytes, not strings: a UTF-8 scalar can straddle network packets.
        var start = data.startIndex
        for i in data.indices where data[i] == 10 || data[i] == 13 {
            partial.append(contentsOf: data[start..<i])
            try line()
            if closed { return }
            start = i + 1
        }
        partial.append(contentsOf: data[start...])
    }

    private func line() throws {
        defer { partial.removeAll(keepingCapacity: true) }
        guard !partial.isEmpty else { return }
        guard var row = String(data: partial, encoding: .utf8) else {
            throw AppError("聊天接口返回了无效文本。")
        }
        if row.hasPrefix("\u{FEFF}") { row.removeFirst() }
        row = trimmed(row)
        if row.isEmpty { return }
        if row.hasPrefix(":") || row.hasPrefix("event:") {
            streaming = true
        } else if row.hasPrefix("data:") {
            streaming = true
            let payload = String(row.dropFirst(5)).trimmingCharacters(in: .whitespaces)
            if payload == "[DONE]" { finished = true; closed = true; return }
            guard !payload.isEmpty else { return }
            let frame = Data(payload.utf8)
            if finished {
                if let trailer = try? parseObject(frame), usageRecord(trailer) {
                    usage.accept(trailer, chat: true)
                    if usage.hasTokens && usage.values["cached"] != nil && usage.values["cacheWrite"] != nil {
                        closed = true
                    }
                }
            } else {
                try event(parseObject(frame))
            }
        } else if !streaming {
            json.append(partial)
            json.append(10)
        }
    }

    private func usageRecord(_ msg: APIObject) -> Bool {
        if let choices = msg["choices"] as? [Any] {
            if !choices.isEmpty { return false }
        } else if let type = msg["type"] as? String, type != "usage" { return false }
        return hasValue(msg["usage"]) || hasValue(msg["cost"]) || hasValue(msg["cost_usd"])
    }

    private func content(_ part: Any?) -> String {
        if let str = part as? String { return str }
        var result = ""
        for entry in part as? [APIObject] ?? [] {
            switch entry["type"] as? String {
            case "text", "output_text": result += entry["text"] as? String ?? ""
            case "refusal": result += entry["refusal"] as? String ?? ""
            default: break
            }
        }
        return result
    }

    private func whole(_ obj: APIObject) -> String {
        if let choice = (obj["choices"] as? [APIObject])?.first {
            guard let message = (choice["message"] ?? choice["delta"]) as? APIObject else {
                return content(choice["text"])
            }
            let body = content(message["content"])
            return body.isEmpty ? content(message["refusal"]) : body
        }
        var body = content(obj["output_text"])
        if !body.isEmpty { return body }
        for item in obj["output"] as? [APIObject] ?? [] where item["type"] as? String == "message" {
            body += content(item["content"])
        }
        return body
    }

    private func terminal(_ msg: APIObject) throws -> Bool {
        let type = trimmed(msg["type"])
        let response = msg["response"] as? APIObject ?? msg
        let status = trimmed(response["status"])
        if type == "error" || type == "response.failed" || status == "failed" ||
            hasValue(msg["error"]) || hasValue(response["error"]) {
            throw AppError("聊天服务未能完成回复，请检查模型权限、额度和接口格式。")
        }
        if ["response.incomplete", "response.cancelled"].contains(type) ||
            ["incomplete", "cancelled"].contains(status) || hasValue(response["incomplete_details"]) {
            throw AppError("聊天接口未完成回复，请缩短问题或稍后重试。")
        }
        if (!streaming || type == "response.completed") && ["in_progress", "queued"].contains(status) {
            throw AppError("聊天接口仍在处理，尚未返回完整回复。")
        }
        switch (msg["choices"] as? [APIObject])?.first?["finish_reason"] as? String {
        case "length": throw AppError("聊天回复达到长度上限，请缩短问题或分段提问。")
        case "content_filter": throw AppError("聊天接口未能返回完整回复，请调整问题。")
        case "stop", "tool_calls", "function_call": return true
        default: return type == "response.completed"
        }
    }

    private func event(_ msg: APIObject) throws {
        let type = trimmed(msg["type"])
        finished = try terminal(msg)
        draw.accept(msg, streaming: true)
        sources.accept(msg)
        if finished || usageRecord(msg) { usage.accept(msg, chat: !type.hasPrefix("response.")) }
        else { usage.model(msg) }
        let response = msg["response"] as? APIObject ?? [:]
        if finished { usage.accept(response) } else { usage.model(response) }
        if finished {
            closed = msg["choices"] == nil ||
                (usage.hasTokens && usage.values["cached"] != nil && usage.values["cacheWrite"] != nil)
        }
        var chunk = ""
        switch type {
        case "response.output_text.delta", "response.refusal.delta":
            chunk = content(msg["delta"])
        case "response.output_text.done" where text.isEmpty:
            chunk = content(msg["text"])
        case "response.completed":
            let full = whole(response)
            if full.utf8.starts(with: text.utf8) {
                chunk = String(decoding: full.utf8.dropFirst(text.utf8.count), as: UTF8.self)
            }
        default:
            if msg["choices"] != nil { chunk = whole(msg) }
        }
        guard !chunk.isEmpty else { return }
        text += chunk
        pending += chunk
        let now = ProcessInfo.processInfo.systemUptime
        if now - lastFlush >= 0.04 {
            delta(pending)
            pending = ""
            lastFlush = now
        }
    }

    func result() throws -> APIObject {
        if !closed && !partial.isEmpty {
            if finished { try? line() }
            else { try line() }
        }
        if streaming {
            guard finished else { throw AppError("聊天回复中断，未收到完整结果。请稍后重试。") }
        } else {
            let msg = try parseObject(json)
            _ = try terminal(msg)
            draw.accept(msg, streaming: false)
            sources.accept(msg)
            usage.accept(msg, chat: msg["choices"] != nil)
            text = whole(msg)
        }
        var result = draw.result()
        if text.isEmpty && result.isEmpty {
            throw AppError(draw.seen ? "未收到完整有效的绘画请求，请重试或点「画图」。"
                           : "没有收到文字回复，请核对模型名称和接口格式。")
        }
        if !pending.isEmpty { delta(pending) }
        result["text"] = text
        sources.attach(&result)
        usage.attach(&result)
        return result
    }
}

private extension ModelAPI {
    static func generate(_ params: APIObject, _ config: [String: String]) async throws -> APIObject {
        let prompt = trimmed(params["prompt"]), model = trimmed(params["model"])
        guard !prompt.isEmpty, !model.isEmpty else { throw AppError("请填写生图模型和画面描述。") }
        var body: APIObject = ["prompt": prompt, "model": model, "n": 1]
        for key in ["size", "quality", "output_format", "background"] {
            let value = trimmed(params[key])
            if !value.isEmpty { body[key] = value }
        }
        if trimmed(body["output_format"]).lowercased() == "jpeg" &&
            trimmed(body["background"]).lowercased() == "transparent" {
            throw AppError("JPEG 不支持透明背景，请改用 PNG 或 WebP。")
        }
        let request = try authorized(config, "images/generations", body, timeout: 600)
        let data = try await load(request, limit: 17 * megabyte, service: "生图接口")
        let response = try parseObject(data)
        guard let item = (response["data"] as? [APIObject])?.first else {
            throw AppError("服务没有返回图片，请核对生图模型和接口。")
        }
        var usage = APIUsage()
        usage.accept(response)
        try Task.checkCancellation()
        let image: Data
        if var encoded = item["b64_json"] as? String, !encoded.isEmpty {
            if encoded.hasPrefix("data:image/"), let comma = encoded.firstIndex(of: ",") {
                encoded = String(encoded[encoded.index(after: comma)...])
            }
            guard let decoded = Data(base64Encoded: encoded, options: .ignoreUnknownCharacters),
                  !decoded.isEmpty, decoded.count <= 12 * megabyte else {
                throw AppError("图片无效或超过 12 MB，请检查生图设置。")
            }
            image = decoded
        } else {
            guard let url = webURL(trimmed(item["url"])), url.scheme?.lowercased() == "https",
                  (url.port ?? 443) == 443, url.fragment == nil,
                  let host = url.host, publicAddress(host) else {
                throw AppError("没有可用的公网 HTTPS 图片链接，请检查生图服务。")
            }
            let download = URLRequest(url: url, timeoutInterval: 60)
            image = try await load(download, limit: 12 * megabyte, service: "图片下载")
        }
        try Task.checkCancellation()
        var result = try Generated.store(image)
        usage.attach(&result)
        return result
    }

    static func orangeSummary(_ obj: APIObject) throws -> APIObject {
        func amount(_ value: Any?) -> Double? {
            guard let n = number(value) ?? Double(trimmed(value)), n.isFinite else { return nil }
            return n
        }
        if obj["isValid"] as? Bool == false { throw AppError("橘子未确认密钥有效，请检查聊天设置。") }
        let quota = obj["quota"] as? APIObject ?? [:]
        let limited = hasValue(quota["remaining"])
        let remaining = hasValue(obj["balance"]) ? obj["balance"] : obj["remaining"]
        let balance = amount(limited ? quota["remaining"] : remaining)
        let usage = obj["usage"] as? APIObject
        let daily = usage?["today"] as? APIObject
        let today = amount(daily?["actual_cost"])
        guard balance != nil || today != nil else { throw AppError("橘子未返回余额或今日实扣。") }
        let unit = trimmed(quota["unit"] ?? obj["unit"] ?? "USD").uppercased()
        let valid = unit.range(of: "^[A-Z]{3}$", options: .regularExpression) != nil
        return ["limited": limited, "balance": (balance as Any?) ?? NSNull(),
                "today": (today as Any?) ?? NSNull(), "currency": valid ? unit : ""]
    }

    // Only fetch HTTPS image links when every resolved address is public.
    static func publicAddress(_ host: String) -> Bool {
        let name = host.trimmingCharacters(in: CharacterSet(charactersIn: "[]"))
        guard !name.contains("%"), !name.isEmpty else { return false }
        var first: UnsafeMutablePointer<addrinfo>?
        guard getaddrinfo(name, nil, nil, &first) == 0, let head = first else { return false }
        defer { freeaddrinfo(head) }
        var current = first
        while let info = current?.pointee {
            current = info.ai_next
            guard let address = info.ai_addr else { return false }
            if info.ai_family == AF_INET {
                var ip = UnsafeRawPointer(address).assumingMemoryBound(to: sockaddr_in.self).pointee.sin_addr
                let bytes = withUnsafeBytes(of: &ip) { Array($0) }
                let a = bytes[0], b = bytes[1], c = bytes[2]
                if a == 0 || a == 10 || a == 127 || a >= 224 || (a == 100 && (64...127).contains(b))
                    || (a == 169 && b == 254) || (a == 172 && (16...31).contains(b))
                    || (a == 192 && (b == 0 || b == 168 || (b == 88 && c == 99)))
                    || (a == 198 && (b == 18 || b == 19 || (b == 51 && c == 100)))
                    || (a == 203 && b == 0 && c == 113) { return false }
            } else if info.ai_family == AF_INET6 {
                var ip = UnsafeRawPointer(address).assumingMemoryBound(to: sockaddr_in6.self).pointee.sin6_addr
                let bytes = withUnsafeBytes(of: &ip) { Array($0) }
                if bytes[0] & 0xe0 != 0x20 || (bytes[0] == 0x20 && (bytes[1] == 2 ||
                    (bytes[1] == 1 && (bytes[2] < 2 || (bytes[2] == 13 && bytes[3] == 184))))) {
                    return false
                }
            } else { return false }
        }
        return true
    }

    static func lookup(_ query: String) async throws -> APIObject {
        guard !query.isEmpty && query.utf16.count <= 500 else {
            throw AppError("搜索词请填写 1 到 500 个字符。")
        }
        var parts = URLComponents()
        parts.scheme = "https"
        parts.host = "cn.bing.com"
        parts.path = "/search"
        parts.queryItems = [URLQueryItem(name: "format", value: "rss"), URLQueryItem(name: "q", value: query)]
        parts.percentEncodedQuery = parts.percentEncodedQuery?.replacingOccurrences(of: "+", with: "%2B")
        guard let url = parts.url else { throw AppError("无法构建搜索地址。") }
        var request = URLRequest(url: url, timeoutInterval: 8)
        request.setValue("application/rss+xml, application/xml, text/xml", forHTTPHeaderField: "Accept")
        let data = try await load(request, limit: megabyte / 2, service: "必应搜索")
        return try BingResults().parse(data)
    }
}

private final class BingResults: NSObject, XMLParserDelegate {
    private var path = [String]()
    private var row = [String: String]()
    private var seen = Set<String>()
    private var sources = [[String: String]]()
    private var channel = false

    func parse(_ data: Data) throws -> APIObject {
        let invalid = AppError("必应未返回可用的搜索结果，请稍后再试。")
        guard let xml = String(data: data, encoding: .utf8), !xml.contains("\0"),
              !xml.contains("<!DOCTYPE"), !xml.contains("<!ENTITY") else { throw invalid }
        let parser = XMLParser(data: data)
        parser.shouldResolveExternalEntities = false
        parser.delegate = self
        guard parser.parse(), channel else { throw invalid }
        return ["sources": sources]
    }

    func parser(_ parser: XMLParser, didStartElement elementName: String,
                namespaceURI: String?, qualifiedName qName: String?,
                attributes attributeDict: [String: String] = [:]) {
        guard path.count < 20 else { parser.abortParsing(); return }
        path.append(elementName)
        if path == ["rss", "channel"] { channel = true }
        if path == ["rss", "channel", "item"] { row = [:] }
    }

    func parser(_ parser: XMLParser, foundCharacters string: String) {
        guard path.count == 4, path.prefix(3).elementsEqual(["rss", "channel", "item"]),
              let key = path.last, ["link", "title", "description"].contains(key) else { return }
        row[key, default: ""] += string
    }

    func parser(_ parser: XMLParser, foundCDATA CDATABlock: Data) {
        self.parser(parser, foundCharacters: String(decoding: CDATABlock, as: UTF8.self))
    }

    func parser(_ parser: XMLParser, didEndElement elementName: String,
                namespaceURI: String?, qualifiedName qName: String?) {
        guard !path.isEmpty else { return }
        defer { path.removeLast() }
        guard path == ["rss", "channel", "item"], sources.count < 8 else { return }
        let title = clean(row["title"], 200)
        let raw = trimmed(row["link"])
        guard !title.isEmpty, raw.utf16.count <= 4096, let url = webURL(raw),
              seen.insert(url.absoluteString).inserted else { return }
        sources.append(["title": title, "url": url.absoluteString, "snippet": clean(row["description"], 600)])
    }

    private func clean(_ value: String?, _ limit: Int) -> String {
        let text = (value ?? "").replacingOccurrences(of: #"[\p{Cc}\p{Cf}\s]+"#, with: " ",
                                                      options: .regularExpression)
        return String(trimmed(text).prefix(limit))
    }
}

private struct APISources {
    private var searched = false
    private var citations = [[String: String]]()
    private var consulted = [[String: String]]()

    private static func add(_ entry: APIObject, to list: inout [[String: String]], citation: Bool) {
        let nested = entry["url_citation"] as? APIObject
        guard !citation || nested != nil || entry["type"] as? String == "url_citation" else { return }
        let source = nested ?? entry
        guard let url = webURL(trimmed(source["url"])) else { return }
        let title = String(trimmed(source["title"]).prefix(300))
        if let i = list.firstIndex(where: { $0["url"] == url.absoluteString }) {
            if list[i]["title"] == "" { list[i]["title"] = title }
        } else if list.count < 12 {
            list.append(["title": title, "url": url.absoluteString])
        }
    }

    private mutating func annotations(_ obj: APIObject?) {
        for source in obj?["annotations"] as? [APIObject] ?? [] {
            Self.add(source, to: &citations, citation: true)
        }
    }

    private mutating func item(_ obj: APIObject) {
        let type = trimmed(obj["type"])
        if type == "response.web_search_call.completed" ||
            (type == "web_search_call" && obj["status"] as? String == "completed") {
            searched = true
            let action = obj["action"] as? APIObject
            for source in action?["sources"] as? [APIObject] ?? [] {
                Self.add(source, to: &consulted, citation: false)
            }
        } else if type == "message" {
            for part in obj["content"] as? [APIObject] ?? [] where part["type"] as? String == "output_text" {
                annotations(part)
            }
        } else if type == "output_text" || type == "response.output_text.done" {
            annotations(obj)
        }
    }

    mutating func accept(_ frame: APIObject) {
        var msg = frame
        switch trimmed(frame["type"]) {
        case "response.output_text.annotation.added":
            if let source = frame["annotation"] as? APIObject { Self.add(source, to: &citations, citation: true) }
        case "response.output_item.done", "response.content_part.done":
            if let entry = (frame["item"] ?? frame["part"]) as? APIObject { item(entry) }
        case "response.completed": msg = frame["response"] as? APIObject ?? [:]
        default: item(frame)
        }
        for key in ["output", "output_text"] {
            for entry in msg[key] as? [APIObject] ?? [] { item(entry) }
        }
        if let choice = (msg["choices"] as? [APIObject])?.first {
            annotations(choice["message"] as? APIObject)
            annotations(choice["delta"] as? APIObject)
        }
    }

    mutating func attach(_ result: inout APIObject) {
        guard searched || !citations.isEmpty else { return }
        for source in consulted { Self.add(source, to: &citations, citation: false) }
        result["searched"] = true
        result["sources"] = citations.map { source in
            var row = source
            if row["title"] == "" { row["title"] = URL(string: source["url"] ?? "")?.host }
            return row
        }
    }
}

// Collect a single draw_image suggestion. Only the page can start a billable image request.
private struct DrawingTool {
    private(set) var seen = false
    private var named = false
    private var invalid = false
    private var complete = false
    private var chat = false
    private var legacy = false
    private var added = false
    private var identifiers = [String: String]()
    private var fragments = ""
    private var arguments: String?

    private mutating func identify(_ function: APIObject, chat: Bool) {
        if seen && self.chat != chat { invalid = true }
        seen = true
        self.chat = chat
        if hasValue(function["name"]) {
            guard function["name"] as? String == "draw_image" else { invalid = true; return }
            named = true
        }
    }

    private mutating func track(_ key: String, _ id: Any?) {
        guard hasValue(id) else { return }
        guard let value = id as? String else { invalid = true; return }
        if value.isEmpty { return }
        if let old = identifiers[key], old != value { invalid = true }
        identifiers[key] = value
    }

    private mutating func append(_ value: Any?, partial: Bool) {
        guard let raw = value as? String, raw.utf16.count <= 32768 else { invalid = true; return }
        if partial {
            if arguments != nil || fragments.utf16.count + raw.utf16.count > 32768 { invalid = true }
            else { fragments += raw }
        } else {
            if raw.isEmpty || (!fragments.isEmpty && fragments != raw) || (arguments != nil && arguments != raw) {
                invalid = true
            }
            arguments = raw
        }
    }

    private mutating func choices(_ message: APIObject) {
        guard let choices = message["choices"] as? [APIObject] else { invalid = true; return }
        if choices.isEmpty { return }
        guard choices.count == 1, let first = choices.first, (first["index"] as? Int ?? 0) == 0 else {
            invalid = true
            return
        }
        let partial = first["message"] as? APIObject == nil
        let msg = (first["message"] ?? first["delta"]) as? APIObject ?? [:]
        if !trimmed(msg["refusal"]).isEmpty { invalid = true }
        var function: APIObject?
        if hasValue(msg["tool_calls"]) {
            guard !legacy, let calls = msg["tool_calls"] as? [APIObject], calls.count <= 1 else {
                invalid = true
                return
            }
            if let call = calls.first {
                guard (call["index"] as? Int ?? 0) == 0, (call["type"] as? String ?? "function") == "function",
                      let value = call["function"] as? APIObject else { invalid = true; return }
                track("call", call["id"])
                function = value
            }
        }
        if hasValue(msg["function_call"]) {
            guard (!seen || legacy) && function == nil, let value = msg["function_call"] as? APIObject else {
                invalid = true
                return
            }
            legacy = true
            function = value
        }
        if let function {
            if complete { invalid = true }
            identify(function, chat: true)
            if function["arguments"] != nil { append(function["arguments"], partial: partial) }
        }
        if hasValue(first["finish_reason"]) {
            complete = true
            if first["finish_reason"] as? String != (legacy ? "function_call" : "tool_calls") { invalid = true }
        }
    }

    private mutating func item(_ value: APIObject, index: Int?, start: Bool) {
        let type = trimmed(value["type"])
        guard type == "function_call" else {
            if type.hasSuffix("_call") { invalid = true }
            return
        }
        identify(value, chat: false)
        track("index", index.map { String($0) })
        track("item", value["id"])
        track("call", value["call_id"])
        if start {
            if added { invalid = true }
            added = true
            if !trimmed(value["arguments"]).isEmpty { append(value["arguments"], partial: true) }
        } else {
            if (value["status"] as? String ?? "completed") != "completed" { invalid = true }
            append(value["arguments"], partial: false)
        }
    }

    mutating func accept(_ msg: APIObject, streaming: Bool) {
        if invalid { return }
        if msg["choices"] != nil { choices(msg); return }
        let type = trimmed(msg["type"])
        let index = msg["output_index"] as? Int
        if !streaming || type == "response.completed" {
            let response = streaming ? msg["response"] as? APIObject : msg
            guard let response,
                  (response["status"] as? String ?? (streaming ? "completed" : "")) == "completed" else {
                invalid = true
                return
            }
            for (i, value) in (response["output"] as? [APIObject] ?? []).enumerated() {
                item(value, index: i, start: false)
            }
            complete = true
        } else if type == "response.output_item.added" || type == "response.output_item.done" {
            guard let value = msg["item"] as? APIObject else { invalid = true; return }
            item(value, index: index, start: type.hasSuffix(".added"))
        } else if type == "response.function_call_arguments.delta" || type == "response.function_call_arguments.done" {
            let partial = type.hasSuffix(".delta")
            identify(msg, chat: false)
            track("index", index.map { String($0) })
            track("item", msg["item_id"])
            append(msg[partial ? "delta" : "arguments"], partial: partial)
        } else if type.hasPrefix("response.refusal.") { invalid = true }
    }

    func result() -> APIObject {
        guard seen, named, complete, !invalid else { return [:] }
        let raw = arguments ?? fragments
        guard let obj = try? parseObject(Data(raw.utf8)), obj.keys.allSatisfy({ ["prompt", "caption"].contains($0) }),
              let prompt = obj["prompt"] as? String, !trimmed(prompt).isEmpty, prompt.utf16.count <= 4000 else {
            return [:]
        }
        // JSONSerialization folds duplicate keys; a flat object of strings/null must
        // have exactly one unquoted colon per retained key.
        var fields = 0, quoted = false, escaped = false
        for byte in raw.utf8 {
            if escaped { escaped = false }
            else if byte == 92 && quoted { escaped = true }
            else if byte == 34 { quoted.toggle() }
            else if byte == 58 && !quoted { fields += 1 }
        }
        guard fields == obj.count else { return [:] }
        var result: APIObject = ["drawPrompt": trimmed(prompt)]
        if hasValue(obj["caption"]) {
            guard let caption = obj["caption"] as? String, caption.utf16.count <= 1000 else { return [:] }
            if !trimmed(caption).isEmpty { result["drawCaption"] = trimmed(caption) }
        }
        return result
    }
}
