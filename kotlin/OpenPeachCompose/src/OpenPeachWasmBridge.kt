package dev.openpeach.compose.wasm

/**
 * Kotlin/Wasm OPCM v2.1 Binary Commit Stream Encoder.
 *
 * Byte-for-byte mirror of `swift/OpenPeachSDK/Sources/OpenPeachCommit/include/op_commit.h`,
 * `packages/core/src/scene-commit-format.ts`, `native/compositor/op_compositor.cpp`, and
 * `packages/android/src/compose-opcm-decoder.ts`:
 *   - 24-byte header (`magic='OPCM'`, `major=2`, `minor=1`, `header_size=24`,
 *     `byte_length`, `op_count`, `sequence`)
 *   - 4-byte aligned records with 8-byte headers (`u16 opcode`, `u16 flags`, `u32 record_length`)
 *   - `OP_CODE_CREATE`, `OP_CODE_INSERT`, `OP_CODE_SET_LAYER` (geometry, transform, opacity,
 *     cornerRadius, border, clipsToBounds/masksToBounds, shadow, gravity, semantics)
 *   - `OP_CODE_SET_CONTENT` for `OP_CONTENT_TEXT`, `OP_CONTENT_IMAGE`, and `OP_CONTENT_PATH`
 *   - IEEE-754 binary64 (`f64`) geometry & extended sRGB colors
 */
object OpenPeachWasmBridge {
    const val OPCM_MAGIC: Int = 0x4D43504F // 'OPCM' little-endian
    const val OPCM_VERSION_MAJOR: Int = 2
    const val OPCM_VERSION_MINOR: Int = 1
    const val OPCM_HEADER_SIZE: Int = 24

    const val OP_CODE_CREATE: Int = 1
    const val OP_CODE_DESTROY: Int = 2
    const val OP_CODE_INSERT: Int = 3
    const val OP_CODE_REMOVE: Int = 4
    const val OP_CODE_SET_LAYER: Int = 5
    const val OP_CODE_SET_CONTENT: Int = 6
    const val OP_CODE_ADD_ANIMATION: Int = 7
    const val OP_CODE_REMOVE_ANIMATION: Int = 8

    const val OP_KIND_LAYER: Int = 1
    const val OP_KIND_TEXT: Int = 2
    const val OP_KIND_IMAGE: Int = 3
    const val OP_KIND_SHAPE: Int = 4
    const val OP_KIND_ROOT: Int = 5

    const val OP_VT_U32: Int = 1
    const val OP_VT_F64: Int = 2
    const val OP_VT_VEC2: Int = 3
    const val OP_VT_RECT: Int = 4
    const val OP_VT_COLOR: Int = 5
    const val OP_VT_TRANSFORM3D: Int = 6
    const val OP_VT_BYTES: Int = 7

    const val OP_FIELD_BOUNDS: Int = 1
    const val OP_FIELD_BOUNDS_TYPE: Int = OP_VT_RECT
    const val OP_FIELD_POSITION: Int = 2
    const val OP_FIELD_POSITION_TYPE: Int = OP_VT_VEC2
    const val OP_FIELD_ANCHOR_POINT: Int = 3
    const val OP_FIELD_ANCHOR_POINT_TYPE: Int = OP_VT_VEC2
    const val OP_FIELD_Z_POSITION: Int = 4
    const val OP_FIELD_Z_POSITION_TYPE: Int = OP_VT_F64
    const val OP_FIELD_TRANSFORM: Int = 5
    const val OP_FIELD_TRANSFORM_TYPE: Int = OP_VT_TRANSFORM3D
    const val OP_FIELD_OPACITY: Int = 7
    const val OP_FIELD_OPACITY_TYPE: Int = OP_VT_F64
    const val OP_FIELD_HIDDEN: Int = 8
    const val OP_FIELD_HIDDEN_TYPE: Int = OP_VT_U32
    const val OP_FIELD_BACKGROUND_COLOR: Int = 9
    const val OP_FIELD_BACKGROUND_COLOR_TYPE: Int = OP_VT_COLOR
    const val OP_FIELD_CORNER_RADIUS: Int = 10
    const val OP_FIELD_CORNER_RADIUS_TYPE: Int = OP_VT_F64
    const val OP_FIELD_BORDER_WIDTH: Int = 13
    const val OP_FIELD_BORDER_WIDTH_TYPE: Int = OP_VT_F64
    const val OP_FIELD_BORDER_COLOR: Int = 14
    const val OP_FIELD_BORDER_COLOR_TYPE: Int = OP_VT_COLOR
    const val OP_FIELD_MASKS_TO_BOUNDS: Int = 15
    const val OP_FIELD_CLIPS_TO_BOUNDS: Int = OP_FIELD_MASKS_TO_BOUNDS
    const val OP_FIELD_CLIPS_TO_BOUNDS_TYPE: Int = OP_VT_U32
    const val OP_FIELD_SHADOW_COLOR: Int = 16
    const val OP_FIELD_SHADOW_COLOR_TYPE: Int = OP_VT_COLOR
    const val OP_FIELD_SHADOW_OPACITY: Int = 17
    const val OP_FIELD_SHADOW_OPACITY_TYPE: Int = OP_VT_F64
    const val OP_FIELD_SHADOW_RADIUS: Int = 18
    const val OP_FIELD_SHADOW_RADIUS_TYPE: Int = OP_VT_F64
    const val OP_FIELD_SHADOW_OFFSET: Int = 19
    const val OP_FIELD_SHADOW_OFFSET_TYPE: Int = OP_VT_VEC2
    const val OP_FIELD_CONTENTS_GRAVITY: Int = 23
    const val OP_FIELD_CONTENTS_GRAVITY_TYPE: Int = OP_VT_U32
    const val OP_FIELD_SEMANTICS: Int = 32
    const val OP_FIELD_SEMANTICS_TYPE: Int = OP_VT_BYTES

    const val OP_CONTENT_NONE: Int = 0
    const val OP_CONTENT_TEXT: Int = 1
    const val OP_CONTENT_IMAGE: Int = 2
    const val OP_CONTENT_PATH: Int = 3
    const val OP_CONTENT_VECTOR: Int = 4
    const val OP_CONTENT_CANVAS: Int = 5

    const val OP_TEXT_ALIGN_LEFT: Int = 0
    const val OP_TEXT_ALIGN_CENTER: Int = 1
    const val OP_TEXT_ALIGN_RIGHT: Int = 2
    const val OP_TEXT_ALIGN_JUSTIFIED: Int = 3
    const val OP_TEXT_ALIGN_NATURAL: Int = 4

    const val OP_LINE_BREAK_WORD_WRAP: Int = 0

    const val OP_GRAVITY_CENTER: Int = 0
    const val OP_GRAVITY_RESIZE: Int = 9
    const val OP_GRAVITY_RESIZE_ASPECT: Int = 10
    const val OP_GRAVITY_RESIZE_ASPECT_FILL: Int = 11

    const val OP_IMAGE_RENDERING_ORIGINAL: Int = 0
    const val OP_IMAGE_RENDERING_TEMPLATE: Int = 1

    const val OP_PATH_MOVE: Int = 0
    const val OP_PATH_LINE: Int = 1
    const val OP_PATH_QUAD: Int = 2
    const val OP_PATH_CUBIC: Int = 3
    const val OP_PATH_CLOSE: Int = 4

    const val OP_FILL_RULE_NONZERO: Int = 0
    const val OP_FILL_RULE_EVEN_ODD: Int = 1

    const val OP_SEMANTICS_VERSION: Int = 1
    const val OP_ROLE_IMAGE: Int = 17
    const val OP_SEM_FLAG_HAS_IMAGE_NAME: Int = 16

    const val DEFAULT_TEXT_COLOR_ARGB: Int = 0xFF111827.toInt()

    data class ComposePathCommand(
        val verb: Int,
        val points: DoubleArray = DoubleArray(0)
    ) {
        override fun equals(other: Any?): Boolean {
            if (this === other) return true
            if (other !is ComposePathCommand) return false
            return verb == other.verb && points.contentEquals(other.points)
        }

        override fun hashCode(): Int = 31 * verb + points.contentHashCode()
    }

    data class ComposeWasmShape(
        val path: List<ComposePathCommand>,
        val fillColor: Int = 0,
        val strokeColor: Int = 0,
        val strokeWidth: Float = 0f,
        val fillRule: Int = OP_FILL_RULE_NONZERO,
        val lineCap: Int = 0,
        val lineJoin: Int = 0,
        val miterLimit: Float = 10f,
        val strokeStart: Float = 0f,
        val strokeEnd: Float = 1f,
        val dashPhase: Float = 0f,
        val dashes: DoubleArray = DoubleArray(0)
    ) {
        override fun equals(other: Any?): Boolean {
            if (this === other) return true
            if (other !is ComposeWasmShape) return false
            return path == other.path &&
                fillColor == other.fillColor &&
                strokeColor == other.strokeColor &&
                strokeWidth == other.strokeWidth &&
                fillRule == other.fillRule &&
                lineCap == other.lineCap &&
                lineJoin == other.lineJoin &&
                miterLimit == other.miterLimit &&
                strokeStart == other.strokeStart &&
                strokeEnd == other.strokeEnd &&
                dashPhase == other.dashPhase &&
                dashes.contentEquals(other.dashes)
        }

        override fun hashCode(): Int {
            var res = path.hashCode()
            res = 31 * res + fillColor
            res = 31 * res + strokeColor
            res = 31 * res + strokeWidth.hashCode()
            res = 31 * res + dashes.contentHashCode()
            return res
        }
    }

    data class ComposeWasmNode(
        val id: Int,
        val x: Float,
        val y: Float,
        val width: Float,
        val height: Float,
        val argbColor: Int = 0,
        val text: String? = null,
        val fontSize: Float = 16f,
        val fontWeight: Float = 400f,
        val fontFamily: String = "",
        val textColor: Int = 0,
        val textAlign: Int = OP_TEXT_ALIGN_LEFT,
        val lineHeight: Float = 0f,
        val maxLines: Int = 0,
        val imageUri: String? = null,
        val imageId: Int = 0,
        val contentMode: Int = OP_GRAVITY_RESIZE_ASPECT_FILL,
        val imageTintColor: Int = 0,
        val shape: ComposeWasmShape? = null,
        val cornerRadius: Float = 0f,
        val borderWidth: Float = 0f,
        val borderColor: Int = 0,
        val opacity: Float = 1f,
        val clipsToBounds: Boolean = false,
        val shadowColor: Int = 0,
        val shadowOpacity: Float = 0f,
        val shadowRadius: Float = 0f,
        val shadowOffsetX: Float = 0f,
        val shadowOffsetY: Float = 0f,
        val transform: DoubleArray? = null,
        val hidden: Boolean = false,
        val zPosition: Float = 0f,
        val parentId: Int = 0
    ) {
        override fun equals(other: Any?): Boolean {
            if (this === other) return true
            if (other !is ComposeWasmNode) return false
            return id == other.id &&
                x == other.x &&
                y == other.y &&
                width == other.width &&
                height == other.height &&
                argbColor == other.argbColor &&
                text == other.text &&
                fontSize == other.fontSize &&
                fontWeight == other.fontWeight &&
                fontFamily == other.fontFamily &&
                textColor == other.textColor &&
                textAlign == other.textAlign &&
                lineHeight == other.lineHeight &&
                maxLines == other.maxLines &&
                imageUri == other.imageUri &&
                imageId == other.imageId &&
                contentMode == other.contentMode &&
                imageTintColor == other.imageTintColor &&
                shape == other.shape &&
                cornerRadius == other.cornerRadius &&
                borderWidth == other.borderWidth &&
                borderColor == other.borderColor &&
                opacity == other.opacity &&
                clipsToBounds == other.clipsToBounds &&
                shadowColor == other.shadowColor &&
                shadowOpacity == other.shadowOpacity &&
                shadowRadius == other.shadowRadius &&
                shadowOffsetX == other.shadowOffsetX &&
                shadowOffsetY == other.shadowOffsetY &&
                (transform?.contentEquals(other.transform) ?: (other.transform == null)) &&
                hidden == other.hidden &&
                zPosition == other.zPosition &&
                parentId == other.parentId
        }

        override fun hashCode(): Int {
            var res = id
            res = 31 * res + x.hashCode()
            res = 31 * res + y.hashCode()
            res = 31 * res + width.hashCode()
            res = 31 * res + height.hashCode()
            res = 31 * res + argbColor
            res = 31 * res + (text?.hashCode() ?: 0)
            res = 31 * res + (imageUri?.hashCode() ?: 0)
            res = 31 * res + (shape?.hashCode() ?: 0)
            res = 31 * res + (transform?.contentHashCode() ?: 0)
            return res
        }
    }

    fun hashImageUriToId(uri: String): Int {
        val bytes = uri.encodeToByteArray()
        var hash = 0x811c9dc5L
        for (b in bytes) {
            hash = hash xor (b.toLong() and 0xFFL)
            hash = (hash * 0x01000193L) and 0xFFFFFFFFL
        }
        val res = (hash and 0x7FFFFFFFL).toInt()
        return if (res == 0) 1 else res
    }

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

        fun writeRawBytes(data: ByteArray) {
            if (data.isEmpty()) return
            ensure(data.size)
            data.copyInto(buf, pos)
            pos += data.size
        }

        fun writeBytesPayload(data: ByteArray) {
            writeInt32LE(data.size)
            writeRawBytes(data)
            padTo4()
        }

        fun writeString(value: String) {
            writeBytesPayload(value.encodeToByteArray())
        }

        fun writeArgbColor(argb: Int) {
            val a = ((argb ushr 24) and 0xFF) / 255.0
            val r = ((argb ushr 16) and 0xFF) / 255.0
            val g = ((argb ushr 8) and 0xFF) / 255.0
            val b = (argb and 0xFF) / 255.0
            writeFloat64LE(r)
            writeFloat64LE(g)
            writeFloat64LE(b)
            writeFloat64LE(a)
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

    private fun encodeImageSemanticsBytes(imageUri: String): ByteArray {
        val sw = CommitWriter(32 + imageUri.length)
        sw.writeInt32LE(OP_SEMANTICS_VERSION)
        sw.writeInt32LE(OP_ROLE_IMAGE)
        sw.writeInt32LE(OP_SEM_FLAG_HAS_IMAGE_NAME)
        sw.writeString(imageUri)
        return sw.toByteArray()
    }

    private fun pathCoordinateCount(verb: Int): Int = when (verb) {
        OP_PATH_MOVE, OP_PATH_LINE -> 2
        OP_PATH_QUAD -> 4
        OP_PATH_CUBIC -> 6
        OP_PATH_CLOSE -> 0
        else -> 0
    }

    fun encodeFrameCommit(frameNumber: Int, width: Float, height: Float, nodes: List<ComposeWasmNode>): ByteArray {
        val w = CommitWriter(256 + nodes.size * 224)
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

        val parentChildCounts = HashMap<Int, Int>()

        for (node in nodes) {
            val clampedId = node.id.coerceIn(1, Int.MAX_VALUE - 1)
            val layerId = maxOf(2, clampedId + 1)
            val hasShape = node.shape != null
            val hasImage = !hasShape && (!node.imageUri.isNullOrEmpty() || node.imageId != 0)
            val hasText = !hasShape && !hasImage && node.text != null
            val kind = when {
                hasShape -> OP_KIND_SHAPE
                hasImage -> OP_KIND_IMAGE
                hasText -> OP_KIND_TEXT
                else -> OP_KIND_LAYER
            }
            val parentLayerId = if (node.parentId > 0) {
                maxOf(2, node.parentId.coerceIn(1, Int.MAX_VALUE - 1) + 1)
            } else {
                1
            }
            val insertIndex = parentChildCounts.getOrDefault(parentLayerId, 0)
            parentChildCounts[parentLayerId] = insertIndex + 1

            w.writeRecord(OP_CODE_CREATE) {
                writeInt32LE(layerId)
                writeInt32LE(kind)
            }
            opCount += 1

            w.writeRecord(OP_CODE_INSERT) {
                writeInt32LE(parentLayerId)
                writeInt32LE(layerId)
                writeInt32LE(insertIndex)
            }
            opCount += 1

            val hasZ = node.zPosition != 0f
            val hasTransform = node.transform != null && node.transform.size == 16
            val hasOpacity = node.opacity != 1f
            val hasHidden = node.hidden
            val hasBg = node.argbColor != 0
            val hasCornerRadius = node.cornerRadius > 0f
            val hasBorderWidth = node.borderWidth > 0f
            val hasBorderColor = node.borderColor != 0
            val hasClips = node.clipsToBounds
            val hasShadowColor = node.shadowColor != 0
            val hasShadowOpacity = node.shadowOpacity > 0f
            val hasShadowRadius = node.shadowRadius > 0f
            val hasShadowOffset = node.shadowOffsetX != 0f || node.shadowOffsetY != 0f
            val hasImageSemantics = hasImage && !node.imageUri.isNullOrEmpty()

            var fieldCount = 2 // BOUNDS + POSITION
            if (hasZ) fieldCount += 1
            if (hasTransform) fieldCount += 1
            if (hasOpacity) fieldCount += 1
            if (hasHidden) fieldCount += 1
            if (hasBg) fieldCount += 1
            if (hasCornerRadius) fieldCount += 1
            if (hasBorderWidth) fieldCount += 1
            if (hasBorderColor) fieldCount += 1
            if (hasClips) fieldCount += 1
            if (hasShadowColor) fieldCount += 1
            if (hasShadowOpacity) fieldCount += 1
            if (hasShadowRadius) fieldCount += 1
            if (hasShadowOffset) fieldCount += 1
            if (hasImage) fieldCount += 1 // CONTENTS_GRAVITY
            if (hasImageSemantics) fieldCount += 1 // SEMANTICS (imageName)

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

                if (hasZ) {
                    writeUInt16LE(OP_FIELD_Z_POSITION)
                    writeUInt8(OP_FIELD_Z_POSITION_TYPE)
                    writeUInt8(0)
                    writeFloat64LE(node.zPosition.toDouble())
                }

                val transformMatrix = node.transform
                if (transformMatrix != null && transformMatrix.size == 16) {
                    writeUInt16LE(OP_FIELD_TRANSFORM)
                    writeUInt8(OP_FIELD_TRANSFORM_TYPE)
                    writeUInt8(0)
                    for (i in 0 until 16) writeFloat64LE(transformMatrix[i])
                }

                if (hasOpacity) {
                    writeUInt16LE(OP_FIELD_OPACITY)
                    writeUInt8(OP_FIELD_OPACITY_TYPE)
                    writeUInt8(0)
                    writeFloat64LE(node.opacity.toDouble())
                }

                if (hasHidden) {
                    writeUInt16LE(OP_FIELD_HIDDEN)
                    writeUInt8(OP_FIELD_HIDDEN_TYPE)
                    writeUInt8(0)
                    writeInt32LE(1)
                }

                if (hasBg) {
                    writeUInt16LE(OP_FIELD_BACKGROUND_COLOR)
                    writeUInt8(OP_FIELD_BACKGROUND_COLOR_TYPE)
                    writeUInt8(0)
                    writeArgbColor(node.argbColor)
                }

                if (hasCornerRadius) {
                    writeUInt16LE(OP_FIELD_CORNER_RADIUS)
                    writeUInt8(OP_FIELD_CORNER_RADIUS_TYPE)
                    writeUInt8(0)
                    writeFloat64LE(node.cornerRadius.toDouble())
                }

                if (hasBorderWidth) {
                    writeUInt16LE(OP_FIELD_BORDER_WIDTH)
                    writeUInt8(OP_FIELD_BORDER_WIDTH_TYPE)
                    writeUInt8(0)
                    writeFloat64LE(node.borderWidth.toDouble())
                }

                if (hasBorderColor) {
                    writeUInt16LE(OP_FIELD_BORDER_COLOR)
                    writeUInt8(OP_FIELD_BORDER_COLOR_TYPE)
                    writeUInt8(0)
                    writeArgbColor(node.borderColor)
                }

                if (hasClips) {
                    writeUInt16LE(OP_FIELD_CLIPS_TO_BOUNDS)
                    writeUInt8(OP_FIELD_CLIPS_TO_BOUNDS_TYPE)
                    writeUInt8(0)
                    writeInt32LE(1)
                }

                if (hasShadowColor) {
                    writeUInt16LE(OP_FIELD_SHADOW_COLOR)
                    writeUInt8(OP_FIELD_SHADOW_COLOR_TYPE)
                    writeUInt8(0)
                    writeArgbColor(node.shadowColor)
                }

                if (hasShadowOpacity) {
                    writeUInt16LE(OP_FIELD_SHADOW_OPACITY)
                    writeUInt8(OP_FIELD_SHADOW_OPACITY_TYPE)
                    writeUInt8(0)
                    writeFloat64LE(node.shadowOpacity.toDouble())
                }

                if (hasShadowRadius) {
                    writeUInt16LE(OP_FIELD_SHADOW_RADIUS)
                    writeUInt8(OP_FIELD_SHADOW_RADIUS_TYPE)
                    writeUInt8(0)
                    writeFloat64LE(node.shadowRadius.toDouble())
                }

                if (hasShadowOffset) {
                    writeUInt16LE(OP_FIELD_SHADOW_OFFSET)
                    writeUInt8(OP_FIELD_SHADOW_OFFSET_TYPE)
                    writeUInt8(0)
                    writeFloat64LE(node.shadowOffsetX.toDouble())
                    writeFloat64LE(node.shadowOffsetY.toDouble())
                }

                if (hasImage) {
                    writeUInt16LE(OP_FIELD_CONTENTS_GRAVITY)
                    writeUInt8(OP_FIELD_CONTENTS_GRAVITY_TYPE)
                    writeUInt8(0)
                    writeInt32LE(node.contentMode)
                }

                if (hasImageSemantics) {
                    writeUInt16LE(OP_FIELD_SEMANTICS)
                    writeUInt8(OP_FIELD_SEMANTICS_TYPE)
                    writeUInt8(0)
                    writeBytesPayload(encodeImageSemanticsBytes(node.imageUri))
                }
            }
            opCount += 1

            // OP_CODE_SET_CONTENT for TEXT / IMAGE / SHAPE
            if (hasText) {
                val lineHeightVal = if (node.lineHeight > 0f) node.lineHeight.toDouble() else 0.0
                val fgColor = if (node.textColor != 0) node.textColor else DEFAULT_TEXT_COLOR_ARGB
                w.writeRecord(OP_CODE_SET_CONTENT) {
                    writeInt32LE(layerId)
                    writeInt32LE(OP_CONTENT_TEXT)
                    writeInt32LE(node.textAlign)
                    writeInt32LE(OP_LINE_BREAK_WORD_WRAP)
                    writeInt32LE(maxOf(0, node.maxLines))
                    writeInt32LE(1) // runCount
                    writeFloat64LE(0.0) // lineSpacing
                    writeFloat64LE(lineHeightVal) // minimumLineHeight
                    writeFloat64LE(lineHeightVal) // maximumLineHeight
                    writeFloat64LE(0.0) // lineHeightMultiple
                    // Run 0
                    writeString(node.text)
                    writeString(node.fontFamily)
                    writeFloat64LE(if (node.fontSize > 0f) node.fontSize.toDouble() else 16.0)
                    writeFloat64LE(if (node.fontWeight > 0f) node.fontWeight.toDouble() else 400.0)
                    writeInt32LE(0) // fontTraits
                    writeArgbColor(fgColor)
                    writeFloat64LE(0.0) // kern
                    writeInt32LE(0) // underlineStyle
                    writeInt32LE(0) // strikethroughStyle
                    writeFloat64LE(0.0) // baselineOffset
                }
                opCount += 1
            } else if (hasImage) {
                val resolvedImageId = if (node.imageId != 0) {
                    node.imageId
                } else {
                    hashImageUriToId(node.imageUri ?: "image-$layerId")
                }
                val renderingMode = if (node.imageTintColor != 0) OP_IMAGE_RENDERING_TEMPLATE else OP_IMAGE_RENDERING_ORIGINAL
                w.writeRecord(OP_CODE_SET_CONTENT) {
                    writeInt32LE(layerId)
                    writeInt32LE(OP_CONTENT_IMAGE)
                    writeInt32LE(resolvedImageId)
                    writeInt32LE(renderingMode)
                    writeArgbColor(node.imageTintColor)
                }
                opCount += 1
            } else if (hasShape) {
                val shapeVal = node.shape
                w.writeRecord(OP_CODE_SET_CONTENT) {
                    writeInt32LE(layerId)
                    writeInt32LE(OP_CONTENT_PATH)
                    writeInt32LE(shapeVal.path.size)
                    for (cmd in shapeVal.path) {
                        writeInt32LE(cmd.verb)
                        val coordCount = pathCoordinateCount(cmd.verb)
                        for (i in 0 until coordCount) {
                            writeFloat64LE(if (i < cmd.points.size) cmd.points[i] else 0.0)
                        }
                    }
                    writeArgbColor(shapeVal.fillColor)
                    writeArgbColor(shapeVal.strokeColor)
                    writeFloat64LE(shapeVal.strokeWidth.toDouble())
                    writeInt32LE(shapeVal.fillRule)
                    writeInt32LE(shapeVal.lineCap)
                    writeInt32LE(shapeVal.lineJoin)
                    writeFloat64LE(shapeVal.miterLimit.toDouble())
                    writeFloat64LE(shapeVal.strokeStart.toDouble())
                    writeFloat64LE(shapeVal.strokeEnd.toDouble())
                    writeFloat64LE(shapeVal.dashPhase.toDouble())
                    writeInt32LE(shapeVal.dashes.size)
                    for (d in shapeVal.dashes) writeFloat64LE(d)
                }
                opCount += 1
            }
        }

        w.patchInt32LE(12, w.size)
        w.patchInt32LE(16, opCount)
        return w.toByteArray()
    }
}
