// Clean-room MobileCoreServices for OpenPeachSDK (host + wasm32).
// Real behavior implemented over OpenPeach primitives.
// Service: core. Coverage rationale: UTI definitions used by file handling
// Key surface: UTType constants over UniformTypeIdentifiers.

import Foundation

/// Legacy UTI string constants, matching Apple's `kUTType*` identifier strings exactly.
/// The runtime's structured form lives in `UniformTypeIdentifiers.UTType`; these are the
/// raw identifier strings apps compare against.
public enum MobileCoreServicesUTI {
    public static let kUTTypeContent = "public.content"
    public static let kUTTypeData = "public.data"
    public static let kUTTypeImage = "public.image"
    public static let kUTTypeJPEG = "public.jpeg"
    public static let kUTTypePNG = "public.png"
    public static let kUTTypeText = "public.text"
    public static let kUTTypePlainText = "public.plain-text"
    public static let kUTTypeUTF8PlainText = "public.utf8-plain-text"
    public static let kUTTypeJSON = "public.json"
    public static let kUTTypeHTML = "public.html"
    public static let kUTTypePDF = "com.adobe.pdf"
    public static let kUTTypeURL = "public.url"
    public static let kUTTypeFileURL = "public.file-url"
    public static let kUTTypeMovie = "public.movie"
    public static let kUTTypeAudio = "public.audio"
}
