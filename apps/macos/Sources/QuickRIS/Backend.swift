import Darwin
import Foundation

struct Argument: Encodable {
    let value: any Encodable
    func encode(to encoder: Encoder) throws { try value.encode(to: encoder) }
}

func arguments(_ values: (String, any Encodable)...) -> [String: Argument] {
    Dictionary(uniqueKeysWithValues: values.map { ($0.0, Argument(value: $0.1)) })
}

struct BackendError: LocalizedError {
    let message: String
    var errorDescription: String? { message }
}

@MainActor
final class Backend {
    private struct Request: Encodable {
        let id: String
        let op: String
        let data: [String: Argument]
    }

    private struct Pending {
        let reply: CheckedContinuation<Data, Error>
        let onEvent: ((Data) -> Void)?
    }

    private struct Response<Value: Decodable>: Decodable {
        let result: Value
    }

    private let encoder = JSONEncoder()
    private let decoder = JSONDecoder()
    private var process: Process?
    private var input: FileHandle?
    private var pending: [String: Pending] = [:]
    private var generation = UUID()

    init() {
        signal(SIGPIPE, SIG_IGN)
        encoder.keyEncodingStrategy = .convertToSnakeCase
        decoder.keyDecodingStrategy = .convertFromSnakeCase
    }

    func call<Value: Decodable>(
        _ operation: String, _ data: [String: Argument] = [:], onEvent: ((Data) -> Void)? = nil
    ) async throws -> Value {
        let id = UUID().uuidString
        let request = Request(id: id, op: operation, data: data)
        let reply: Data = try await withTaskCancellationHandler {
            try Task.checkCancellation()
            try start()
            return try await withCheckedThrowingContinuation { continuation in
                pending[id] = Pending(reply: continuation, onEvent: onEvent)
                do {
                    try send(encoder.encode(request))
                } catch {
                    pending.removeValue(forKey: id)?.reply.resume(throwing: error)
                    disconnect()
                }
            }
        } onCancel: {
            Task { @MainActor in self.cancel(id) }
        }
        try Task.checkCancellation()
        return try decoder.decode(Response<Value>.self, from: reply).result
    }

    func decode<Value: Decodable>(_ type: Value.Type, from data: Data) -> Value? {
        try? decoder.decode(type, from: data)
    }

    private func start() throws {
        if process?.isRunning == true { return }
        if process != nil { disconnect() }
        guard let executable = Bundle.main.resourceURL?
            .appendingPathComponent("ris-backend/ris-backend"),
              FileManager.default.isExecutableFile(atPath: executable.path) else {
            throw BackendError(message: "Der RIS-Dienst fehlt in der App. Bitte die vollständige Quick RIS.app öffnen.")
        }
        let process = Process()
        let incoming = Pipe()
        let outgoing = Pipe()
        process.executableURL = executable
        process.standardInput = incoming
        process.standardOutput = outgoing
        try process.run()

        self.process = process
        input = incoming.fileHandleForWriting
        generation = UUID()
        let current = generation
        let output = outgoing.fileHandleForReading
        DispatchQueue.global(qos: .userInitiated).async { [weak self] in
            var buffer = Data()
            while case let chunk = output.availableData, !chunk.isEmpty {
                buffer.append(chunk)
                var lines: [Data] = []
                while let newline = buffer.firstIndex(of: 10) {
                    lines.append(Data(buffer[..<newline]))
                    buffer.removeSubrange(...newline)
                }
                if !lines.isEmpty {
                    let received = lines
                    DispatchQueue.main.async { [weak self] in
                        guard let self, self.generation == current else { return }
                        received.forEach(self.receive)
                    }
                }
            }
            DispatchQueue.main.async { [weak self] in
                guard let self, self.generation == current else { return }
                self.disconnect()
            }
        }
    }

    private func send(_ data: Data) throws {
        guard let input else { throw BackendError(message: "Der RIS-Dienst ist nicht erreichbar.") }
        try input.write(contentsOf: data + Data([10]))
    }

    private func receive(_ data: Data) {
        guard let envelope = (try? JSONSerialization.jsonObject(with: data)) as? [String: Any],
              let id = envelope["id"] as? String else { return }
        if let event = envelope["event"] {
            if let json = try? JSONSerialization.data(withJSONObject: event, options: .fragmentsAllowed) {
                pending[id]?.onEvent?(json)
            }
            return
        }
        guard let request = pending.removeValue(forKey: id) else { return }
        if let error = envelope["error"] as? String {
            request.reply.resume(throwing: BackendError(message: error))
        } else {
            request.reply.resume(returning: data)
        }
    }

    private func cancel(_ id: String) {
        guard let request = pending.removeValue(forKey: id) else { return }
        request.reply.resume(throwing: CancellationError())
        do {
            try send(JSONEncoder().encode(["cancel": id]))
        } catch {
            disconnect()
        }
    }

    private func disconnect() {
        generation = UUID()
        try? input?.close()
        input = nil
        if process?.isRunning == true { process?.terminate() }
        process = nil
        let requests = pending
        pending.removeAll()
        for request in requests.values {
            request.reply.resume(throwing: BackendError(message: "Der RIS-Dienst wurde beendet. Bitte erneut versuchen."))
        }
    }
}
