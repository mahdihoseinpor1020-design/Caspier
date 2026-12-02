# Next best question
score = 2.0·gap + 0.8·uncertainty + 2.2·prerequisite_value + 2.0·retention + 1.2·difficulty_fit − 2.0·overreach + 2.6·misconception_relevance + 1.0·untested_form + 0.5·novelty + 3.0·pathway_step − 6·served − 1.5·answered<24h − 1.0·same_concept_back_to_back (waived for pathway steps and transfer forms).
Strategy label comes from the dominant term: remediation, transfer, prerequisite_repair, verification, misconception_check, retention, challenge, reinforcement, exploration, weakness_repair. Reasons are generated from the same numbers.
Recovery path after a meaningful mistake: understand → (prerequisite if weak) → similar → transfer → verify; steps complete only from real attempts; UI shows فهم → تمرین → تأیید.
Inspect any pick: `/api/adaptive/decision {id}` or `AdaptiveEngine.explainDecision`.
