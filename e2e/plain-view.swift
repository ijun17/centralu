import Cocoa
import WebKit

func say(_ line: String) { FileHandle.standardOutput.write((line + "\n").data(using: .utf8)!) }

final class Driver: NSObject, WKNavigationDelegate {
  let pool = WKProcessPool()
  let view: WKWebView
  let window: NSWindow

  override init() {
    let frame = NSRect(x: 0, y: 0, width: 1440, height: 900)
    let configuration = WKWebViewConfiguration()
    configuration.processPool = pool
    configuration.websiteDataStore = .nonPersistent()
    view = WKWebView(frame: frame, configuration: configuration)
    window = NSWindow(contentRect: frame, styleMask: [.titled], backing: .buffered, defer: false)
    super.init()
    view.setValue(false, forKey: "windowOcclusionDetectionEnabled")
    view.navigationDelegate = self
    window.contentView = view
    window.orderFrontRegardless()
  }

  func webView(_ view: WKWebView, didFinish navigation: WKNavigation!) {
    say("ready \(view.value(forKey: "_webProcessIdentifier") as! Int)")
  }

  func webView(_ view: WKWebView, didFailProvisionalNavigation navigation: WKNavigation!, withError error: Error) {
    say("failed \(error.localizedDescription)")
  }

  func obey(_ line: String) {
    if line == "gc" {
      pool.perform(NSSelectorFromString("_garbageCollectJavaScriptObjectsForTesting"))
      return say("done")
    }
    let code = String(data: Data(base64Encoded: line)!, encoding: .utf8)!
    view.callAsyncJavaScript(code, arguments: [:], in: nil, in: .page) { result in
      switch result {
      case .success(let value): say("done \(value)")
      case .failure(let error): say("failed \((error as NSError).userInfo)".replacingOccurrences(of: "\n", with: " "))
      }
    }
  }
}

let app = NSApplication.shared
app.setActivationPolicy(.accessory)
let driver = Driver()
driver.view.load(URLRequest(url: URL(string: CommandLine.arguments[1])!))
Thread.detachNewThread {
  while let line = readLine() { DispatchQueue.main.async { driver.obey(line) } }
  exit(0)
}
app.run()
