import UIKit
import WebKit
import UniformTypeIdentifiers

@main
final class AppDelegate: UIResponder, UIApplicationDelegate {
    func application(_ application: UIApplication, configurationForConnecting session: UISceneSession,
                     options: UIScene.ConnectionOptions) -> UISceneConfiguration {
        let configuration = UISceneConfiguration(name:nil,sessionRole:session.role)
        configuration.delegateClass = SceneDelegate.self
        return configuration
    }
}

final class SceneDelegate: UIResponder, UIWindowSceneDelegate {
    var window: UIWindow?
    func scene(_ scene: UIScene, willConnectTo session: UISceneSession, options: UIScene.ConnectionOptions) {
        guard let screen = scene as? UIWindowScene else { return }
        let w = UIWindow(windowScene:screen)
        w.rootViewController = ChatScreen()
        window = w
        w.makeKeyAndVisible()
    }
}

private final class Resources: NSObject, WKURLSchemeHandler {
    func webView(_ webView:WKWebView, start task:WKURLSchemeTask) {
        do {
            guard let url = task.request.url, url.host == "app" else { throw URLError(.badURL) }
            let name = url.lastPathComponent
            let file: URL
            if url.path.hasPrefix("/generated/") {
                file = try Generated.url(name)
            } else {
                guard url.path == "/"+name, name.range(of:#"^[A-Za-z0-9_-][A-Za-z0-9_.-]*$"#,options:.regularExpression) != nil,
                      let item = Bundle.main.url(forResource:name, withExtension:nil,subdirectory:"web")
                else { throw URLError(.fileDoesNotExist) }
                file = item
            }
            let data = try Data(contentsOf:file, options:.mappedIfSafe)
            let mime = ["html":"text/html","js":"application/javascript","css":"text/css",
                        "webp":"image/webp","png":"image/png","jpg":"image/jpeg"][file.pathExtension] ?? "text/plain"
            task.didReceive(URLResponse(url:url,mimeType:mime,expectedContentLength:data.count,
                                        textEncodingName:mime.hasPrefix("image/") ? nil : "utf-8"))
            task.didReceive(data)
            task.didFinish()
        } catch { task.didFailWithError(error) }
    }
    func webView(_ webView:WKWebView, stop task:WKURLSchemeTask) {}
}

@MainActor
private final class Handler: NSObject, WKScriptMessageHandler {
    weak var target: ChatScreen?
    func userContentController(_ controller: WKUserContentController, didReceive message: WKScriptMessage) {
        guard message.frameInfo.isMainFrame, let url = message.frameInfo.request.url,
              url.scheme == "baili", url.host == "app", url.path == "/index.html",
              let text = message.body as? String, let data = text.data(using:.utf8),
              let call = try? JSONSerialization.jsonObject(with:data) as? [String:Any] else { return }
        target?.receive(call)
    }
}

@MainActor
final class ChatScreen: UIViewController, WKNavigationDelegate {
    private var web: WKWebView!
    private lazy var media = Media(host:self)
    private var jobs = [String:Task<Void,Never>]()
    private var observers = [String:String]()
    private var completion = [String:[String:Any]]()
    private var background = [String:UIBackgroundTaskIdentifier]()

    override func viewDidLoad() {
        super.viewDidLoad()
        let config = WKWebViewConfiguration()
        let handler = Handler()
        handler.target = self
        config.userContentController.add(handler,name:"phone")
        config.setURLSchemeHandler(Resources(),forURLScheme:"baili")
        config.userContentController.addUserScript(WKUserScript(source:"""
        window.Baili=Object.freeze({platform:'ios',call: s=>window.webkit.messageHandlers.phone.postMessage(s)});
        """,injectionTime:.atDocumentStart,forMainFrameOnly:true))
        let browser = WKWebView(frame:.zero,configuration:config)
        web = browser
        browser.navigationDelegate = self
        browser.isOpaque = false
        browser.scrollView.contentInsetAdjustmentBehavior = .never
        browser.scrollView.bounces = false
        browser.allowsLinkPreview = false
        browser.translatesAutoresizingMaskIntoConstraints = false
        view.backgroundColor = UIColor { traits in
            traits.userInterfaceStyle == .dark ? UIColor(red:0.14,green:0.16,blue:0.22,alpha:1)
                : UIColor(red:0.96,green:0.98,blue:1,alpha:1)
        }
        view.addSubview(browser)
        let guide = view.safeAreaLayoutGuide
        NSLayoutConstraint.activate([
            browser.leadingAnchor.constraint(equalTo:guide.leadingAnchor),
            browser.trailingAnchor.constraint(equalTo:guide.trailingAnchor),
            browser.topAnchor.constraint(equalTo:guide.topAnchor),
            browser.bottomAnchor.constraint(equalTo:view.keyboardLayoutGuide.topAnchor)
        ])
        loadChat()
    }
    private func loadChat() {
        web.load(URLRequest(url:URL(string:"baili://app/index.html")!))
    }
    func webViewWebContentProcessDidTerminate(_ webView:WKWebView) {
        observers.removeAll()
        loadChat()
    }
    func webView(_ webView:WKWebView, decidePolicyFor action:WKNavigationAction,
                 decisionHandler:@escaping (WKNavigationActionPolicy)->Void) {
        decisionHandler(action.request.url?.absoluteString == "baili://app/index.html" && action.targetFrame?.isMainFrame == true ? .allow:.cancel)
    }

    private func reply(_ id:String, _ result:[String:Any]? = nil, error:String? = nil, delta:String? = nil) {
        let args:[String:Any] = ["i":id,"r":result as Any? ?? NSNull(),
                                 "e":error as Any? ?? NSNull(),"d":delta as Any? ?? NSNull()]
        web.callAsyncJavaScript("window.bailiReply(i,r,e,d);",arguments:args,in:nil,in:.page,completionHandler:nil)
    }

    private func deliver(_ id:String,_ payload:[String:Any]) {
        reply(id,payload["result"] as? [String:Any],error:payload["error"] as? String)
    }

    func receive(_ call:[String:Any]) {
        guard let id = call["id"] as? String, let method = call["method"] as? String else { return }
        let params = call["params"] as? [String:Any] ?? [:]
        let taskKey = call["task"] as? String
        let key = taskKey ?? "action-"+id
        let target = params["key"] as? String ?? ""
        switch method {
        case "watchTask":
            if let receipt = completion[target] { deliver(id,receipt) }
            else if jobs[target] != nil { observers[target] = id }
            else { reply(id,error:"上次任务已中断，请核对后手动重试。") }
            return
        case "ackTask":
            completion.removeValue(forKey:target)
            reply(id,[:]); return
        case "cancel":
            jobs[target]?.cancel()
            reply(id,[:]); return
        default: break
        }
        if let receipt = completion[key] { deliver(id,receipt); return }
        observers[key] = id
        if jobs[key] != nil { return }
        if taskKey != nil {
            background[key] = UIApplication.shared.beginBackgroundTask(withName:"白璃") { [weak self] in
                self?.jobs[key]?.cancel()
                self?.endBackground(key)
            }
        }
        jobs[key] = Task { [weak self] in
            guard let self = self else { return }
            var receipt:[String:Any] = [:]
            do {
                let value = try await self.perform(method,params,key)
                receipt["result"] = value
            } catch {
                let cancelled = Task.isCancelled || (error as? URLError)?.code == .cancelled
                receipt["error"] = cancelled ? "已取消" : (error as? AppError)?.message ?? "操作失败，请检查网络或系统权限。"
            }
            self.jobs.removeValue(forKey:key)
            if taskKey != nil { self.completion[key] = receipt }
            if let observer = self.observers.removeValue(forKey:key) { self.deliver(observer,receipt) }
            self.endBackground(key)
        }
    }

    private func endBackground(_ key:String) {
        if let token = background.removeValue(forKey:key), token != .invalid {
            UIApplication.shared.endBackgroundTask(token)
        }
    }
    private func delta(_ key:String,_ text:String) {
        if let id = observers[key] { reply(id,delta:text) }
    }

    private func perform(_ method:String,_ p:[String:Any],_ key:String) async throws -> [String:Any] {
        switch method {
        case "info": return try Vault.info()
        case "saveApi","saveImageApi":
            let slot = method == "saveApi" ? "api" : (p["provider"] as? String == "picpi" ? "picpi" : "image")
            try Vault.save(slot,params:p)
            return try Vault.info()
        case "chat","generate","orangeUsage","webLookup":
            let chat = try Vault.get("api"), image = try Vault.get("image"), picpi = try Vault.get("picpi")
            return try await ModelAPI.run(method,params:p,api:chat,image:image,picpi:picpi) { [weak self] part in
                DispatchQueue.main.async { self?.delta(key,part) }
            }
        case "deleteGenerated":
            let url = try Generated.url(p["file"] as? String ?? "")
            if FileManager.default.fileExists(atPath:url.path) { try FileManager.default.removeItem(at:url) }
        case "copy":
            guard let text = p["text"] as? String, !text.isEmpty else { throw AppError("没有可复制的文字。") }
            UIPasteboard.general.string = text
        case "openSource":
            guard let s = p["url"] as? String, let url = URL(string:s), url.host != nil,
                  ["http","https"].contains(url.scheme?.lowercased() ?? ""),url.user == nil,url.password == nil,
                  await UIApplication.shared.open(url,options:[:])
            else { throw AppError("无法打开网页。") }
        case "image","camera","document","saveText","saveGenerated":
            return try await media.perform(method,params:p) { [weak self] item in
                guard let bytes = try? JSONSerialization.data(withJSONObject:item),
                      let s = String(data:bytes,encoding:.utf8) else { return }
                self?.delta(key,s)
            }
        case "pair","scan","scanAlbum":
            var pairing = p
            if method != "pair" { pairing = try await media.perform(method,params:p) }
            let pc = try await Computer.pair(pairing["raw"] as? String ?? "")
            do { try Vault.put("pc",pc) }
            catch { throw AppError("配对信息未保存，请先在电脑上解除配对再试。") }
            return try Vault.info()
        case "unpair":
            try Vault.put("pc",[:])
            return try Vault.info()
        case "request":
            return try await Computer.request(p,pc:Vault.get("pc"))
        case "download":
            let data = try await Computer.download(p,pc:Vault.get("pc"))
            return try await media.share(data:data,name:p["name"] as? String ?? "白璃文件")
        case "exit": view.endEditing(true)
        default: throw AppError("当前版本不支持这项操作。")
        }
        return [:]
    }

#if targetEnvironment(simulator)
    func webView(_ webView: WKWebView, didFinish navigation: WKNavigation!) {
        guard ProcessInfo.processInfo.arguments.contains("--smoke") else { return }
        let directory = FileManager.default.urls(for:.documentDirectory,in:.userDomainMask)[0]
        let stage = directory.appendingPathComponent("stage.txt")
        let report = directory.appendingPathComponent("smoke.json")
        func write(_ object: [String:Any]) {
            do {
                try JSONSerialization.data(withJSONObject:object).write(to:report,options:.atomic)
            } catch { NSLog("BaiLi check failed to write report: %@",String(describing:error)) }
        }
        do {
            try FileManager.default.createDirectory(at:directory,withIntermediateDirectories:true)
            try Data("keychain".utf8).write(to:stage)
            try Vault.put("smoke",["value":"test"])
            let sample = try Vault.get("smoke")
            try Vault.put("smoke",[:])
            guard sample["value"] == "test", try Vault.get("smoke").isEmpty else {
                throw AppError("Keychain check did not round trip")
            }
            try Data("view".utf8).write(to:stage)
        } catch {
            write(["ok":false,"stage":"keychain","error":error.localizedDescription])
            return
        }
        let script = """
        const wait = () => new Promise(r=>setTimeout(r,100));
        for(let i=0;i<120;i++){
          if(document.querySelector('#feed .welcome') && window.Baili)break;
          await wait();
        }
        if(!document.querySelector('#feed .welcome'))throw Error('startup: '+document.body.innerText.slice(-160));
        await call('info');
        const sample={id:'sim-smoke',title:'白璃测试',messages:[],mode:'chat'};
        await dbOp('put',sample);
        const ok=(await dbOp('get',sample.id)).title===sample.title;
        await dbOp('delete',sample.id);
        settings();
        const menu=!!document.querySelector('#sheet [data-act=api]');
        closeSheet();
        const w=innerWidth, h=innerHeight, send=document.querySelector('#send').getBoundingClientRect();
        const artwork=document.querySelector('.mascot img').naturalWidth;
        return {ok:ok&&menu&&artwork>0&&send.right<=w&&send.bottom<=h&&send.width>0,
                 persistence:ok,menu,artwork,w,h,keychain:true};
        """
        webView.callAsyncJavaScript(script,arguments:[:],in:nil,in:.page) { result in
            let data: [String:Any]
            switch result {
            case .success(let value): data = value as? [String:Any] ?? ["ok":false]
            case .failure(let e): data = ["ok":false,"error":String(describing:e)]
            }
            write(data)
        }
    }
#endif
}
