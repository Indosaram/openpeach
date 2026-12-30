/// IEEE 754 half precision, spelled out because Swift has no Float16 on every host this builds for.
public func _openPeachHalf(_ bits: UInt16) -> Float {
    let sign: Float = bits >> 15 == 0 ? 1 : -1
    let (exponent, fraction) = (Int(bits >> 10 & 0x1F), Float(bits & 0x3FF))
    switch exponent {
    case 0: return sign * fraction * 0x1p-24
    case 31: return fraction == 0 ? sign * .infinity : .nan
    default: return sign * (1 + fraction / 1024) * Float(sign: .plus, exponent: exponent - 15, significand: 1)
    }
}

/// Rounds to the nearest, ties to even.
public func _openPeachHalf(_ value: Float) -> UInt16 {
    let sign: UInt16 = value.sign == .minus ? 0x8000 : 0
    if value.isNaN { return 0x7E00 }
    let size = abs(value)
    if size >= 65520 { return sign | 0x7C00 }
    if size < 0x1p-14 { return sign | UInt16((size * 0x1p24).rounded(.toNearestOrEven)) }
    // A fraction that rounds up to 1024 carries into the exponent, as it should.
    let fraction = ((size.significand - 1) * 1024).rounded(.toNearestOrEven)
    return sign | (UInt16(size.exponent + 15) << 10 + UInt16(fraction))
}
