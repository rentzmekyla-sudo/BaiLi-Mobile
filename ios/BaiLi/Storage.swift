import Foundation
import Security
import ImageIO

struct AppError: LocalizedError {
    let message: String
    init(_ text: String) { message = text }
    var errorDescription: String? { message }
}

enum Vault {
    private static func query(_ name: String) -> [String:Any] {
        [kSecClass as String:kSecClassGenericPassword,
         kSecAttrService as String:Bundle.main.bundleIdentifier ?? "cn.baili.ios",
         kSecAttrAccount as String:name]
    }

    static func get(_ name: String) throws -> [String:String] {
        var params = query(name)
        params[kSecReturnData as String] = true
        var item: CFTypeRef?
        let status = SecItemCopyMatching(params as CFDictionary, &item)
        if status == errSecItemNotFound { return [:] }
        guard status == errSecSuccess, let data = item as? Data,
              let result = try? JSONDecoder().decode([String:String].self, from:data)
        else { throw AppError("无法读取钥匙串（\(status)），请检查手机解锁状态和签名权限。") }
        return result
    }

    static func put(_ name: String, _ value: [String:String]) throws {
        var params = query(name)
        if value.isEmpty {
            let status = SecItemDelete(params as CFDictionary)
            guard status == errSecSuccess || status == errSecItemNotFound else { throw AppError("未能清除钥匙串记录。") }
            return
        }
        let payload: [String:Any] = [
            kSecValueData as String:try JSONEncoder().encode(value),
            kSecAttrAccessible as String:kSecAttrAccessibleAfterFirstUnlockThisDeviceOnly
        ]
        var status = SecItemUpdate(params as CFDictionary, payload as CFDictionary)
        if status == errSecItemNotFound {
            params.merge(payload) { _, v in v }
            status = SecItemAdd(params as CFDictionary, nil)
        }
        if status != errSecSuccess { throw AppError("无法保存到钥匙串（\(status)），请确认应用已正确签名。") }
    }

    static func info() throws -> [String:Any] {
        let chat = try get("api"), image = try get("image"), pc = try get("pc")
        var result: [String:Any] = ["hasKey": chat["key"] != nil, "base": chat["base"] ?? "",
            "hasImageKey": image["key"] != nil, "imageBase": image["base"] ?? "",
            "hasPicpiKey": try get("picpi")["key"] != nil, "pc": NSNull()]
        if pc["token"] != nil { result["pc"] = pc.filter { ["url","name","workspace"].contains($0.key) } }
        return result
    }

    static func save(_ slot:String, params:[String:Any]) throws {
        if params["clear"] as? Bool == true { try put(slot, [:]); return }
        let old = try get(slot)
        let base = (params["base"] as? String ?? "").trimmingCharacters(in:.whitespacesAndNewlines)
        guard let url = URLComponents(string:base), url.scheme?.lowercased() == "https",
              let host = url.host, !host.isEmpty, url.user == nil, url.password == nil,
              url.query == nil, url.fragment == nil,
              slot != "picpi" || base == "https://api.picpi.top/v1"
        else { throw AppError("请填写完整的 HTTPS 接口地址。") }
        var key = (params["key"] as? String ?? "").trimmingCharacters(in:.whitespacesAndNewlines)
        if key.isEmpty, old["base"] == base { key = old["key"] ?? "" }
        guard !key.isEmpty, key.rangeOfCharacter(from:.controlCharacters) == nil
        else { throw AppError("请填写与此地址对应的 API 密钥。") }
        try put(slot, ["base":base,"key":key])
    }
}

enum Generated {
    static func url(_ name:String) throws -> URL {
        guard name.range(of:#"^[a-f0-9]{32}\.(png|jpg|webp)$"#,options:.regularExpression) != nil
        else { throw AppError("无法识别图片名称。") }
        let dir = try FileManager.default.url(for:.applicationSupportDirectory, in:.userDomainMask,
                                                appropriateFor:nil,create:true).appendingPathComponent("Images")
        try FileManager.default.createDirectory(at:dir,withIntermediateDirectories:true)
        return dir.appendingPathComponent(name)
    }

    static func store(_ data:Data) throws -> [String:Any] {
        guard data.count <= 40*1024*1024, let src = CGImageSourceCreateWithData(data as CFData,nil),
              let type = CGImageSourceGetType(src) as String?,
              let ext = ["public.jpeg":"jpg","public.png":"png","org.webmproject.webp":"webp"][type]
        else { throw AppError("图片过大或格式不支持。") }
        let name = UUID().uuidString.replacingOccurrences(of:"-",with:"").lowercased()+"."+ext
        try data.write(to:url(name),options:[.atomic,.completeFileProtectionUntilFirstUserAuthentication])
        return ["file":name]
    }
}
