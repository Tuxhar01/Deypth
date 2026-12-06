---
inclusion: always
---

# Product scope

Deypth is an evidence-grounded investigation platform. Its premise: a statement can be factually accurate and still misleading because context is missing. It is not a chatbot, a search summarizer or a binary truth classifier. The public name is Deypth. Internal packages keep the `@ghostwriter/*` namespace and must not be renamed for branding.

## Outcomes the product must keep distinct

Factually accurate, factually inaccurate, unverifiable, internal numerical contradiction, potentially misleading omission, insufficient or conflicting evidence, and technical failure or incompleteness. Never merge technical failure into a factual verdict.

## Primary audience

Independent journalists, newsletter writers, researchers, analysts and research-driven creators. Commercial expansion requires user validation first.

## V1 target (full product, not a release cut)

Investigate (text, URLs, screenshots, PDFs), Lens (omissions, statistical framing, context), Compare (multi-document narratives), Trace (evidence graph, source provenance), Challenge (bounded counterevidence discovery), Review (pre-publication verification with evidence-linked corrections), Workspace (private saved investigations, history, manual reruns, shareable dossiers). Modules form one workflow over one case model. They are not separate tools.

Future versions only: automated monitoring, browser extension, team collaboration, enterprise APIs.

## Release cuts are not the target

Hackathon deadlines (feature freeze December 12, submission December 14, buffer December 15) shape a release cut. They do not reduce the product vision. State which cut a change belongs to.

Phase 6 delivered the Workspace foundation: private saved investigations with history, durable jobs, expiring share links, and deletion. It ships disabled until the owner configures a database and OAuth. Manual reruns, dossiers and the full Workspace UI remain.

## Constraints

- Zero-cost runtime resources only. No paid calls without explicit approval.
- Private persistence is part of V1. Confidential drafts never go to providers whose data policies are unsuitable.
- Full WebGL hero is the target, with accessible 2.5D and static fallbacks. Visual direction is shortlisted (Editorial Ledger, Archive Atlas) and not final.
- Do not force particular demo verdicts. Demo fixtures must be authentic outputs.

## Do not

Add features not requested, rebuild the architecture, or describe results as exhaustive when the investigation was incomplete.
