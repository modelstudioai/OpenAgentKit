import AppKit
import WebKit

@MainActor
final class ModelMarketDemo: NSObject, NSApplicationDelegate, WKNavigationDelegate {
    private let market = URL(string: "https://bailian.console.aliyun.com/cn-beijing/model/market")!
    private var window: NSWindow?
    private var observation: Timer?
    private var lastState: String?
    private let requestedModel: String?
    private let requestedProtocol: String?
    private var attemptedSearch = false
    private var resultSelected = false
    private var protocolSelected = false
    private var checking = false
    private let deadline = Date().addingTimeInterval(25)

    override init() {
        let options = Array(CommandLine.arguments.dropFirst())
        if options.count == 2, options[0].range(of: #"^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$"#, options: .regularExpression) != nil,
           ["OpenAI兼容", "DashScope", "Anthropic"].contains(options[1]) {
            requestedModel = options[0].lowercased()
            requestedProtocol = options[1]
        } else if options.isEmpty {
            requestedModel = nil
            requestedProtocol = nil
        } else {
            fputs("用法：OAKModelMarketDemo [model_id OpenAI兼容|DashScope|Anthropic]\n", stderr)
            exit(2)
        }
        super.init()
    }

    func applicationDidFinishLaunching(_ notification: Notification) {
        let configuration = WKWebViewConfiguration()
        configuration.websiteDataStore = .nonPersistent()
        let browser = WKWebView(frame: .zero, configuration: configuration)
        browser.navigationDelegate = self

        let window = NSWindow(
            contentRect: NSRect(x: 0, y: 0, width: 1100, height: 760),
            styleMask: [.titled, .closable, .miniaturizable, .resizable],
            backing: .buffered,
            defer: false
        )
        window.title = "OpenAgentKit Model Market Demo"
        window.contentView = browser
        window.center()
        window.makeKeyAndOrderFront(nil)
        NSApplication.shared.activate()
        self.window = window
        browser.load(URLRequest(url: market))

        observation = Timer.scheduledTimer(withTimeInterval: 0.5, repeats: true) { [weak self, weak browser] _ in
            Task { @MainActor in
                if let browser { self?.readState(browser) }
            }
        }
    }

    private func isModelMarket(_ url: URL?) -> Bool {
        guard let url, url.scheme == market.scheme, url.host == market.host,
              url.port == nil, url.user == nil, url.password == nil else { return false }
        if url.path == market.path { return true }
        let detailPrefix = market.path + "/detail/"
        guard url.path.hasPrefix(detailPrefix) else { return false }
        let model = url.path.dropFirst(detailPrefix.count)
        return model.range(of: #"^[A-Za-z0-9][A-Za-z0-9._-]*$"#, options: .regularExpression) != nil
    }

    func webView(_ webView: WKWebView, decidePolicyFor action: WKNavigationAction) async -> WKNavigationActionPolicy {
        guard action.targetFrame?.isMainFrame == true, action.request.httpMethod == "GET",
              isModelMarket(action.request.url) else { return .cancel }
        return .allow
    }

    func webView(_ webView: WKWebView, decidePolicyFor response: WKNavigationResponse) async -> WKNavigationResponsePolicy {
        response.isForMainFrame && isModelMarket(response.response.url) ? .allow : .cancel
    }

    private func readState(_ browser: WKWebView) {
        if requestedModel != nil && Date() >= deadline {
            fputs("无法核实模型广场的请求状态。\n", stderr)
            exit(1)
        }
        guard isModelMarket(browser.url) else { return }
        if let model = requestedModel, let apiProtocol = requestedProtocol {
            completeWorkflow(browser, model: model, apiProtocol: apiProtocol)
            return
        }
        // 只输出模型标题和已选协议，不读取示例代码、页面账号或 API Key。
        browser.evaluateJavaScript("""
            JSON.stringify({
              path: location.pathname,
              model: location.pathname.includes('/detail/')
                ? document.querySelector('main h1, h1')?.textContent?.trim() || null
                : null,
              protocol: [...document.querySelectorAll('[role=tab][aria-selected=true]')]
                .map(tab => tab.textContent.trim())
                .find(name => ['OpenAI兼容', 'DashScope', 'Anthropic'].includes(name)) || null,
              matches: [...document.querySelectorAll('[role=option]')]
                .flatMap(option => {
                  const label = option.textContent.trim().match(/^([A-Za-z0-9._-]+)\\s*查看详情$/);
                  return label ? [label[1]] : [];
                }).slice(0, 10)
            })
            """) { [weak self] result, _ in
            guard let self, let state = result as? String, state != self.lastState else { return }
            self.lastState = state
            print(state)
            fflush(stdout)
        }
    }

    private func completeWorkflow(_ browser: WKWebView, model: String, apiProtocol: String) {
        guard !checking else { return }
        let detail = market.path + "/detail/" + model
        if browser.url?.path == market.path {
            if !attemptedSearch {
                checking = true
                browser.callAsyncJavaScript("""
                    const input = document.querySelector('input[placeholder="搜索模型…"]');
                    if (!input) return false;
                    input.focus();
                    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value").set.call(input, model);
                    input.dispatchEvent(new Event("input", { bubbles: true }));
                    return true;
                    """, arguments: ["model": model], in: nil, in: .page) { [weak self] result in
                    self?.checking = false
                    if case .success(let value) = result, value as? Bool == true { self?.attemptedSearch = true }
                }
            } else if !resultSelected {
                checking = true
                browser.callAsyncJavaScript("""
                    const matches = [...document.querySelectorAll('[role=option]')].filter(row =>
                        row.textContent.trim().replace(/\\s*查看详情$/, "").toLowerCase() === model);
                    if (matches.length !== 1) return false;
                    matches[0].click();
                    return true;
                    """, arguments: ["model": model], in: nil, in: .page) { [weak self] result in
                    self?.checking = false
                    if case .success(let value) = result, value as? Bool == true { self?.resultSelected = true }
                }
            }
            return
        }
        guard browser.url?.path == detail else {
            fputs("模型详情与请求的模型不一致。\n", stderr)
            exit(1)
        }
        checking = true
        browser.callAsyncJavaScript("""
            const title = document.querySelector("main h1, h1")?.textContent?.trim();
            const tabs = [...document.querySelectorAll('[role=tab]')].filter(tab => tab.textContent.trim() === apiProtocol);
            if (!title || tabs.length !== 1) return null;
            const [tab] = tabs;
            if (tab.getAttribute('aria-selected') !== 'true') {
                if (!alreadySelected) {
                    tab.scrollIntoView({block:"center"});
                    tab.click();
                }
                return false;
            }
            return JSON.stringify({
              model_id: model, title, api_protocol: apiProtocol, path: location.pathname,
              trace: [
                {operation: "search", query: model, matched: model},
                {operation: "open", path: location.pathname},
                {operation: "select_api_protocol", selected: apiProtocol}
              ]
            });
            """, arguments: ["model": model, "apiProtocol": apiProtocol, "alreadySelected": protocolSelected],
            in: nil, in: .page
        ) { [weak self] result in
            self?.checking = false
            guard case .success(let value) = result else { return }
            if value as? Bool == false { self?.protocolSelected = true }
            guard let state = value as? String else { return }
            print(state)
            fflush(stdout)
            NSApplication.shared.terminate(nil)
        }
    }

    func applicationShouldTerminateAfterLastWindowClosed(_ sender: NSApplication) -> Bool { true }
}

@main
enum ModelMarket {
    @MainActor
    static func main() {
        let app = NSApplication.shared
        let demo = ModelMarketDemo()
        app.delegate = demo
        app.setActivationPolicy(.regular)
        withExtendedLifetime(demo) { app.run() }
    }
}
