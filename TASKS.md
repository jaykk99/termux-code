# Termux Code upgrade slices

1. **Focused verification evidence.** Baseline a real skip-only Node test.
   Require actual passing counts for a zero-exit focused check, preserve
   genuine failed checks and mixed pass/skip runs, and run the verified
   Linux subset. Target: one false pass becomes no verification.
2. **Local read-only verification boundary.** Audit the explicit offline
   verifier with malformed manifests, unsupported source, and limits, using
   isolated fixtures. Do not turn this into a model or tool routing change.
3. **Release gates.** Reconcile the CI inventory and document which suites can
   run credential-free. Require exact-head CI, review, and only then publish
   within the user's authorized scope. No real-money deployment on this evidence.

Slice 1 has no data/schema migration or dependency change. Roll back by
reverting its commit; no runtime flag or alternate storage format to clean up.
Do not cut over a production or financial workflow on the local checks alone.
