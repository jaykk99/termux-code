---
type: research-run
agent: research
title: "SCRAM compiler architecture and knowledge map"
slug: scram-compiler-architecture
status: complete
createdAt: 2027-01-01T23:32:08.136Z
updatedAt: 2027-01-01T23:32:08.136Z
tags: []
---

# SCRAM compiler architecture

SCRAM is being designed as a hybrid compiler and FFI accelerator. The initial implementation uses a small Rust-inspired frontend that lowers to C, then invokes Clang/GCC to produce host-native binaries. The knowledge catalog is a searchable cross-index of optimization patterns against target families, each record linked to official specifications or project documentation. These records are design references, not claims that the optimizations are already implemented.

## Primary source references
- [LLVM Language Reference](https://llvm.org/docs/LangRef.html)
- [MLIR documentation](https://mlir.llvm.org/docs/)
- [Clang Users Manual](https://clang.llvm.org/docs/UsersManual.html)
- [LLVM Auto-Vectorization](https://llvm.org/docs/Vectorizers.html)
- [LLVM PGO guide](https://llvm.org/docs/HowToBuildWithPGO.html)
- [LLVM Link-Time Optimization](https://llvm.org/docs/LinkTimeOptimization.html)
- [Linux perf](https://perf.wiki.kernel.org/)
- [Android NDK](https://developer.android.com/ndk/guides)
- [Termux packages](https://github.com/termux/termux-packages)
- [Rust FFI guide](https://doc.rust-lang.org/nomicon/ffi.html)

## Engineering rules
Correctness and reproducible measurement precede optimization. Host-tuned binaries must not be represented as portable. Every optimization needs a correctness test and target-specific benchmark. FFI boundaries should use a stable C ABI, fixed-width values, explicit ownership, and pointer-plus-length buffers.
