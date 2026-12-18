# Contributing to OpenPeach

Contributions are welcome across the Bun/TypeScript core, Native Skia C++20 & CanvasKit/WebGL compositor, clean-room Swift 6 `OpenPeachSDK`, `ReactFabric` + `wasm32` autolinking, and QA tooling.

## Clean-Room Policy

All framework implementations in OpenPeach must be written **clean-room** using only public documentation, open-source specifications, and observable behavior. Do not copy or decompile proprietary Apple, Google, or third-party SDK code.

## Running Tests

```bash
bun run build:native
bun test
bun run test:swift
bun run bench:ci
bun run pack:check
```

