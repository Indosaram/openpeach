# Contributing to OpenPeach

Contributions are welcome across the JS/TS core, WebGPU/Canvas compositor, Swift clean-room UIKit/SwiftUI modules, and QA tooling.

## Clean-Room Policy

All framework implementations in OpenPeach must be written **clean-room** using only public documentation, open-source specifications, and observable behavior. Do not copy or decompile proprietary Apple, Google, or third-party SDK code.

## Running Tests

```bash
npm test
npm run qa
npm run test:swift
```
