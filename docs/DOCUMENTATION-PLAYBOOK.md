# Documentation Playbook — Halim

Every document has one audience. Pick it before writing; never mix audiences in
one page. Halim carries this playbook in the agent prompt, so an installed copy
in another project knows the same rules without reading this repository.

## Three categories

### 1. Developer documentation

How someone else connects to this project.

- Entry points: endpoints, commands, config keys, environment variables.
- Auth and permissions: what token/scope is needed, what happens when it is missing.
- Runnable examples: request and response, expected output, failure output.
- Provider-style quickstart in the shape of OpenCode, Ollama, llama.cpp or Google
  docs: install, configure, first successful call, then reference.
- Every step must be executable and its expected result stated, so a reader can
  tell success from failure.

### 2. Project documentation

Where the project is and what comes next.

- Current state: what works today, with evidence labels (`END_TO_END_TESTED`,
  `NOT_TESTED`, `UNVERIFIED`).
- Plan: the next milestones and the reason for their order.
- Next steps: the smallest concrete action for the next session.
- Known gaps and blockers, stated plainly. No promises, no invented results.

### 3. Client documentation

A non-technical reader must succeed alone.

- Plain language, zero jargon; expand an acronym the first time it appears.
- Step by step, one action per step.
- Name every button, menu and field exactly as it appears: "Click **Settings**,
  then **Save**."
- For an admin panel, write a button-by-button walkthrough: open the page, click
  the control, choose the option, confirm, and state what the reader should see.
- Add a short "if it does not work" step instead of assuming a happy path.

## Mermaid view documentation

A diagram answers one question. Write the question in a sentence next to it, and
keep the written evidence, because a diagram is a view, never a proof.

- `flowchart LR` / `flowchart TD` for request or data flow.
- `sequenceDiagram` for a call order between two or more actors.
- `erDiagram` for tables and their relations.
- Stable node ids, short labels, quotes around labels that contain spaces or
  punctuation. Never paste untrusted text into a label without quoting it.
- Keep the diagram small: if it needs scrolling, split it by flow or domain.
- State what the diagram omits (truncated nodes, external services, async work).

## Checklist before publishing

- [ ] Audience named at the top.
- [ ] Evidence label on every behavior claim.
- [ ] Developer steps runnable; client steps button-by-button.
- [ ] Project page states current state, plan and next step.
- [ ] Mermaid diagram has a one-sentence question and a stated limitation.
- [ ] No secret, token or private URL in any example.
