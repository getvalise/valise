/**
 * Who a memory's claim comes from, recorded on save. ADR-0025.
 *
 * - `owner`: the person said it or approved it in this session.
 * - `inference`: the agent concluded it, the default.
 * - `external`: it comes from content the agent read, a tool result or a web
 *   page, and is only as good as that source.
 *
 * Kept as authority labels because consolidation loses who said a claim in
 * 48 of 49 setups, and the labels cut unauthorised actions to 0%
 * (AuthMem-Bench, arXiv 2608.01679).
 */
export const MEMORY_PROVENANCES = ["owner", "inference", "external"] as const;
export type MemoryProvenance = (typeof MEMORY_PROVENANCES)[number];
export const DEFAULT_PROVENANCE: MemoryProvenance = "inference";
