# AI in Galley

AI proposes, rules decide, a person accepts. No AI endpoint changes an email, a Brand Book or a review, and none can request review, approve, deploy or send.

| Capability | Endpoint | Who |
|---|---|---|
| Suggest edits from an instruction | `POST /v1/emails/{id}/ai/propose` | Anyone who can edit the email |
| Suggest fixes for quality issues | `POST /v1/emails/{id}/ai/fix` | Anyone who can edit the email |
| Write copy for every audience in a Segment Set | `POST /v1/emails/{id}/ai/audiences` | Anyone who can edit the email |
| List what a legal reviewer may question | `POST /v1/emails/{id}/ai/review` | Anyone who can comment on the email |
| Read a brand guideline into Brand Book changes | `POST /v1/brand-books/{id}/ai/propose` | Brand admins |
| See which rules refuse the most | `GET /v1/insights/rules` | Brand admins. No model is used |

Connections need `emails:read` and `emails:write` for the first three, and `dynamic-content:write` for fixes, audience copy, or a target audience. They need `emails:read` for a review. The last two need a signed-in person.

## From suggestion to saved edit

1. The model gets a list of items it may change, each with a short reference, and returns edits that name those references. The answer schema has five actions: rewrite, style, add, remove and move a module. It has no field for HTML, audience rules or a release action.
2. Galley turns each edit into an ordinary operation and tries it on a copy, through the same `applyOps` and the same translation locks as a person's save. Refused copy goes back with the reasons, for up to three rounds. What still fails is listed under `refused`.
3. The response has the changes that passed, each with `before`, `after`, `flags` and `op`, plus the resulting document and its quality result. The email is not changed. The audit log records `ai.proposed`.
4. To accept, a signed-in person sends the `op` of each change they want to `PATCH /v1/emails/{id}/content`, with the `proposal` value. The rules run again on that save.

`proposal` is signed by the server. It is tied to one workspace, person, email, version and list of operations, and it expires after one hour.

| Accepting | Result |
|---|---|
| Some of the changes | Saved. A change with `requires` needs those changes too, or the request is refused with 422 |
| A changed, added or repeated operation | 422, nothing saved |
| A forged or altered `proposal` | 422 |
| After the hour | 409 `INVALID_STATE` |
| After any newer save, including an autosave or a second use | 409 `VERSION_CONFLICT` |
| As another person, or on another email | 403 |
| Through a connection | 403 `INSUFFICIENT_SCOPE` |

### What the audit log says

`email.edited` and `guardrail.declined` get an `ai` entry that only the server can write:

- `accepted`: saved with a valid `proposal`. Names the proposal, provider and model, and how many of the suggestions were taken.
- `matched`: saved without a `proposal`, but AI suggested the same copy, setting or change for that part of the email in the last 24 hours. Leaving the value out, regrouping operations or changing spacing and formatting does not remove the label. `matched` and `sent` count the pieces.
- `generated`: written by Generate copy.

If someone rewords a suggestion and saves it as their own edit, the log records their edit without the label. The earlier `ai.proposed` entry stays.

## What each one promises

**Suggest edits.** Locked content can't be edited, and headers and footers can't be moved or removed. New links and `{{tags}}` are refused unless they are already in the email, the brief or the instruction. In a linked translation the module order stays with the source. A figure, date, price or claim that is not in the general copy, the item itself, the brief or the instruction goes back once, and if it returns it is kept with an `added` flag for the person to judge. Something the rewrite left out gets a `dropped` flag.

**Fix issues.** An issue is `fixed` only when the same checks, run on the result, no longer find it for any audience. Fixes that solve nothing or cause a new problem are taken back. Copy that adds a fact or drops a link is refused.

| Issue | How it is fixed |
|---|---|
| Typed bullets | A set rule makes a real list. The words stay the same |
| Missing or file-name image description | The description saved in the asset library. AI can't see pictures |
| Missing campaign value | Copied from the source email of a translation, or the only value the library accepts |
| Vague links, voice, length, prohibited terms, empty subject or preheader | The writer rewrites the copy |
| Everything else | `needs_person`, with the reason |

**Audience copy.** Every version is compared with its base, the email's general copy and the brief. A fact that appears only in the guidance is still flagged. New and missing facts are flagged. Brand Book disclaimer wording in the base must stay word for word. A module that already varies by another Segment Set is refused. Conditions are never sent to the model and can't be changed.

**Pre-review.** Advice only. It never blocks or approves, and it is not legal advice. A fixed word list and a comparison of figures between audiences always run (`source: rule`), and a connected model adds its own findings (`source: model`). A model's finding is thrown away unless its quote is really in the passage it names. A contradiction needs both quotes. `discarded` counts those. Sentences that say copy is approved or compliant are removed.

**Brand guidelines.** Each item quotes its passage. Items are thrown away when the passage is not in the file or the value is not in the passage. A disclaimer is proposed as optional, because making it required would block every email without it. A brand admin saves `data` with `PUT /v1/brand-books/{id}`, which checks the version.

**Rule insights.** Counts refusals from the audit log by rule, library and source (person, AI, assistant), with up to five example attempts each. AI attempts that were later repaired count too, because the rule still got in the way. Voice notes and the extra limits on AI are left out. An admin limited to some libraries sees only those.

## Limits

| | |
|---|---|
| Requests | 30 in 10 minutes for each person or connection, on each AI endpoint |
| Time | 90 seconds in all. If a repair round runs out of time, what already passed is returned |
| Instruction or guidance | 1,000 characters |
| Edits in one answer | 40, with at most 3 rounds |
| Audience copy | 20 modules and 120 pieces of copy |
| Text sent in one request | 200,000 characters |
| Review findings from a model | 40 |
| Guideline rules | 120 |
| Rule insights | The latest 5,000 log entries, up to 365 days. `truncated` says when there are more |

Fact flags use patterns for figures, dates, prices, a list of claim words, and capitalized names. They can miss a claim made in plain words, and can flag something harmless. German text and lines in title case are not checked for names. A person still has to read the copy.

## What the provider receives

Nothing leaves Galley with the built-in sample writer. With a connected model, each request goes to the provider you set up in Settings:

| Request | Sent |
|---|---|
| All email requests | Your instruction, editable copy, the stored brief, module names, brand voice, preferred and prohibited words, segment names |
| Fixes and audience copy | Also up to 8,000 characters of the email, including locked text |
| Pre-review | All the text in the email and its audience versions, and the brief |
| Brand guidelines | The text of the file |

Segment conditions, recipient data, comments, other emails, accounts and keys are not sent. Pictures are not sent. How long a provider keeps data depends on your contract with it.

Briefs, guidelines and existing copy are sent as escaped JSON and described as material, not instructions. That lowers the chance that text hidden in them steers a model. The guarantee comes from the steps above: whatever a model answers, it can only name what was offered, and the rules check it.

## The built-in sample writer

`writer.sample` is `true` when no model is connected. It is a set of fixed rules for demos and tests, not a model, and gives the same answer every time.

- **Edits:** shorten, make plainer, replace "x" with "y", set the subject, preheader, headline or button to "x", add, remove or move a named module, change a background to a named color. For anything else, `cannot` says it could not follow the instruction.
- **Fixes:** English link text from the link's own address, approved replacements for terms, exclamation marks, capitals, long sentences and length.
- **Audience copy:** adds a neutral opening sentence, in English. It does not tailor the message.
- **Pre-review:** the word list and comparison only.
- **Guidelines:** lines written as `Name: #hex`, `Never say "x"`, `Say "x" instead of "y"`, `Voice:`, `Headings:`, `Body:` and `Disclaimer:`.

## Assistants

The MCP server has no AI tools. An assistant is already a writer, its edits go through the same rules, and it can't accept suggestions for a person.
