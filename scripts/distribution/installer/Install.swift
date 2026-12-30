import AppKit
import CryptoKit
import Darwin

struct SetupError: LocalizedError {
    let message: String
    init(_ message: String) { self.message = message }
    var errorDescription: String? { message }
}

struct Installation {
    let archive: URL
    let digest: String
    let directories: [URL]
    private let files = FileManager.default
    private let name = "b3.inbox.app"

    private func run(_ tool: String, _ arguments: [String], failure: String) throws {
        let task = Process()
        task.executableURL = URL(fileURLWithPath: tool)
        task.arguments = arguments
        task.standardOutput = FileHandle.nullDevice
        task.standardError = FileHandle.nullDevice
        try task.run()
        task.waitUntilExit()
        guard task.terminationStatus == 0 else { throw SetupError(failure) }
    }

    func verify(_ app: URL) throws {
        let conflict = "Couldn’t verify b3.inbox at \(app.path). No existing app was replaced."
        let attributes = try app.resourceValues(forKeys: [.isDirectoryKey, .isSymbolicLinkKey])
        guard attributes.isDirectory == true, attributes.isSymbolicLink == false else {
            throw SetupError(conflict)
        }
        try run("/usr/bin/codesign", ["--verify", "--strict", "--deep",
            "-R=anchor apple generic and identifier \"com.qualityunit.agentinbox\" and certificate leaf[subject.OU] = \"G9H2Z8LHX9\" and certificate leaf[field.1.2.840.113635.100.6.1.13] exists",
            app.path], failure: conflict)
    }

    func canUpdate(_ url: URL) -> Bool {
        guard url.deletingLastPathComponent().standardizedFileURL.path == directories.first?.standardizedFileURL.path,
              let info = NSDictionary(contentsOf: url.appendingPathComponent("Contents/Info.plist")),
              let version = info["CFBundleShortVersionString"] as? String else { return false }
        return ["0.1.0", "0.1.1", "0.1.2", "0.1.3", "0.1.4", "0.1.5", "0.1.6", "0.1.7"].contains(version)
    }

    func install(update: URL? = nil, _ progress: (String) -> Void) throws -> (url: URL, existing: Bool) {
        progress("Checking for b3.inbox…")
        for directory in directories {
            let url = directory.appendingPathComponent(name)
            if files.fileExists(atPath: url.path) {
                try verify(url)
                if update == nil { return (url, true) }
                guard update?.path == url.path && canUpdate(url) else { throw SetupError("This copy can’t be updated here.") }
                break
            }
        }
        guard let directory = directories.first else { throw SetupError("Applications folder unavailable.") }
        progress("Verifying the download…")
        let bytes = try Data(contentsOf: archive, options: .mappedIfSafe)
        guard SHA256.hash(data: bytes).map({ String(format: "%02x", $0) }).joined() == digest else {
            throw SetupError("The download is incomplete or damaged. Download a new copy from b3inbox.com.")
        }
        try files.createDirectory(at: directory, withIntermediateDirectories: true)
        let info = try directory.resourceValues(forKeys: [.isSymbolicLinkKey, .volumeAvailableCapacityKey])
        guard info.isSymbolicLink == false else { throw SetupError("Your Applications folder is a link. Choose a standard Mac user account.") }
        if let available = info.volumeAvailableCapacity, available < 850_000_000 {
            throw SetupError("Free at least 850 MB on your Mac, then try again.")
        }
        let staging = directory.appendingPathComponent(".b3-install-" + UUID().uuidString)
        try files.createDirectory(at: staging, withIntermediateDirectories: false, attributes: [.posixPermissions: 0o700])
        defer { try? files.removeItem(at: staging) }
        progress("Installing in Applications…")
        try run("/usr/bin/ditto", ["-x", "-k", archive.path, staging.path],
                failure: "Couldn’t unpack b3.inbox. Check available disk space and try again.")
        progress("Checking the app signature…")
        let candidate = staging.appendingPathComponent(name)
        try verify(candidate)
        let target = directory.appendingPathComponent(name)
        if let old = update {
            guard old.path == target.path, canUpdate(old) else { throw SetupError("The installed version changed. Start again.") }
            try verify(old)
            guard !NSRunningApplication.runningApplications(withBundleIdentifier: "com.qualityunit.agentinbox").contains(where: { $0.bundleURL?.resolvingSymlinksInPath().path == old.resolvingSymlinksInPath().path }) else {
                throw SetupError("Quit b3.inbox before updating, then try again.")
            }
            guard renamex_np(candidate.path, old.path, UInt32(RENAME_SWAP)) == 0 else {
                throw SetupError("Couldn’t update b3.inbox. Your original copy is still in place.")
            }
            return (target, false)
        }
        // Publish the verified bundle in one step. Never overwrite another installation.
        guard renamex_np(candidate.path, target.path, UInt32(RENAME_EXCL)) == 0 else {
            throw SetupError("Couldn’t add b3.inbox to Applications. Check folder permissions and try again.")
        }
        return (target, false)
    }
}
