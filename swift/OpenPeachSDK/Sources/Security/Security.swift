// On a Mac host Foundation itself imports Security, so there this module only passes Apple's on, the way
// an overlay does: an implementation that uses Foundation would import itself. The clean-room one is
// OpenPeachSecurity.
#if os(macOS)
@_exported import Security
#else
@_exported import OpenPeachSecurity
#endif
