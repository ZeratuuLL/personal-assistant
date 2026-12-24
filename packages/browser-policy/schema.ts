/** The reviewed per-source request policy schema (g0-contract.md section 4). The canonical
 * definitions live with the extension's acceptance check so both peers validate identically;
 * this module is the policy directory's documented entry point. The response-header deny floor
 * (`deniedHeaderName`, R4) is part of `validSourcePolicy`, so a denied name fails at local load. */
export {validSourcePolicy, canonicalJson, policyDigest, pathMatches, deniedHeaderName,
    type SourcePolicy, type PolicyEnvelope, type ObserveRule, type RequestRule, type PageBinding, type BindingSource, type BindingTarget, type RedirectRule, type ExportMode,
    type BodySegment, type BodyPath, type BodyFormat, type DigestField, type ClassifyField, type DropRule, type ResponseHeader,
} from '../browser-extension/src/primitives/policy.js';
export {sourceIds, validSourceId, type SourceId} from '../browser-extension/src/primitives/source-origins.js';
