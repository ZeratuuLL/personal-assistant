// A reply's Markdown as a flat list of blocks to draw. Foundation's own parser does the
// parsing; this only regroups its runs. Foundation only, so it also compiles into the checks.
import Foundation

struct MarkdownBlock: Identifiable {
    enum Kind: Equatable {
        case paragraph, code, rule
        case heading(Int)
        case table([[AttributedString]])  // rows of cells, the header row first
    }

    let id: Int
    var kind: Kind
    var text = AttributedString()
    var marker: String?   // "•" or "3." on the first block of a list item
    var depth = 0         // how many lists it is inside
    var quoted = false

    static func parse(_ source: String) -> [MarkdownBlock] {
        let options = AttributedString.MarkdownParsingOptions(
            interpretedSyntax: .full, failurePolicy: .returnPartiallyParsedIfPossible)
        guard let parsed = try? AttributedString(markdown: source, options: options) else {
            return [MarkdownBlock(id: 0, kind: .paragraph, text: AttributedString(source))]
        }
        var blocks: [MarkdownBlock] = []
        var tables: [Int: Int] = [:]  // table identity -> index in blocks
        var items: Set<Int> = []      // list items whose marker is already placed
        for (intent, range) in parsed.runs[\.presentationIntent] {
            let components = intent?.components ?? []
            var block = MarkdownBlock(id: blocks.count, kind: .paragraph)
            var cell: (row: Int, column: Int)?
            var table: (id: Int, columns: Int)?
            for (index, component) in components.enumerated() {
                switch component.kind {
                case .header(let level): block.kind = .heading(level)
                case .codeBlock: block.kind = .code
                case .thematicBreak: block.kind = .rule
                case .blockQuote: block.quoted = true
                case .listItem(let ordinal):
                    if block.depth == 0, items.insert(component.identity).inserted {
                        let list = index + 1 < components.count ? components[index + 1].kind : .unorderedList
                        block.marker = list == .orderedList ? "\(ordinal)." : "•"
                    }
                    block.depth += 1
                case .tableCell(let column): cell = (cell?.row ?? 0, column)
                case .tableRow(let row): cell?.row = row
                case .tableHeaderRow: cell?.row = 0
                case .table(let columns): table = (component.identity, columns.count)
                default: break
                }
            }
            let content = AttributedString(parsed[range])
            if let table, let cell {
                let at = tables[table.id] ?? blocks.count
                if tables[table.id] == nil {
                    tables[table.id] = at
                    block.kind = .table([])
                    blocks.append(block)
                }
                guard case .table(var rows) = blocks[at].kind else { continue }
                while rows.count <= cell.row {
                    rows.append(Array(repeating: AttributedString(), count: table.columns))
                }
                if cell.column < table.columns { rows[cell.row][cell.column] = inline(content) }
                blocks[at].kind = .table(rows)
                continue
            }
            if block.kind == .code {
                var code = String(content.characters)
                if code.hasSuffix("\n") { code.removeLast() }
                block.text = AttributedString(code)
            } else {
                block.text = inline(content)
            }
            blocks.append(block)
        }
        return blocks
    }

    /// One block's text: single line breaks kept, only web and mail links left tappable, bare
    /// web addresses made tappable, and an image shown as a link to its address, never fetched.
    private static func inline(_ source: AttributedString) -> AttributedString {
        var text = AttributedString()
        for run in source.runs {
            var piece = AttributedString(source[run.range])
            if run.inlinePresentationIntent?.contains(.softBreak) == true { piece = AttributedString("\n") }
            piece.presentationIntent = nil
            let link = run.link ?? run.imageURL
            piece.imageURL = nil
            piece.link = link.flatMap { ["http", "https", "mailto"].contains($0.scheme?.lowercased()) ? $0 : nil }
            text += piece
        }
        let plain = String(text.characters)
        guard plain.contains("://"), let detector = try? NSDataDetector(types: NSTextCheckingResult.CheckingType.link.rawValue)
        else { return text }
        for match in detector.matches(in: plain, range: NSRange(plain.startIndex..., in: plain)) {
            guard let url = match.url, ["http", "https"].contains(url.scheme), let found = Range(match.range, in: plain) else { continue }
            let start = text.characters.index(text.startIndex, offsetBy: plain.distance(from: plain.startIndex, to: found.lowerBound))
            let end = text.characters.index(start, offsetBy: plain.distance(from: found.lowerBound, to: found.upperBound))
            if text[start..<end].runs.allSatisfy({ $0.link == nil && $0.inlinePresentationIntent?.contains(.code) != true }) {
                text[start..<end].link = url
            }
        }
        return text
    }
}

/// Text with only its bold, italic and code styled, for a model's thinking. Every line stays a line,
/// and nothing is tappable.
func inlineMarkdown(_ source: String) -> AttributedString {
    let options = AttributedString.MarkdownParsingOptions(
        interpretedSyntax: .inlineOnlyPreservingWhitespace, failurePolicy: .returnPartiallyParsedIfPossible)
    var text = AttributedString()
    for (number, line) in source.split(separator: "\n", omittingEmptySubsequences: false).enumerated() {
        if number > 0 { text += AttributedString("\n") }
        text += (try? AttributedString(markdown: String(line), options: options)) ?? AttributedString(String(line))
    }
    text.link = nil
    text.imageURL = nil
    return text
}
