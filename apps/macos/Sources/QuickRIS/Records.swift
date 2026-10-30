import Foundation

enum JSONValue: Codable, Equatable {
    case string(String), bool(Bool), number(Double), array([JSONValue]), object([String: JSONValue]), null

    init(from decoder: Decoder) throws {
        let value = try decoder.singleValueContainer()
        if value.decodeNil() { self = .null }
        else if let string = try? value.decode(String.self) { self = .string(string) }
        else if let bool = try? value.decode(Bool.self) { self = .bool(bool) }
        else if let number = try? value.decode(Double.self) { self = .number(number) }
        else if let array = try? value.decode([JSONValue].self) { self = .array(array) }
        else { self = .object(try value.decode([String: JSONValue].self)) }
    }

    func encode(to encoder: Encoder) throws {
        var value = encoder.singleValueContainer()
        switch self {
        case let .string(string): try value.encode(string)
        case let .bool(bool): try value.encode(bool)
        case let .number(number): try value.encode(number)
        case let .array(array): try value.encode(array)
        case let .object(object): try value.encode(object)
        case .null: try value.encodeNil()
        }
    }
}

struct Law: Codable, Identifiable, Equatable {
    let gesetzesnummer: String
    let abbr: String?
    let title: String?
    let typ: String?
    var id: String { gesetzesnummer }
    var name: String { title ?? abbr ?? id }
    var label: String { abbr ?? name }
}

struct Hit: Codable, Identifiable, Equatable {
    let docId: String
    let kind: String
    let title: String
    let subtitle: String
    let xmlUrl: String?
    let htmlUrl: String?
    let webUrl: String?
    let gesetzesnummer: String?
    let abbr: String?
    let section: String?
    let sectionNum: String?
    let courtApp: String?
    let gz: String?
    let date: String?
    let docType: String?
    let meta: [String: JSONValue]
    var id: String { docId }
}

struct SearchOutcome: Decodable {
    let label: String
    let query: [String: JSONValue]
    let hits: [Hit]
    let openHit: Hit?
    let law: Law?
    let laws: [Law]
    let message: String
}

struct Entry: Codable, Identifiable, Equatable {
    let docId: String
    let section: String
    let sectionNum: String?
    var heading: String?
    let xmlUrl: String?
    let depth: Int
    var id: String { docId }
    var title: String { section.isEmpty ? (heading ?? docId) : section }
}

struct LawIndex: Decodable {
    let law: Law
    var entries: [Entry]
    let complete: Bool
}

struct Opening: Decodable {
    let index: LawIndex?
    let document: Reading?
}

struct Block: Decodable, Equatable {
    let style: String
    let text: String
    let indent: Int
}

struct Reading: Decodable, Identifiable, Equatable {
    let docId: String
    let kind: String
    let title: String
    let blocks: [Block]
    let hit: Hit?
    let heading: String?
    let meta: [[String]]
    let source: URL
    let reference: String
    var highlights: [Highlight]
    var id: String { docId }
}

struct Highlight: Decodable, Equatable, Identifiable {
    let id: Int
    let block: Int
    let start: Int
    let end: Int
    let color: Int
}

struct MarkSpan: Encodable {
    let block: Int
    let start: Int
    let end: Int
    let text: String
}

struct Position: Equatable {
    let block: Int
    var start = 0
    var end = 0
}

struct ReaderTarget: Equatable {
    let docId: String
    let position: Position
}

enum ReaderEdge: Equatable {
    case earlier, later
}

struct ReaderViewport: Equatable {
    let docId: String
    let nearEarlier: Bool
    let nearLater: Bool
}

struct LawMatch: Decodable, Identifiable {
    let entry: Entry
    let block: Int
    let start: Int
    let end: Int
    let excerpt: String
    var id: String { "\(entry.id):\(block):\(start)" }
    var position: Position { Position(block: block, start: start, end: end) }
}

struct LawSearchReport: Decodable {
    let checked: Int
    let total: Int
    let failures: Int
    let limited: Bool
    let complete: Bool
}

struct JudgmentSummary: Decodable {
    struct Section: Decodable, Identifiable {
        let title: String
        let text: String
        var id: String { title }
    }

    let sections: [Section]
    let message: String
}

struct Project: Decodable, Identifiable {
    let id: Int
    let name: String
}

struct SavedItem: Codable, Identifiable {
    let id: Int
    let kind: String
    let ref: String
    let label: String
    let title: String?
    let position: Int

    var name: String {
        if kind == "doc", let title, let data = title.data(using: .utf8),
           let info = try? JSONDecoder().decode([String: JSONValue].self, from: data),
           case let .string(name) = info["title"] { return name }
        return kind == "law" ? title ?? label : label
    }
}

struct Library: Decodable {
    struct HistoryItem: Decodable, Identifiable {
        let query: String
        let label: String?
        var id: String { query }
    }

    let projects: [Project]
    let active: Int
    let items: [SavedItem]
    let history: [HistoryItem]
}
