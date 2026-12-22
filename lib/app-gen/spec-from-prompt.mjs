// Compatibility re-export only. The old deterministic spec-from-prompt
// templates were removed with the pre-seeded spec crutch: plain requests
// now author app-spec.json through the model-driven app_spec step in
// lib/app-gen/spec-step.mjs (schema validation + bounded repair).
export { layoutFromNamedFiles } from './spec-step.mjs';
