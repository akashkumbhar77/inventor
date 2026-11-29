# AI Requirements and Guardrails

## 1. Purpose and Scope

The first planned AI capabilities are a business assistant, anomaly alerts and assisted product entry. The existing demo currently uses rule-based sample insights; it does not connect to a model. Demo answers, sample evidence and simulated actions must be labeled as such. Reorder forecasting and autonomous inventory or billing changes are not first-release commitments.

## 2. Business Assistant

- Accept business questions from a signed-in user and apply their branch, role and data permissions before retrieving information.
- Use server-owned, allowlisted query tools with bounded date ranges and validated parameters. Do not execute arbitrary model-generated SQL or permit tools to mutate data.
- Provide the answer with relevant source metrics, branch, period and last-sync context. State when information is stale, missing or insufficient; do not invent facts.
- Examples: sales by branch for an agreed period, low-stock products, or authorized summaries of stock movements.
- Record minimal usage and evidence metadata under an approved retention policy. The assistant does not independently approve discounts, returns or stock adjustments.

## 3. Anomaly Alerts

- Begin with explainable rules or validated statistical methods using agreed thresholds and representative data. Examples include unusually large discounts, repeated adjustments or unusual sales patterns.
- Each alert identifies its rule/method version, time period, branch, evidence and review status. Role and branch permissions apply.
- Allow an authorized reviewer to mark alerts reviewed or dismissed and record the reason. Tune thresholds using false-positive feedback.
- Alerts indicate a pattern to investigate, not proof of wrongdoing. Avoid scoring staff performance without a separately approved policy.

## 4. Assisted Product Entry

- Accept an authorized user's description or supplier document subject to file-size, format, malware and privacy controls established during implementation.
- Extract only proposed fields such as name, category, attributes, SKU and price; preserve source reference and provider/model version where applicable.
- Validate types, price ranges, required fields and organization-unique SKU. Show missing or uncertain fields rather than inventing them.
- Present an editable draft and require explicit authorized human approval. Saving uses the normal catalog validation and audit path. No approval means no product creation.

## 5. Security, Privacy and Availability

- Treat prompts, documents and model output as untrusted. Prevent prompt-injection attempts from expanding permissions, invoking unsupported tools or bypassing approval.
- A provider gets only necessary, permitted data. Select and approve vendor, region, contractual confidentiality, retention, cost limits and data-use terms before production. Do not assume submitted customer data can be used for model training without explicit approval and appropriate agreement.
- Avoid sending credentials or unnecessary personal data. Apply retention and deletion policies and review applicable Indian privacy requirements with qualified advisers.
- Cloud AI may be unavailable during internet outages or provider incidents. Display an unavailable state; local billing, receiving and stock operations remain independent.

## 6. Evaluation and Acceptance

- Measure grounded answers against curated questions and known data, including empty, stale and mixed-branch cases. No numerical quality claim is made until a baseline is collected.
- Test cross-branch authorization, prompt injection, arbitrary SQL and action attempts; none may reveal restricted data or perform mutations.
- Review anomaly precision and false positives with staff before enabling alerts broadly.
- Verify extracted drafts against representative supplier material; incorrect or duplicate values must remain editable and fail normal validation where invalid.
- Record model and rule versions, assess provider failure and cost, and make simulated demo output visually distinct from production AI.