import AppKit
import SwiftUI

@main
struct Wizard: App {
    var body: some Scene {
        Window("Install b3.inbox", id: "setup") {
            SetupView()
                .frame(width: 520, height: 420)
                .onAppear { NSApp.activate(ignoringOtherApps: true) }
        }
        .windowResizability(.contentSize)
        .windowStyle(.hiddenTitleBar)
        .commands { CommandGroup(replacing: .newItem) {} }
    }
}

struct SetupView: View {
    @State private var busy = false
    @State private var progress = ""
    @State private var error: String?
    @State private var installed: URL?
    @State private var existing = false
    @State private var update: URL?
    @State private var launch = true
    @Environment(\.colorScheme) var scheme
    let teal = Color(red: 0.02, green: 0.40, blue: 0.36)
    var title: String {
        if error != nil { return installed == nil ? "Installation paused" : "Couldn’t open b3.inbox" }
        if busy { return installed == nil ? "Installing b3.inbox" : "Opening b3.inbox" }
        if update != nil { return "Update b3.inbox" }
        if installed != nil { return existing ? "Already installed" : "You’re all set" }
        return "Install b3.inbox"
    }
    var summary: String {
        if let error { return error }
        if busy { return progress }
        if update != nil { return "Install version 0.1.8 in your Applications folder? Your projects stay on this Mac." }
        if let installed { return installed.deletingLastPathComponent().path }
        return "Add b3.inbox to your Applications folder.\nOnly your Mac account will use this installation."
    }
    var body: some View {
        VStack(spacing: 12) {
            Spacer()
            let pose = error != nil ? "puzzled" : busy ? "gear" : installed == nil ? "checklist" : "celebrate"
            Image(nsImage: NSImage(named: pose) ?? NSWorkspace.shared.icon(forFile: Bundle.main.bundlePath))
                .resizable().scaledToFit().frame(height: 126).accessibilityHidden(true)
            Text(title).font(.system(size: 28, weight: .bold)).tracking(-0.6)
            Text(summary).font(.system(size: 14)).foregroundStyle(.secondary)
                .multilineTextAlignment(.center).lineLimit(4).frame(maxWidth: 430).accessibilityLabel(summary)
            if busy {
                ProgressView().progressViewStyle(.linear).frame(width: 244).padding(.top, 10)
            } else if installed == nil && error == nil {
                Toggle("Open b3.inbox after installation", isOn: $launch).padding(.top, 8)
            } else if let app = installed {
                Button("Show in Finder") { NSWorkspace.shared.activateFileViewerSelecting([app]) }
                    .buttonStyle(.link)
            }
            Spacer()
            Divider()
            HStack {
                Text("Quality Unit s.r.o.").font(.caption).foregroundStyle(.secondary)
                Spacer()
                Button(installed == nil ? "Cancel" : "Done") { NSApp.terminate(nil) }
                    .keyboardShortcut(.cancelAction)
                Button(installed != nil ? "Open b3.inbox" : error == nil ? (update == nil ? "Install" : "Update") : "Try again") {
                    if let app = installed { open(app) } else { install() }
                }.buttonStyle(.borderedProminent).keyboardShortcut(.defaultAction)
            }.disabled(busy).controlSize(.large).padding(.horizontal, 24).padding(.bottom, 20)
        }
        .tint(scheme == .dark ? .mint : teal)
        .background(LinearGradient(colors: [teal.opacity(0.10), .clear], startPoint: .top, endPoint: .center))
    }
    private func install() {
        busy = true
        error = nil
        progress = "Getting ready…"
        guard let archive = Bundle.main.url(forResource: "Desktop", withExtension: "zip"),
              let digest = Bundle.main.object(forInfoDictionaryKey: "PayloadSHA256") as? String else {
            error = "Download a new installer from b3inbox.com."
            busy = false
            return
        }
        let setup = Installation(archive: archive, digest: digest,
            directories: [FileManager.default.homeDirectoryForCurrentUser.appendingPathComponent("Applications"),
                          URL(fileURLWithPath: "/Applications")])
        let previous = update
        DispatchQueue.global(qos: .userInitiated).async {
            do {
                let result = try setup.install(update: previous) { message in DispatchQueue.main.async { progress = message } }
                DispatchQueue.main.async {
                    if result.existing && setup.canUpdate(result.url) {
                        update = result.url
                        busy = false
                        return
                    }
                    update = nil
                    installed = result.url
                    existing = result.existing
                    busy = false
                    if launch && !existing { open(result.url) }
                }
            } catch let failure {
                DispatchQueue.main.async { error = failure.localizedDescription; busy = false }
            }
        }
    }
    private func open(_ url: URL) {
        busy = true
        error = nil
        progress = "Starting your workspace…"
        NSWorkspace.shared.openApplication(at: url, configuration: .init()) { app, failure in
            DispatchQueue.main.async {
                if app != nil { NSApp.terminate(nil) }
                else { error = failure?.localizedDescription ?? "Open b3.inbox from Applications."; busy = false }
            }
        }
    }
}
