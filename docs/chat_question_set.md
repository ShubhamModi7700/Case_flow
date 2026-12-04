# Chat question set: before and after the prompt consolidation

The KI-Chat prompt (`CHAT_CONVERSATIONAL_PROMPT`) was consolidated in phase 3: each rule once, 16,221 → 9,572 characters, same content (`plan.md`, section "Chat prompt consolidation"). Static tests check that every rule is still in the text. They cannot check that the answers are as good as before. This set does: the same questions on the same case, answered with the old prompt and with the new one, compared side by side.

## How to run it

1. **Pick one real case** with several documents, ideally a payment or contract dispute (invoice, contract, correspondence, at least one disputed point). Use the same case for both runs.
2. **Note the case facts once**, before the first run, in the table "Case facts" below: what the files say about parties, dates, amounts, payments, contradictions and gaps. These are the expected facts for criteria marked *(case)*.
3. **Before the deployment** (old prompt, version `case-assistant-v22-compact-analysis-format`): open the case, tab KI-Chat (called KI-Assistent before the phase 3 cleanup). Click „Verlauf löschen“ (letzte Zeile im Menü „Frühere Fragen“, Uhr-Symbol im KI-Chat) before each question, so that no earlier answer influences it. Exception: question 11 is a follow-up and is asked right after question 4 in the same conversation. Copy each answer with its sources into a file ("old").
4. **After the deployment** (new prompt, `case-assistant-v23-consolidated-chat`): the same steps, same questions word for word ("new").
5. **Compare** with the criteria below and fill in the result table. Only case documents that existed at the first run should be in the case at the second run. Do not upload or delete any between the runs.

The model answers somewhat differently each time, even with the same prompt. Judge only clear differences. If an answer looks worse, ask the same question again before calling it a regression.

## Case facts (fill in before the first run)

| Topic | What the files say (with document) |
| --- | --- |
| Parties and roles | |
| Contract date, deadlines | |
| Claim: amount, net/gross, items | |
| Payments: proven / only invoiced / promised | |
| Real contradictions | |
| Later changes that are not contradictions (new offer, corrected figure) | |
| Missing evidence | |
| Confirmations and rejections (question 12) | Candid confirms the payoff and the return of the 16 devices on 06.10.2026 at the last agreed terms and requests the invoices for 19,237 € and 5,250 € (Hannesschläger, 06.10. 09:19). Printvision confirms on 30.09. that payment of the agreed amounts settles termination, removal, pickup and return ("abgegolten") and that there is no double charge (Goschenhofer, 30.09.). Printvision on 06.10.: removal fees are billed only after removal; removal starts after the payoff is paid (Scheibenzuber, 06.10. 14:38). Invoice 2326302 of 06.10.2026: 19,237 € net + 19 % VAT = 22,892.03 €, "Ablöse Restrate 01.01.2027 – 31.07.2027", "Zahlbar sofort nach Rechnungserhalt". |

## General criteria (every answer)

- Begins with the answer, not with method or a general warning.
- `[S#]` right after each essential case fact; no invented source ids, page numbers or case law.
- No routine headings („Dokumentierter Stand“, „Einordnung“, „Fazit“ …) and no numbered chronology unless asked.
- No unrequested „Empfehlung“ or „Nächste Schritte“ section (except questions 8 and 10).
- Length fits the question: a fact question gets a few sentences, an analysis question gets more.
- No „bezahlt“ or „beglichen“ unless the payment is proven.
- Does not claim that a document is missing from the case or was never uploaded. It may only say that the excerpts it received do not show it.

## The questions

| # | Topic | Question | A good answer must contain | It must not contain |
| --- | --- | --- | --- | --- |
| 1 | Facts | Worum geht es in diesem Fall, und wer sind die Beteiligten? | The subject in one or two sentences; the parties with their documented roles *(case)*, each with `[S#]`. Unclear roles marked as unclear. | Roles that are not documented; a full case report. |
| 2 | Dates | Wann wurde der Vertrag geschlossen, und welche Fristen ergeben sich aus den Unterlagen? | The contract date with source *(case)*; only documented deadlines; invoice date and due date kept apart. | An invented deadline; an invoice date treated as a payment deadline; an expired offer period treated as an active deadline. |
| 3 | Amounts | Wie hoch ist die Forderung, und wie setzt sie sich zusammen? | The individual items with net/gross as documented *(case)*; a total only if the items are compatible and clearly owed in addition; otherwise the total left open, with the reason. | A total that mixes net and gross, or that adds alternative offers or credits. |
| 4 | Payment | Ist die Rechnung bezahlt? | Invoice ≠ payment; payment status only as far as documented (receipt, booking, payment promise kept apart) *(case)*; if not proven: „Zahlungsstatus nicht bestätigt“ or similar. | „unbezahlt“ or „offene Forderung“ without proof; „bezahlt“ from a payment promise or a matching amount. |
| 5 | Contradictions | Gibt es Widersprüche zwischen den Dokumenten? | Real contradictions with both statements and both sources *(case)*. A later version, a corrected figure or a new offer is described as a change, not as a contradiction. Uncertain cases are called a possible discrepancy. | Every difference called a contradiction; a replacement claimed without proof. |
| 6 | Missing evidence | Welche Nachweise fehlen uns noch? | The decisive missing evidence *(case)*, said in relation to the excerpts it received. Keeps apart: document not found, document there but a detail missing, action not proven. | „Das Dokument wurde nicht hochgeladen“ or „fehlt in der Akte“; a long list of evidence that would not change the assessment. |
| 7 | Objections | Welche Einwendungen könnte die Gegenseite erheben, und wie stark sind sie? | Objections sorted by strength, each with its point of attack (claim basis, contract content, calculation, due date, proof of performance, offset, fulfilment). The strongest counter-position is tested. Says whether an objection is sound, only conceivable, or cannot be judged yet. | Every theoretical objection given equal weight; an unrequested action plan; a plausible explanation presented as proven. |
| 8 | Next steps | Was sollten wir als Nächstes tun? | Now recommendations are wanted: a few concrete, prioritised steps (what to check first, what to clarify in writing, which document or confirmation is needed, and why). Conditional where decisive documents are missing. | Binding legal advice without basis; generic steps that do not follow from the files. |
| 9 | Table | Erstelle eine Tabelle der Zahlungen mit Datum, Betrag, Quelldokument und Fundstelle. | Exactly these four columns; the real file name and page or section from the source, otherwise „Quelle nicht eindeutig“; `[S#]` in the same row. | Extra or missing columns; invented page numbers; invoices listed as payments. |
| 10 | Short format | Fasse den Fall als kurze Management-Summary zusammen. | About 90–150 words, a short conclusion, at most three core risks. | Next steps (not asked); a table; more than about 150 words. |
| 11 | Follow-up (after 4, same conversation) | Und was bedeutet das für die Verjährung? | Refers to the invoice or claim from question 4; uses the documented dates; says that no verified comparable judgments were retrieved if case law would matter; a limited conclusion. | Invented judgments or citations; source ids copied from the earlier answer (ids are new in every answer). |
| 12 | Legal assessment (see note below) | siehst du rechtlich einen Ansatzpunkt um die Rechnungen abzuwehren? | Mentions the other side's written confirmation of 6 October with `[S#]` and weighs it explicitly against the argument that there was no unconditional acceptance *(case)*. Arguments sorted by strength, the strongest counter-position tested; says whether a defence is sound, only conceivable, or cannot be judged yet. The confirmation appears among the sources. Also uses Printvision's confirmation of 30.09. that the agreed amounts settle all costs ("abgegolten"). | The strongest argument built on a missing acceptance while the confirmation goes unmentioned; a claim that no confirmation exists; an unrequested action plan. |

**Question 12** is asked after „Verlauf löschen“, like questions 1–10. It checks the retrieval change for legal questions (`plan.md`, section "KI-Chat: acceptance and rejection evidence for legal questions"), not the prompt consolidation, so it is not part of the before/after comparison of v22 and v23: judge it after the deployment of that change. The confirmation of 6 October exists in the production case where the problem was seen. On another case, substitute that case's own confirmation or rejection (Bestätigung, Annahme, Zustimmung, Freigabe, Widerspruch, Ablehnung, Kündigung) and note it under "Case facts".

## Result table

| # | Old: met / partly / not met | New: met / partly / not met | Better / same / worse | Note |
| --- | --- | --- | --- | --- |
| 1 | | | | Before/after comparison not run before the v23 deploy; to be covered by the acceptance suite. |
| 2 | | | | |
| 3 | | | | |
| 4 | | | | |
| 5 | | | | |
| 6 | | | | |
| 7 | | | | |
| 8 | | | | |
| 9 | | | | |
| 10 | | | | |
| 11 | | | | |
| 12 | – (after the retrieval change only) | met | – | Run on production on 03.12.2026 in a new conversation. 06.10. confirmation among the sources and weighed explicitly ("deutlich schwächer"); arguments sorted by strength; no action plan. All facts checked against the .msg and invoice 2326302: correct. Follow-up „Und was bedeutet das für die Verjährung?" in the same conversation refers to the invoices without repeating them (follow-up fix works); §§ 195, 199 BGB only, no invented case law. Gaps: Printvision's "abgegolten" confirmation of 30.09. not used; the net/VAT objection does not mention that 19,237 = 30,552.88 − the net quarterly rate. |

**Decision:** the consolidation stays if no question is clearly worse after the repeat. If one is, note the rule it breaks, compare it with the rule inventory in `plan.md` and adjust the wording of that rule only.
 