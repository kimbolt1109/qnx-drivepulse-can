# 001. Record architecture decisions

Date: 2026-07-08
Status: accepted

## Context

This template starts as a working monorepo, and the decisions that shaped it (workspace layout,
single-barrel shared package, strict TypeScript) will be followed by hard-to-reverse choices as it
grows. Without a record, the reasoning behind those choices is lost and gets re-litigated.

## Decision

We record every decision that would be expensive to reverse as an Architecture Decision Record in
`docs/adr/NNN-short-title.md`, numbered sequentially, using this Context/Decision/Consequences
format. Prior ADRs are binding; superseding one requires a new ADR that references it.

## Consequences

Decisions become searchable history instead of tribal knowledge, and reviews can point at a
numbered record. The cost is a small amount of writing discipline: each significant change must
land with (or reference) its ADR.
