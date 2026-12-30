import CryptoKit
import Foundation
import Security

struct Computer {
    private struct PairingCode: Decodable {
        let v: Int
        let url: String
        let pin: String
        let code: String
    }

    private static let mib = 1024 * 1024

    static func pair(_ raw: String) async throws -> [String: String] {
        guard raw.utf8.count <= 4096,
              let qr = try? JSONDecoder().decode(PairingCode.self, from: Data(raw.utf8)),
              qr.v == 1, validID(qr.code) else {
            throw AppError("请使用白璃电脑端显示的配对二维码。")
        }
        var base = qr.url
        while base.last == "/" { base.removeLast() }
        let pc = ["url": base, "pin": qr.pin]
        let data = try await send(pc, "/pair", "POST", body: ["code": qr.code], limit: 65536)
        let result = try object(data)
        guard let token = result["token"] as? String, validID(token),
              let name = result["name"] as? String,
              let workspace = result["workspace"] as? String else {
            throw AppError("电脑没有返回有效的配对信息，请重新配对。")
        }
        return ["url": base, "pin": qr.pin, "token": token, "name": name, "workspace": workspace]
    }

    static func request(_ params: [String: Any], pc: [String: String]) async throws -> [String: Any] {
        let path = params["path"] as? String ?? ""
        let method = params["method"] as? String ?? "GET"
        var body: [String: Any]?
        switch (method, path) {
        case ("GET", "/status"):
            break
        case ("POST", "/jobs"):
            guard let job = params["body"] as? [String: Any] else { throw AppError("任务格式不正确。") }
            body = job
        case ("GET", _), ("DELETE", _):
            guard path.range(of: #"\A/jobs/[a-zA-Z0-9_-]+\z"#, options: .regularExpression) != nil else {
                throw AppError("不支持此电脑操作。")
            }
        default:
            throw AppError("不支持此电脑操作。")
        }
        let data = try await send(pc, path, method, body: body, limit: 8 * mib)
        return try object(data)
    }

    static func download(_ params: [String: Any], pc: [String: String]) async throws -> Data {
        guard let path = params["path"] as? String,
              path.range(of: #"\A/jobs/[a-zA-Z0-9_-]+/files/[a-zA-Z0-9_-]+\z"#, options: .regularExpression) != nil else {
            throw AppError("文件地址无效。")
        }
        return try await send(pc, path, "GET", limit: 50 * mib)
    }

    private static func object(_ data: Data) throws -> [String: Any] {
        guard let result = try? JSONSerialization.jsonObject(with: data) as? [String: Any] else {
            throw AppError("电脑返回的内容格式不正确。")
        }
        return result
    }

    private static func validID(_ value: String) -> Bool {
        value.range(of: #"\A[a-zA-Z0-9_-]{1,1024}\z"#, options: .regularExpression) != nil
    }

    // Match the address ranges offered by pc/bridge.mjs, including shared VPN addresses.
    private static func localIPv4(_ host: String) -> Bool {
        let octets = host.split(separator: ".").compactMap { UInt8($0) }
        guard octets.count == 4, octets.map({ String($0) }).joined(separator: ".") == host else {
            return false
        }
        let a = octets[0], b = octets[1]
        return a == 10 || (a == 192 && b == 168) || (a == 172 && (16...31).contains(b))
            || (a == 100 && (64...127).contains(b))
    }

    private static func send(_ pc: [String: String], _ path: String, _ method: String,
                             body: [String: Any]? = nil, limit: Int) async throws -> Data {
        guard let base = pc["url"] else { throw AppError("请先连接电脑。") }
        guard let parts = URLComponents(string: base), let host = parts.host, localIPv4(host),
              let port = parts.port, (1...65535).contains(port), base == "https://\(host):\(port)",
              let url = URL(string: base + path) else {
            throw AppError("电脑地址不正确，请重新扫描。")
        }
        guard let pin = pc["pin"], pin.range(of: #"\A[a-f0-9]{64}\z"#, options: .regularExpression) != nil else {
            throw AppError("配对码缺少有效的电脑证书指纹。")
        }
        var request = URLRequest(url: url, cachePolicy: .reloadIgnoringLocalCacheData, timeoutInterval: 45)
        request.httpMethod = method
        if path != "/pair" {
            guard let token = pc["token"], validID(token) else { throw AppError("请先连接电脑。") }
            request.setValue("Bearer " + token, forHTTPHeaderField: "Authorization")
        }
        if let body {
            guard JSONSerialization.isValidJSONObject(body) else { throw AppError("任务格式不正确。") }
            let encoded = try JSONSerialization.data(withJSONObject: body, options: .withoutEscapingSlashes)
            guard encoded.count <= 12 * mib else { throw AppError("任务内容过大，请缩短消息或更换图片。") }
            request.httpBody = encoded
            request.setValue("application/json; charset=utf-8", forHTTPHeaderField: "Content-Type")
        }
        let config = URLSessionConfiguration.ephemeral
        config.urlCache = nil
        config.urlCredentialStorage = nil
        config.httpCookieStorage = nil
        let stream = AsyncThrowingStream<Data, Error> { chunks in
            let delegate = ComputerTransfer(host: host, port: port, pin: pin, limit: limit, chunks: chunks)
            let session = URLSession(configuration: config, delegate: delegate, delegateQueue: nil)
            chunks.onTermination = { _ in session.invalidateAndCancel() }
            session.dataTask(with: request).resume()
        }
        var data = Data()
        for try await chunk in stream { data.append(chunk) }
        try Task.checkCancellation()
        return data
    }
}

// Each request owns an ephemeral session. Its serial delegate queue owns all mutable state.
private final class ComputerTransfer: NSObject, URLSessionDataDelegate, @unchecked Sendable {
    private let host: String
    private let port: Int
    private let pin: String
    private let chunks: AsyncThrowingStream<Data, Error>.Continuation
    private var limit: Int
    private var received = 0
    private var status = 0
    private var errorBody = Data()
    private var verified = false

    init(host: String, port: Int, pin: String, limit: Int,
         chunks: AsyncThrowingStream<Data, Error>.Continuation) {
        self.host = host
        self.port = port
        self.pin = pin
        self.limit = limit
        self.chunks = chunks
    }

    func urlSession(_ session: URLSession, didReceive challenge: URLAuthenticationChallenge,
                    completionHandler: @escaping (URLSession.AuthChallengeDisposition, URLCredential?) -> Void) {
        let space = challenge.protectionSpace
        guard space.authenticationMethod == NSURLAuthenticationMethodServerTrust,
              space.host == host, space.port == port, let trust = space.serverTrust,
              let chain = SecTrustCopyCertificateChain(trust) as? [SecCertificate],
              let leaf = chain.first, accepts(leaf, trust: trust) else {
            completionHandler(.cancelAuthenticationChallenge, nil)
            chunks.finish(throwing: AppError("电脑证书校验失败，请检查两端时间并重新扫码。"))
            return
        }
        verified = true
        completionHandler(.useCredential, URLCredential(trust: trust))
    }

    private func accepts(_ certificate: SecCertificate, trust: SecTrust) -> Bool {
        let digest = SHA256.hash(data: SecCertificateCopyData(certificate) as Data)
        guard digest.map({ String(format: "%02x", $0) }).joined() == pin else { return false }
        // The desktop's self-signed certificate has no IP SAN. The QR fixes its identity;
        // restrict trust to that leaf for this request and check its X.509 validity.
        return SecTrustSetPolicies(trust, SecPolicyCreateBasicX509()) == errSecSuccess
            && SecTrustSetAnchorCertificates(trust, [certificate] as CFArray) == errSecSuccess
            && SecTrustSetAnchorCertificatesOnly(trust, true) == errSecSuccess
            && SecTrustSetNetworkFetchAllowed(trust, false) == errSecSuccess
            && SecTrustEvaluateWithError(trust, nil)
    }

    func urlSession(_ session: URLSession, task: URLSessionTask,
                    willPerformHTTPRedirection response: HTTPURLResponse, newRequest request: URLRequest,
                    completionHandler: @escaping (URLRequest?) -> Void) {
        completionHandler(nil)
    }

    func urlSession(_ session: URLSession, dataTask: URLSessionDataTask, didReceive response: URLResponse,
                    completionHandler: @escaping (URLSession.ResponseDisposition) -> Void) {
        guard verified, let http = response as? HTTPURLResponse else {
            completionHandler(.cancel)
            chunks.finish(throwing: AppError("无法验证电脑连接，请重新扫码。"))
            return
        }
        status = http.statusCode
        if !(200...299).contains(status) { limit = 16384 }
        guard response.expectedContentLength <= Int64(limit) else {
            completionHandler(.cancel)
            chunks.finish(throwing: sizeError)
            return
        }
        completionHandler(.allow)
    }

    private var sizeError: AppError {
        AppError(limit == 50 * 1024 * 1024 ? "文件超过 50 MB，请在电脑上查看。" : "电脑返回内容超过大小限制。")
    }

    func urlSession(_ session: URLSession, dataTask: URLSessionDataTask, didReceive data: Data) {
        received += data.count
        guard received <= limit else {
            chunks.finish(throwing: sizeError)
            dataTask.cancel()
            return
        }
        if (200...299).contains(status) {
            chunks.yield(data)
        } else {
            errorBody.append(data)
        }
    }

    func urlSession(_ session: URLSession, task: URLSessionTask, didCompleteWithError error: Error?) {
        if let error {
            let reason: String
            switch (error as? URLError)?.code {
            case .timedOut:
                reason = "连接电脑超时，请检查两端网络和电脑端是否已启动。"
            case .secureConnectionFailed, .serverCertificateHasBadDate, .serverCertificateUntrusted,
                 .serverCertificateNotYetValid, .serverCertificateHasUnknownRoot:
                reason = "与电脑建立安全连接失败，请检查两端时间并重新扫码。"
            default:
                reason = "无法连接电脑，请允许白璃访问本地网络，确认两端在同一局域网且电脑端已启动。"
            }
            chunks.finish(throwing: AppError(reason))
        } else if (200...299).contains(status) {
            chunks.finish()
        } else {
            let body = try? JSONSerialization.jsonObject(with: errorBody) as? [String: Any]
            if let message = body?["error"] as? String, !message.isEmpty, message.count <= 250 {
                chunks.finish(throwing: AppError(message))
            } else {
                let reason = status == 401 ? "电脑拒绝了连接，请重新配对。" : "电脑请求失败（\(status)）。"
                chunks.finish(throwing: AppError(reason))
            }
        }
    }
}
