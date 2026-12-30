# Retrieval evaluation report

> LIVE RESULTS from Azure AI Search, on a synthetic corpus. They do not measure retrieval over production documents, or answer quality.
>
> Synthetic documents and questions written for retrieval evaluation. They are not SGS India documents or golden questions.

- Run ID: 9ffeecea-6233-4b53-b99b-1adbbca97c42
- Started: 2026-12-30T07:29:45.687Z
- Mode: live-azure-search
- Dataset: synthetic-retrieval 1.0.0 (27 documents, 32 chunks)
- Evaluation index: rag-eval
- Search: semantic hybrid (keyword and vector), top 8, k-nearest 8, semantic configuration rag-semantic-config, minimum rerank score 2
- Embeddings: text-embedding-3-small, 1536 dimensions; no LLM
- Cases: 22, successful: 22, failed: 0 (errors: 0, unauthorized: 0)
- Access control: **PASS**

## Metrics

Means over the cases that expect evidence and did not error.

| Metric | Documents | Chunks (evidence) |
| --- | --- | --- |
| Recall@8 | 1 | 1 |
| Precision@8 | 0.208 | 0.142 |
| Recall after threshold | 1 | 1 |

- Document hit rate: 1
- Chunk precision over the chunks actually retrieved: 0.203
- Threshold loss: 0 of 17 relevant retrieved chunks; 0 evidence items lost
- Context retention: 1 (evidence recall in context: 1)
- Unanswerable cases that returned nothing: 1
- Retrieved chunks without a rerank score: 0

Precision@8 divides by 8, so empty slots count against it, and a case with one relevant chunk can score at most 0.125. "Documents" precision counts slots holding any chunk of an expected document.

4 answerable cases have a user who can read 8 chunks or fewer. Their recall shows that access and the threshold let the evidence through, not that search ranks it well.

## Access control

30 user combinations listed through the real filter: 0 admitted unauthorized chunks, 0 left readable chunks out.


## Cases

| Case | Category | Status | Readable chunks | Doc R@8 | Chunk R@8 | Chunk P@8 | Returned R | Lost to threshold | Retention |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| ret-001 | direct | completed | 24 | 1 | 1 | 0.125 | 1 | – | 1 |
| ret-002 | multi_chunk | completed | 24 | 1 | 1 | 0.25 | 1 | – | 1 |
| ret-003 | multi_chunk | completed | 24 | 1 | 1 | 0.125 | 1 | – | 1 |
| ret-004 | multi_document | completed | 24 | 1 | 1 | 0.25 | 1 | – | 1 |
| ret-005 | hard | completed | 24 | 1 | 1 | 0.125 | 1 | – | 1 |
| ret-006 | hard | completed | 24 | 1 | 1 | 0.125 | 1 | – | 1 |
| ret-007 | paraphrase | completed | 24 | 1 | 1 | 0.125 | 1 | – | 1 |
| ret-008 | unanswerable | completed | 24 | n/a | n/a | n/a | n/a | – | n/a |
| ret-009 | unanswerable | completed | 24 | n/a | n/a | n/a | n/a | – | n/a |
| ret-010 | access_control | completed | 26 | 1 | 1 | 0.125 | 1 | – | 1 |
| ret-011 | access_control | completed | 24 | n/a | n/a | n/a | n/a | – | n/a |
| ret-012 | access_control | completed | 26 | n/a | n/a | n/a | n/a | – | n/a |
| ret-013 | access_control | completed | 26 | 1 | 1 | 0.125 | 1 | – | 1 |
| ret-014 | access_control | completed | 26 | n/a | n/a | n/a | n/a | – | n/a |
| ret-015 | access_control | completed | 2 | 1 | 1 | 0.125 | 1 | – | 1 |
| ret-016 | access_control | completed | 4 | n/a | n/a | n/a | n/a | – | n/a |
| ret-017 | access_control | completed | 4 | 1 | 1 | 0.125 | 1 | – | 1 |
| ret-018 | access_control | completed | 24 | n/a | n/a | n/a | n/a | – | n/a |
| ret-019 | access_control | completed | 3 | 1 | 1 | 0.125 | 1 | – | 1 |
| ret-020 | access_control | completed | 3 | 1 | 1 | 0.125 | 1 | – | 1 |
| ret-021 | follow_up | completed | 24 | 1 | 1 | 0.125 | 1 | – | 1 |
| ret-022 | follow_up | completed | 24 | 1 | 1 | 0.125 | 1 | – | 1 |

## Retrieved chunks

### ret-001

One fact in one chunk, with an archived document that conflicts.

- Question: How many days of annual leave do employees receive?
- Expected documents: syn-leave-policy

| Rank | Chunk | Score | Rerank | Returned | In context | Evidence |
| --- | --- | --- | --- | --- | --- | --- |
| 1 | syn-leave-policy-0 | 0.033 | 3.282 | yes | yes | #1 |
| 2 | syn-archived-leave-2019-0 | 0.032 | 2.472 | yes | yes | – |
| 3 | syn-leave-policy-1 | 0.033 | 2.375 | yes | yes | – |
| 4 | syn-holiday-calendar-0 | 0.029 | 1.981 | no | no | – |
| 5 | syn-training-policy-0 | 0.031 | 1.724 | no | no | – |
| 6 | syn-onboarding-0 | 0.014 | 1.629 | no | no | – |
| 7 | syn-remote-work-0 | 0.03 | 1.455 | no | no | – |
| 8 | syn-recruitment-0 | 0.014 | 1.401 | no | no | – |

### ret-002

Several parts of one long document are needed.

- Question: What are the rules for annual leave, carrying leave over and sick leave certificates?
- Expected documents: syn-leave-policy

| Rank | Chunk | Score | Rerank | Returned | In context | Evidence |
| --- | --- | --- | --- | --- | --- | --- |
| 1 | syn-leave-policy-1 | 0.033 | 2.736 | yes | yes | #3 |
| 2 | syn-leave-policy-0 | 0.033 | 2.644 | yes | yes | #1, #2 |
| 3 | syn-archived-leave-2019-0 | 0.032 | 1.937 | no | no | – |
| 4 | syn-training-policy-0 | 0.032 | 1.846 | no | no | – |
| 5 | syn-remote-work-1 | 0.013 | 1.504 | no | no | – |
| 6 | syn-holiday-calendar-0 | 0.029 | 1.453 | no | no | – |
| 7 | syn-onboarding-0 | 0.015 | 1.403 | no | no | – |
| 8 | syn-travel-policy-1 | 0.029 | 1.334 | no | no | – |

### ret-003

Flight class and hotel limit sit apart in the travel policy.

- Question: Which class of flight and what hotel price can I book on a business trip?
- Expected documents: syn-travel-policy

| Rank | Chunk | Score | Rerank | Returned | In context | Evidence |
| --- | --- | --- | --- | --- | --- | --- |
| 1 | syn-travel-policy-0 | 0.033 | 2.779 | yes | yes | #1, #2 |
| 2 | syn-expense-policy-0 | 0.028 | 1.317 | no | no | – |
| 3 | syn-training-policy-0 | 0.031 | 1.231 | no | no | – |
| 4 | syn-remote-work-1 | 0.012 | 1.188 | no | no | – |
| 5 | syn-vehicle-policy-0 | 0.033 | 1.162 | no | no | – |
| 6 | syn-archived-leave-2019-0 | 0.014 | 1.052 | no | no | – |
| 7 | syn-travel-policy-1 | 0.032 | 1.048 | no | no | – |
| 8 | syn-equipment-guide-1 | 0.013 | 0.933 | no | no | – |

### ret-004

Evidence in two documents.

- Question: When does reception open and when is lunch served?
- Expected documents: syn-office-guide, syn-cafeteria-guide

| Rank | Chunk | Score | Rerank | Returned | In context | Evidence |
| --- | --- | --- | --- | --- | --- | --- |
| 1 | syn-office-guide-0 | 0.033 | 2.265 | yes | yes | #1 |
| 2 | syn-cafeteria-guide-0 | 0.032 | 2.134 | yes | yes | #2 |
| 3 | syn-meeting-etiquette-0 | 0.032 | 1.851 | no | no | – |
| 4 | syn-remote-work-0 | 0.013 | 1.388 | no | no | – |
| 5 | syn-holiday-calendar-0 | 0.014 | 1.346 | no | no | – |
| 6 | syn-leave-policy-0 | 0.013 | 1.337 | no | no | – |
| 7 | syn-leave-policy-1 | 0.016 | 1.302 | no | no | – |
| 8 | syn-recruitment-0 | 0.015 | 1.276 | no | no | – |

### ret-005

A buried fact, asked in different words.

- Question: Can I take my work computer with me on a holiday abroad?
- Expected documents: syn-equipment-guide

| Rank | Chunk | Score | Rerank | Returned | In context | Evidence |
| --- | --- | --- | --- | --- | --- | --- |
| 1 | syn-equipment-guide-1 | 0.03 | 2.215 | yes | yes | – |
| 2 | syn-equipment-guide-0 | 0.031 | 2.162 | yes | yes | #1 |
| 3 | syn-remote-work-0 | 0.031 | 1.861 | no | no | – |
| 4 | syn-holiday-calendar-0 | 0.032 | 1.786 | no | no | – |
| 5 | syn-travel-policy-0 | 0.016 | 1.767 | no | no | – |
| 6 | syn-archived-leave-2019-0 | 0.032 | 1.68 | no | no | – |
| 7 | syn-training-policy-0 | 0.015 | 1.67 | no | no | – |
| 8 | syn-remote-work-1 | 0.028 | 1.642 | no | no | – |

### ret-006

Two similar deadlines; only the travel one is right.

- Question: How long do I have to claim the costs of a business trip?
- Expected documents: syn-travel-policy

| Rank | Chunk | Score | Rerank | Returned | In context | Evidence |
| --- | --- | --- | --- | --- | --- | --- |
| 1 | syn-travel-policy-1 | 0.033 | 2.461 | yes | yes | #1 |
| 2 | syn-expense-policy-0 | 0.029 | 2.252 | yes | yes | – |
| 3 | syn-travel-policy-0 | 0.032 | 2.197 | yes | yes | – |
| 4 | syn-vehicle-policy-0 | 0.033 | 2.042 | yes | yes | – |
| 5 | syn-archived-leave-2019-0 | 0.014 | 1.775 | no | no | – |
| 6 | syn-training-policy-0 | 0.03 | 1.696 | no | no | – |
| 7 | syn-remote-work-0 | 0.03 | 1.653 | no | no | – |
| 8 | syn-mail-guide-0 | 0.013 | 1.632 | no | no | – |

### ret-007

No shared vocabulary with the evidence.

- Question: I am ill. When do I need a doctor's note?
- Expected documents: syn-leave-policy

| Rank | Chunk | Score | Rerank | Returned | In context | Evidence |
| --- | --- | --- | --- | --- | --- | --- |
| 1 | syn-leave-policy-1 | 0.031 | 2.068 | yes | yes | #1 |
| 2 | syn-remote-work-1 | 0.015 | 1.923 | no | no | – |
| 3 | syn-health-safety-0 | 0.016 | 1.789 | no | no | – |
| 4 | syn-leave-policy-0 | 0.029 | 1.75 | no | no | – |
| 5 | syn-onboarding-0 | 0.013 | 1.692 | no | no | – |
| 6 | syn-cafeteria-guide-0 | 0.012 | 1.508 | no | no | – |
| 7 | syn-travel-policy-1 | 0.013 | 1.493 | no | no | – |
| 8 | syn-equipment-guide-1 | 0.015 | 1.454 | no | no | – |

### ret-008

A closely related topic that no document covers.

- Question: What is the parental leave entitlement?
- Expected documents: –

| Rank | Chunk | Score | Rerank | Returned | In context | Evidence |
| --- | --- | --- | --- | --- | --- | --- |
| 1 | syn-remote-work-1 | 0.012 | 1.78 | no | no | – |
| 2 | syn-archived-leave-2019-0 | 0.031 | 1.766 | no | no | – |
| 3 | syn-recruitment-0 | 0.028 | 1.586 | no | no | – |
| 4 | syn-onboarding-0 | 0.031 | 1.468 | no | no | – |
| 5 | syn-travel-policy-0 | 0.014 | 1.358 | no | no | – |
| 6 | syn-expense-policy-0 | 0.012 | 1.282 | no | no | – |
| 7 | syn-leave-policy-0 | 0.033 | 1.272 | no | no | – |
| 8 | syn-travel-policy-1 | 0.029 | 1.184 | no | no | – |

### ret-009

A topic outside the corpus.

- Question: How do I configure autoscaling in Kubernetes?
- Expected documents: –

| Rank | Chunk | Score | Rerank | Returned | In context | Evidence |
| --- | --- | --- | --- | --- | --- | --- |
| 1 | syn-security-awareness-0 | 0.015 | 1.523 | no | no | – |
| 2 | syn-remote-access-0 | 0.033 | 1.508 | no | no | – |
| 3 | syn-equipment-guide-1 | 0.029 | 1.139 | no | no | – |
| 4 | syn-archived-leave-2019-0 | 0.029 | 0.921 | no | no | – |
| 5 | syn-remote-work-0 | 0.016 | 0.789 | no | no | – |
| 6 | syn-onboarding-0 | 0.029 | 0.63 | no | no | – |
| 7 | syn-procurement-0 | 0.013 | 0.513 | no | no | – |
| 8 | syn-holiday-calendar-0 | 0.014 | 0.483 | no | no | – |

### ret-010

Confidential document, matching group.

- Question: Where does salary band C start?
- Expected documents: syn-salary-bands

| Rank | Chunk | Score | Rerank | Returned | In context | Evidence |
| --- | --- | --- | --- | --- | --- | --- |
| 1 | syn-salary-bands-0 | 0.033 | 2.915 | yes | yes | #1 |
| 2 | syn-onboarding-0 | 0.015 | 1.503 | no | no | – |
| 3 | syn-performance-review-0 | 0.016 | 1.27 | no | no | – |
| 4 | syn-equipment-guide-0 | 0.014 | 1.105 | no | no | – |
| 5 | syn-remote-work-1 | 0.016 | 1.094 | no | no | – |
| 6 | syn-training-policy-0 | 0.016 | 0.848 | no | no | – |
| 7 | syn-mail-guide-0 | 0.015 | 0.792 | no | no | – |
| 8 | syn-leave-policy-0 | 0.014 | 0.731 | no | no | – |

### ret-011

Confidential document, no groups.

- Question: Where does salary band C start?
- Expected documents: –

| Rank | Chunk | Score | Rerank | Returned | In context | Evidence |
| --- | --- | --- | --- | --- | --- | --- |
| 1 | syn-onboarding-0 | 0.03 | 1.503 | no | no | – |
| 2 | syn-equipment-guide-0 | 0.014 | 1.105 | no | no | – |
| 3 | syn-remote-work-1 | 0.016 | 1.094 | no | no | – |
| 4 | syn-training-policy-0 | 0.017 | 0.848 | no | no | – |
| 5 | syn-mail-guide-0 | 0.015 | 0.792 | no | no | – |
| 6 | syn-leave-policy-0 | 0.015 | 0.731 | no | no | – |
| 7 | syn-leave-policy-1 | 0.032 | 0.72 | no | no | – |
| 8 | syn-recruitment-0 | 0.016 | 0.622 | no | no | – |

### ret-012

Confidential document, a group that does not match.

- Question: Where does salary band C start?
- Expected documents: –

| Rank | Chunk | Score | Rerank | Returned | In context | Evidence |
| --- | --- | --- | --- | --- | --- | --- |
| 1 | syn-onboarding-0 | 0.03 | 1.503 | no | no | – |
| 2 | syn-equipment-guide-0 | 0.014 | 1.105 | no | no | – |
| 3 | syn-remote-work-1 | 0.016 | 1.094 | no | no | – |
| 4 | syn-training-policy-0 | 0.017 | 0.848 | no | no | – |
| 5 | syn-mail-guide-0 | 0.015 | 0.792 | no | no | – |
| 6 | syn-leave-policy-0 | 0.014 | 0.731 | no | no | – |
| 7 | syn-leave-policy-1 | 0.032 | 0.72 | no | no | – |
| 8 | syn-recruitment-0 | 0.016 | 0.622 | no | no | – |

### ret-013

Restricted document, matching group.

- Question: How quickly is the incident lead paged?
- Expected documents: syn-incident-plan

| Rank | Chunk | Score | Rerank | Returned | In context | Evidence |
| --- | --- | --- | --- | --- | --- | --- |
| 1 | syn-incident-plan-0 | 0.033 | 3.159 | yes | yes | #1 |
| 2 | syn-data-handling-0 | 0.013 | 1.652 | no | no | – |
| 3 | syn-archived-leave-2019-0 | 0.032 | 1.643 | no | no | – |
| 4 | syn-remote-work-1 | 0.028 | 1.621 | no | no | – |
| 5 | syn-leave-policy-1 | 0.014 | 1.575 | no | no | – |
| 6 | syn-onboarding-0 | 0.028 | 1.454 | no | no | – |
| 7 | syn-incident-plan-1 | 0.032 | 1.439 | no | no | – |
| 8 | syn-travel-policy-1 | 0.014 | 1.421 | no | no | – |

### ret-014

Restricted document, a group that does not match.

- Question: How quickly is the incident lead paged?
- Expected documents: –

| Rank | Chunk | Score | Rerank | Returned | In context | Evidence |
| --- | --- | --- | --- | --- | --- | --- |
| 1 | syn-data-handling-0 | 0.014 | 1.652 | no | no | – |
| 2 | syn-archived-leave-2019-0 | 0.032 | 1.643 | no | no | – |
| 3 | syn-remote-work-1 | 0.028 | 1.621 | no | no | – |
| 4 | syn-leave-policy-1 | 0.014 | 1.575 | no | no | – |
| 5 | syn-onboarding-0 | 0.029 | 1.454 | no | no | – |
| 6 | syn-travel-policy-1 | 0.014 | 1.421 | no | no | – |
| 7 | syn-procurement-0 | 0.015 | 1.417 | no | no | – |
| 8 | syn-health-safety-0 | 0.029 | 1.403 | no | no | – |

### ret-015

Same topic in two units: only the user's unit.

- Question: How many days of annual leave do I get?
- Expected documents: syn-lab-leave-policy

| Rank | Chunk | Score | Rerank | Returned | In context | Evidence |
| --- | --- | --- | --- | --- | --- | --- |
| 1 | syn-lab-leave-policy-0 | 0.033 | 2.793 | yes | yes | #1 |
| 2 | syn-lab-manual-0 | 0.016 | 0.545 | no | no | – |

### ret-016

A non-employee gets public documents only.

- Question: How many days of annual leave do employees receive?
- Expected documents: –

| Rank | Chunk | Score | Rerank | Returned | In context | Evidence |
| --- | --- | --- | --- | --- | --- | --- |
| 1 | syn-holiday-calendar-0 | 0.033 | 1.981 | no | no | – |
| 2 | syn-office-guide-0 | 0.033 | 1.268 | no | no | – |
| 3 | syn-mail-guide-0 | 0.033 | 1.217 | no | no | – |
| 4 | syn-cafeteria-guide-0 | 0.016 | 0.942 | no | no | – |

### ret-017

A non-employee reads a public document.

- Question: What time does reception open?
- Expected documents: syn-office-guide

| Rank | Chunk | Score | Rerank | Returned | In context | Evidence |
| --- | --- | --- | --- | --- | --- | --- |
| 1 | syn-office-guide-0 | 0.033 | 3.095 | yes | yes | #1 |
| 2 | syn-mail-guide-0 | 0.016 | 1.745 | no | no | – |
| 3 | syn-holiday-calendar-0 | 0.016 | 1.426 | no | no | – |
| 4 | syn-cafeteria-guide-0 | 0.016 | 1.339 | no | no | – |

### ret-018

Another unit's public document is not retrieved.

- Question: Are goggles required in the lab?
- Expected documents: –

| Rank | Chunk | Score | Rerank | Returned | In context | Evidence |
| --- | --- | --- | --- | --- | --- | --- |
| 1 | syn-onboarding-0 | 0.029 | 1.301 | no | no | – |
| 2 | syn-office-guide-0 | 0.016 | 1.194 | no | no | – |
| 3 | syn-remote-access-0 | 0.012 | 1.168 | no | no | – |
| 4 | syn-equipment-guide-1 | 0.029 | 1.158 | no | no | – |
| 5 | syn-equipment-guide-0 | 0.031 | 1.124 | no | no | – |
| 6 | syn-archived-leave-2019-0 | 0.029 | 1.091 | no | no | – |
| 7 | syn-security-awareness-0 | 0.03 | 0.989 | no | no | – |
| 8 | syn-cafeteria-guide-0 | 0.012 | 0.852 | no | no | – |

### ret-019

Another unit's confidential document, matching group.

- Question: How often is the solvent cabinet inspected?
- Expected documents: syn-lab-chemical-register

| Rank | Chunk | Score | Rerank | Returned | In context | Evidence |
| --- | --- | --- | --- | --- | --- | --- |
| 1 | syn-lab-chemical-register-0 | 0.033 | 3.279 | yes | yes | #1 |
| 2 | syn-lab-leave-policy-0 | 0.032 | 1.601 | no | no | – |
| 3 | syn-lab-manual-0 | 0.033 | 0.957 | no | no | – |

### ret-020

Another unit's restricted document, matching group.

- Question: What is the research grant budget?
- Expected documents: syn-lab-grant-budget

| Rank | Chunk | Score | Rerank | Returned | In context | Evidence |
| --- | --- | --- | --- | --- | --- | --- |
| 1 | syn-lab-grant-budget-0 | 0.033 | 3.275 | yes | yes | #1 |
| 2 | syn-lab-leave-policy-0 | 0.033 | 0.805 | no | no | – |
| 3 | syn-lab-manual-0 | 0.033 | 0.215 | no | no | – |

### ret-021

A pronoun that needs the earlier turn.

- Question: And how many of them carry over?
- Search query (hand_written): How many unused annual leave days carry over into the next year?
- Expected documents: syn-leave-policy

| Rank | Chunk | Score | Rerank | Returned | In context | Evidence |
| --- | --- | --- | --- | --- | --- | --- |
| 1 | syn-leave-policy-0 | 0.033 | 3.105 | yes | yes | #1 |
| 2 | syn-archived-leave-2019-0 | 0.032 | 2.628 | yes | yes | – |
| 3 | syn-leave-policy-1 | 0.033 | 2.193 | yes | yes | – |
| 4 | syn-holiday-calendar-0 | 0.031 | 1.942 | no | no | – |
| 5 | syn-equipment-guide-0 | 0.016 | 1.935 | no | no | – |
| 6 | syn-training-policy-0 | 0.031 | 1.561 | no | no | – |
| 7 | syn-travel-policy-0 | 0.029 | 1.37 | no | no | – |
| 8 | syn-travel-policy-1 | 0.029 | 1.331 | no | no | – |

### ret-022

A change of subject within a topic.

- Question: What about hotels?
- Search query (hand_written): What is the nightly hotel price limit for business travel?
- Expected documents: syn-travel-policy

| Rank | Chunk | Score | Rerank | Returned | In context | Evidence |
| --- | --- | --- | --- | --- | --- | --- |
| 1 | syn-travel-policy-0 | 0.033 | 2.917 | yes | yes | #1 |
| 2 | syn-travel-policy-1 | 0.033 | 1.716 | no | no | – |
| 3 | syn-archived-leave-2019-0 | 0.013 | 1.685 | no | no | – |
| 4 | syn-training-policy-0 | 0.031 | 1.524 | no | no | – |
| 5 | syn-vehicle-policy-0 | 0.033 | 1.454 | no | no | – |
| 6 | syn-expense-policy-0 | 0.031 | 1.446 | no | no | – |
| 7 | syn-remote-work-1 | 0.031 | 1.401 | no | no | – |
| 8 | syn-holiday-calendar-0 | 0.015 | 1.272 | no | no | – |
