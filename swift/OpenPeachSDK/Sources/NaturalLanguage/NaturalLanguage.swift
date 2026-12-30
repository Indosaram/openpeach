import Foundation

// Text units come from Foundation. The language models behind the tags are part of iOS, so every tag
// is nil: the answer NaturalLanguage gives for a language it has no model for.

public enum NLTokenUnit: Int, Sendable { case word = 0, sentence, paragraph, document }

public struct NLLanguage: RawRepresentable, Hashable, Sendable {
    public let rawValue: String
    public init(rawValue: String) { self.rawValue = rawValue }
    public init(_ rawValue: String) { self.rawValue = rawValue }
    public static let undetermined = NLLanguage("und")
    public static let english = NLLanguage("en")
}

public struct NLTagScheme: RawRepresentable, Hashable, Sendable {
    public let rawValue: String
    public init(rawValue: String) { self.rawValue = rawValue }
    public init(_ rawValue: String) { self.rawValue = rawValue }
    public static let tokenType = NLTagScheme("TokenType")
    public static let lexicalClass = NLTagScheme("LexicalClass")
    public static let nameType = NLTagScheme("NameType")
    public static let nameTypeOrLexicalClass = NLTagScheme("NameTypeOrLexicalClass")
    public static let lemma = NLTagScheme("Lemma")
    public static let language = NLTagScheme("Language")
    public static let sentimentScore = NLTagScheme("SentimentScore")
}

public struct NLTag: RawRepresentable, Hashable, Sendable {
    public let rawValue: String
    public init(rawValue: String) { self.rawValue = rawValue }
    public init(_ rawValue: String) { self.rawValue = rawValue }
    public static let noun = NLTag("Noun")
    public static let verb = NLTag("Verb")
    public static let adjective = NLTag("Adjective")
    public static let adverb = NLTag("Adverb")
    public static let pronoun = NLTag("Pronoun")
    public static let determiner = NLTag("Determiner")
    public static let preposition = NLTag("Preposition")
    public static let conjunction = NLTag("Conjunction")
    public static let interjection = NLTag("Interjection")
    public static let number = NLTag("Number")
    public static let otherWord = NLTag("OtherWord")
}

open class NLTagger {
    public let tagSchemes: [NLTagScheme]
    open var string: String?
    open var dominantLanguage: NLLanguage? { nil }

    public init(tagSchemes: [NLTagScheme]) { self.tagSchemes = tagSchemes }

    /// The word or larger unit around a place, and no tag for it.
    open func tag(at index: String.Index, unit: NLTokenUnit, scheme: NLTagScheme) -> (NLTag?, Range<String.Index>) {
        guard let string, index < string.endIndex else { return (nil, index..<index) }
        let isEnd: (Character) -> Bool
        switch unit {
        case .word: isEnd = { !$0.isLetter && !$0.isNumber && $0 != "'" }
        case .sentence: isEnd = { ".!?\n".contains($0) }
        case .paragraph: isEnd = { $0.isNewline }
        case .document: isEnd = { _ in false }
        }
        guard !isEnd(string[index]) else { return (nil, index..<string.index(after: index)) }
        let start = string[..<index].lastIndex(where: isEnd).map { string.index(after: $0) } ?? string.startIndex
        return (nil, start..<(string[index...].firstIndex(where: isEnd) ?? string.endIndex))
    }
}
