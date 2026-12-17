# Scene commit golden fixtures

Byte-exact commit buffers for the contract in
`swift/OpenPeachSDK/Sources/OpenPeachCommit/include/op_commit.h` (TS mirror:
`packages/core/src/scene-commit-format.ts`). Track T2's Swift commit writer must produce these
bytes exactly for the layer trees described; `scene-commit-format.test.ts` checks that the TS
reference encoder does too, and that each buffer decodes back to its `commit`.

Each JSON file holds:

- `description`: the CALayer tree and transaction the commit represents.
- `commit`: the decoded ops (`CommitOp` in `scene-commit-format.ts`). Numbers are the header's ids:
  `field` is an `OP_FIELD_*` id, `value.type` an `OP_VT_*` type, `kind`/`content.kind`/`verb`/
  `component`/`flags` the matching `OP_*` constants. `flags` on animations holds only behaviour bits;
  the encoder adds `OP_ANIM_FLAG_HAS_*` from the values present.
- `byteLength` and `hex`: the encoded buffer, little-endian, as lowercase hex split into the 24-byte
  commit header followed by one string per record.

| Fixture | Covers |
|---|---|
| `01-single-layer` | ROOT + LAYER create, RECT/VEC2/COLOR/F64/U32 fields, insert |
| `02-nested-text-image` | nested inserts, border and shadow fields, TEXT content with two runs, IMAGE content |
| `03-shape-and-animations` | PATH content with every verb and dashes; spring, basic and keyframe animations |
| `04-update-commit` | sequence 2 dirty-field update, TRANSFORM3D, mask layer, remove/destroy, remove animations |

To add a fixture, encode it with `encodeCommit` and record the bytes; never edit `hex` by hand.
