import Foundation
@main struct Smoke {
    static func main() throws {
        let fm = FileManager.default
        let dir = fm.temporaryDirectory.appendingPathComponent(UUID().uuidString)
        try fm.createDirectory(at: dir, withIntermediateDirectories: false)
        defer { try? fm.removeItem(at: dir) }
        let args = CommandLine.arguments
        let zip = URL(fileURLWithPath: args[1])
        let target = dir.appendingPathComponent("b3.inbox.app")
        func reject(_ action: () throws -> Void) throws {
            do { try action(); fatalError("Expected refusal") } catch is SetupError { }
        }
        let current = Installation(archive: zip, digest: args[2], directories: [dir])
        try reject { _ = try Installation(archive: zip, digest: "wrong", directories: [dir]).install { _ in } }
        try fm.createDirectory(at: target, withIntermediateDirectories: false)
        try reject { _ = try current.install { _ in } }
        try fm.removeItem(at: target)
        try fm.createSymbolicLink(at: target, withDestinationURL: dir)
        try reject { _ = try current.install { _ in } }
        try fm.removeItem(at: target)
        if args.count == 5 {
            let previous = Installation(archive: URL(fileURLWithPath: args[3]), digest: args[4], directories: [dir])
            let old = try previous.install { _ in }
            precondition(current.canUpdate(old.url))
            let result = try current.install(update: old.url) { print($0) }
            precondition(!result.existing && !current.canUpdate(result.url))
            try fm.removeItem(at: target)
        }
        let installed = try current.install { print($0) }
        precondition(!installed.existing)
        try current.verify(target)
        let again = try current.install { _ in }
        precondition(again.existing)
        let contents = try fm.contentsOfDirectory(atPath: dir.path)
        precondition(contents == ["b3.inbox.app"])
        print("Verified fresh install, repeat, invalid digest, conflicts, symlinks and cleanup")
    }
}
