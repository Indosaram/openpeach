package dev.openpeach.compose.wasm

/**
 * Kotlin/Wasm OPCM v2.1 Binary Commit Stream Encoder.
 *
 * Matches `swift/OpenPeachSDK/Sources/OpenPeachCommit/include/op_commit.h`:
 *   - 24-byte header (`magic='OPCM'`, `major=2`, `minor=1`, `header_size=24`,
 *     `byte_length`, `op_count`, `sequence`)
 *   - 4-byte aligned records with 8-byte headers (`u16 opcode`, `u16 flags`, `u32 record_length`)
 *   - IEEE-754 binary64 (`f64`) geometry & extended sRGB colors
 */
object OpenPeachWasmBridge {
    const val OPCM_MAGIC: Int = 0x4D43504F // 'OPCM' little-endian
    const val OPCM_VERSION_MAJOR: Int = 2
    const val OPCM_VERSION_MINOR: Int = 1
    const val OPCM_HEADER_SIZE: Int = 24

    const val OP_CODE_CREATE: Int = 1
    const val OP_CODE_INSERT: Int = 3
    const val OP_CODE_SET_LAYER: Int = 5

    const val OP_KIND_LAYER: Int = 1
    const val OP_KIND_TEXT: Int = 2
    const val OP_KIND_ROOT: Int = 5

    const val OP_FIELD_BOUNDS: Int = 1
    const val OP_FIELD_BOUNDS_TYPE: Int = 4 // OP_VT_RECT (4 x f64)
    const val OP_FIELD_POSITION: Int = 2
    const val OP_FIELD_POSITION_TYPE: Int = 3 // OP_VT_VEC2 (2 x f64)
    const val OP_FIELD_BACKGROUND_COLOR: Int = 9
    const val OP_FIELD_BACKGROUND_COLOR_TYPE: Int = 5 // OP_VT_COLOR (4 x f64)

    data class ComposeWasmNode(
        val id: Int,
        val x: Float,
        val y: Float,
        val width: Float,
        val height: Float,
        val argbColor: Int = 0,
        val text: String? = null
    )

    class CommitWriter(initialCapacity: Int = 1024) {
        private var buf = ByteArray(maxOf(64, initialCapacity))
        private var pos = 0

        val size: Int get() = pos

        private fun ensure(extra: Int) {
            require(extra >= 0) { "extra must be non-negative" }
            require(extra <= Int.MAX_VALUE - pos) { "CommitWriter buffer overflow" }
            val needed = pos + extra
            if (needed <= buf.size) return
            val doubled = if (buf.size <= Int.MAX_VALUE / 2) buf.size * 2 else Int.MAX_VALUE
            val next = maxOf(doubled, needed)
            buf = buf.copyOf(next)
        }

        fun writeUInt8(v: Int) {
            ensure(1)
            buf[pos++] = (v and 0xFF).toByte()
        }

        fun writeUInt16LE(v: Int) {
            ensure(2)
            buf[pos++] = (v and 0xFF).toByte()
            buf[pos++] = ((v ushr 8) and 0xFF).toByte()
        }

        fun writeInt32LE(v: Int) {
            ensure(4)
            buf[pos++] = (v and 0xFF).toByte()
            buf[pos++] = ((v ushr 8) and 0xFF).toByte()
            buf[pos++] = ((v ushr 16) and 0xFF).toByte()
            buf[pos++] = ((v ushr 24) and 0xFF).toByte()
        }

        fun patchInt32LE(offset: Int, v: Int) {
            buf[offset + 0] = (v and 0xFF).toByte()
            buf[offset + 1] = ((v ushr 8) and 0xFF).toByte()
            buf[offset + 2] = ((v ushr 16) and 0xFF).toByte()
            buf[offset + 3] = ((v ushr 24) and 0xFF).toByte()
        }

        fun writeFloat64LE(v: Double) {
            val bits = v.toBits()
            writeInt32LE((bits and 0xFFFFFFFFL).toInt())
            writeInt32LE((bits ushr 32).toInt())
        }

        fun padTo4() {
            while ((pos and 3) != 0) writeUInt8(0)
        }

        fun writeRecord(opcode: Int, body: CommitWriter.() -> Unit) {
            val start = pos
            writeUInt16LE(opcode)
            writeUInt16LE(0) // flags
            writeInt32LE(0) // placeholder record_length
            body()
            padTo4()
            patchInt32LE(start + 4, pos - start)
        }

        fun toByteArray(): ByteArray = buf.copyOf(pos)
    }

    fun encodeFrameCommit(frameNumber: Int, width: Float, height: Float, nodes: List<ComposeWasmNode>): ByteArray {
        val w = CommitWriter()
        // 24-byte OPCM v2.1 header
        w.writeInt32LE(OPCM_MAGIC)
        w.writeUInt16LE(OPCM_VERSION_MAJOR)
        w.writeUInt16LE(OPCM_VERSION_MINOR)
        w.writeInt32LE(OPCM_HEADER_SIZE)
        w.writeInt32LE(0) // byte_length patched at end
        w.writeInt32LE(0) // op_count patched at end
        w.writeInt32LE(maxOf(1, frameNumber))

        var opCount = 0
        // Root layer (id = 1)
        w.writeRecord(OP_CODE_CREATE) {
            writeInt32LE(1)
            writeInt32LE(OP_KIND_ROOT)
        }
        opCount += 1
        w.writeRecord(OP_CODE_SET_LAYER) {
            writeInt32LE(1)
            writeInt32LE(2) // 2 fields: BOUNDS + POSITION (center so root origin is (0, 0))
            writeUInt16LE(OP_FIELD_BOUNDS)
            writeUInt8(OP_FIELD_BOUNDS_TYPE)
            writeUInt8(0)
            writeFloat64LE(0.0)
            writeFloat64LE(0.0)
            writeFloat64LE(width.toDouble())
            writeFloat64LE(height.toDouble())
            writeUInt16LE(OP_FIELD_POSITION)
            writeUInt8(OP_FIELD_POSITION_TYPE)
            writeUInt8(0)
            writeFloat64LE(width.toDouble() * 0.5)
            writeFloat64LE(height.toDouble() * 0.5)
        }
        opCount += 1

        for ((idx, node) in nodes.withIndex()) {
            val clampedId = node.id.coerceIn(1, Int.MAX_VALUE - 1)
            val layerId = maxOf(2, clampedId + 1)
            w.writeRecord(OP_CODE_CREATE) {
                writeInt32LE(layerId)
                writeInt32LE(if (node.text != null) OP_KIND_TEXT else OP_KIND_LAYER)
            }
            opCount += 1

            w.writeRecord(OP_CODE_INSERT) {
                writeInt32LE(1)
                writeInt32LE(layerId)
                writeInt32LE(idx)
            }
            opCount += 1

            val fieldCount = if (node.argbColor != 0) 3 else 2
            w.writeRecord(OP_CODE_SET_LAYER) {
                writeInt32LE(layerId)
                writeInt32LE(fieldCount)
                // BOUNDS
                writeUInt16LE(OP_FIELD_BOUNDS)
                writeUInt8(OP_FIELD_BOUNDS_TYPE)
                writeUInt8(0)
                writeFloat64LE(0.0)
                writeFloat64LE(0.0)
                writeFloat64LE(node.width.toDouble())
                writeFloat64LE(node.height.toDouble())
                // POSITION
                writeUInt16LE(OP_FIELD_POSITION)
                writeUInt8(OP_FIELD_POSITION_TYPE)
                writeUInt8(0)
                writeFloat64LE(node.x.toDouble() + node.width.toDouble() * 0.5)
                writeFloat64LE(node.y.toDouble() + node.height.toDouble() * 0.5)
                // BACKGROUND_COLOR
                if (node.argbColor != 0) {
                    val a = ((node.argbColor ushr 24) and 0xFF) / 255.0
                    val r = ((node.argbColor ushr 16) and 0xFF) / 255.0
                    val g = ((node.argbColor ushr 8) and 0xFF) / 255.0
                    val b = (node.argbColor and 0xFF) / 255.0
                    writeUInt16LE(OP_FIELD_BACKGROUND_COLOR)
                    writeUInt8(OP_FIELD_BACKGROUND_COLOR_TYPE)
                    writeUInt8(0)
                    writeFloat64LE(r)
                    writeFloat64LE(g)
                    writeFloat64LE(b)
                    writeFloat64LE(a)
                }
            }
            opCount += 1
        }

        w.patchInt32LE(12, w.size)
        w.patchInt32LE(16, opCount)
        return w.toByteArray()
    }
}
