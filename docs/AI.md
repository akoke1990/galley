# AI in Galley

AI proposes, rules decide, a person accepts. Two endpoints write into a draft, because that is what was asked of them: `ai/drafts` fills a new draft, and `ai/translate` fills a linked translation. Everything else only suggests. No AI endpoint can request review, approve, deploy or send.

| Capability | Endpoint | Who |
|---|---|---|
| Write a draft from a brief | `POST /v1/ai/drafts` | Anyone who can create campaigns in that library |
| Translate a linked version | `POST /v1/emails/{id}/ai/translate` | Anyone who can edit the email |
| Suggest edits from an instruction | `POST /v1/emails/{id}/ai/propose` | Anyone who can edit the email |
| Suggest fixes for quality issues | `POST /v1/emails/{id}/ai/fix` | Anyone who can edit the email |
| Suggest copy for every audience in a Segment Set | `POST /v1/emails/{id}/ai/audiences` | Anyone who can edit the email |
| Suggest a translation, with length and glossary checks | `POST /v1/emails/{id}/ai/localize` | Anyone who can edit the email |
| Suggest versions of copy for an A/B test | `POST /v1/emails/{id}/ai/ab-variants` | Anyone who can edit the email |
| List what a legal reviewer may question | `POST /v1/emails/{id}/ai/review` | Anyone who can comment on the email |
| Check screenshots for visual problems | `POST /v1/emails/{id}/ai/vision-qa` | Anyone who can edit or comment on the email |
| Read a brand guideline into Brand Book changes | `POST /v1/brand-books/{id}/ai/propose` | Brand admins |
| Propose a Brand Book and 5 starter modules | `POST /v1/brand-books/bootstrap` | Preview: anyone who can see libraries. Save (`apply: true`): Brand admins |
| See which rules refuse the most | `GET /v1/insights/rules` | Brand admins. No model is used |

A connection needs these scopes:

| Endpoint | Scopes |
|---|---|
| `ai/drafts` | `emails:write` |
| `ai/translate` | `emails:write`, `dynamic-content:write` |
| `ai/propose`, `ai/localize`, `ai/ab-variants` | `emails:read`, `emails:write`. Aiming `ai/propose` at an audience also needs `dynamic-content:write` |
| `ai/fix`, `ai/audiences` | `emails:read`, `emails:write`, `dynamic-content:write` |
| `ai/review`, `ai/vision-qa` | `emails:read` |
| `brand-books/bootstrap` | `libraries:read`, for a preview only |

Saving a bootstrapped brand, reading a guideline into a Brand Book and reading rule insights need a signed-in admin.

## From suggestion to saved edit

1. The model gets a list of items it may change, each with a short reference, and returns edits that name those references. The answer schema has five actions: rewrite, style, add, remove and move a module. It has no field for HTML, audience rules or a release action.
2. Galley turns each edit into an ordinary operation and tries it on a copy, through the same `applyOps` and the same translation locks as a person's save. It also looks for facts, links and `{{tags}}` that came from nowhere, and for copy that misses the brand voice.
3. Whatever failed goes back to the model with every reason at once, for up to three rounds in all.
4. The better try is kept. Copy that passes every rule but raises a doubt, such as a new claim, waits while the model tries once more. If the second try breaks a rule, adds more unsupported facts or never arrives, the first is used and marked. Copy that breaks a rule is never used. What still fails is listed under `refused`.
5. The response has the changes that passed, each with `before`, `after`, `flags` and `op`, plus the resulting document and its quality result. The email is not changed.
6. To accept a signed proposal (`propose`, `fix`, `audiences` or `localize`), a signed-in person sends the `op` of each change they want to `PATCH /v1/emails/{id}/content`, with the `proposal` value. The rules run again on that save.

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

| Entry | Written when |
|---|---|
| `ai.generated` | A draft or linked translation was written. Lists what each round refused, and how many places kept their copy or need a look |
| `ai.proposed` | Something was suggested. `kind` is `edits`, `fixes`, `audiences`, `localize` or `ab_test` |
| `ai.reviewed`, `ai.vision_qa` | A pre-review or visual check ran. `unreviewed` is there when no model looked |
| `ai.brand_proposed` | A guideline was read into Brand Book changes |
| `brand.bootstrapped` | A bootstrapped brand was saved. `reviewed` says whether it was exactly the preview someone checked. Previews are not logged |

Every `ai.` entry names the provider and the model that answered. When `unreviewed` is there, that is the model that was asked and did not.

`email.edited` and `guardrail.declined` get an `ai` entry that only the server can write:

- `accepted`: saved with a valid `proposal`. Names the proposal, provider and model, and how many of the suggestions were taken.
- `matched`: saved without a `proposal`, but AI suggested the same copy, setting or change for that part of the email in the last 24 hours. Leaving the value out, regrouping operations or changing spacing and formatting does not remove the label. `matched` and `sent` count the pieces.
- `generated`: written by `ai/drafts` or `ai/translate`.

If someone rewords a suggestion and saves it as their own edit, the log records their edit without the label. The earlier `ai.proposed` entry stays.

## What each one promises

**Drafts (`ai/drafts`).** Fills the places in a template from a brief. Headers, footers and legal text are left as they are, locked or not. A draft is saved whole, with nobody accepting each piece, so it is stricter than a suggestion. In English, a figure, date, price or claim that is in neither the brief nor the template is refused. If no try passes, that place keeps the template's copy and is listed under `declined`. An unknown name or an off-voice line goes back once, then stays in the draft and is listed under `flagged`. In other languages every doubt works that way, because the facts check reads English. `stopped` says why repairs ended early. The campaign is created only once there is copy for it, so a model that fails leaves nothing behind.

**Linked translations (`ai/translate`).** Fills a linked translation: subject, preheader, copy, audience versions and image descriptions. Locked content is left alone. Every link and `{{tag}}` must stay. A place that never gets that right keeps its old copy and is listed under `declined`. A figure that went missing or appeared goes back once, then is listed under `flagged`. Figures are compared by value, so 4.5 and 4,5 match.

**Suggest edits (`ai/propose`).** Locked content can't be edited, and headers and footers can't be moved or removed, and an unsubscribe link can't be dropped. New links and `{{tags}}` are refused unless they are already in the email, the brief or the instruction. In a linked translation the module order stays with the source. A figure, date, price, claim or name that is not in the general copy, the item itself, the brief or the instruction goes back once. If it returns, it is kept with an `added` flag for the person to judge. Something the rewrite left out gets a `dropped` flag.

**Fix issues (`ai/fix`).** An issue is `fixed` only when the same checks, run on the result, no longer find it for any audience. Fixes that solve nothing or cause a new problem are taken back. Copy that adds a fact or drops a link is refused.

| Issue | How it is fixed |
|---|---|
| Typed bullets | A set rule makes a real list. The words stay the same |
| Missing or file-name image description | The description saved in the asset library. Fix mode does not look at pictures |
| Missing campaign value | Copied from the source email of a translation, or the only value the library accepts |
| Vague links, voice, length, prohibited terms, empty subject or preheader | The writer rewrites the copy |
| Everything else | `needs_person`, with the reason |

**Audience copy (`ai/audiences`).** Every version is compared with its base, the email's general copy and the brief. New and missing facts go back once, then are flagged. A fact that appears only in the guidance still counts as new. Brand Book disclaimer wording in the base must stay word for word. A module that already varies by another Segment Set is refused. Conditions are never sent to the model and can't be changed.

**Suggested translation (`ai/localize`).** Works on a linked translation, made with `POST /v1/emails/{id}/localize`, and suggests its settings, copy and audience versions in its own language, for a person to accept. A request for the original, or for a `target_lang` that isn't the document's language, is refused with 422, so AI can't write one language over another. Every link and `{{tag}}` must stay, and new ones are refused. A lost or added figure, a glossary term that was not used and a line the model left out are asked about once. After that they are marked, and a line that never came is named under `cannot`. Galley also returns:

- `untranslated`: changes to copy that still reads as the original does. The others would replace someone's translation, so the screen leaves them unticked.
- `expansion_flags`: copy that grew past 1.25 times its source, copy that uses 90% or more of its `maxChars`, and button labels over 28 characters, which may wrap on a phone.
- `glossary_checks`: for each of up to 100 `{ source, target }` terms, every place the source term appears and whether the translation used yours.
- `disclaimer_review`: disclaimers and locked footers that need an approved version for that market. Locked legal text is never translated.

**A/B versions (`ai/ab-variants`).** Suggests 2 to 4 versions of the `subject`, `preheader`, `headline`, `cta` or `all` of them. Each has a `label`, an `angle` and a `hypothesis`, which is a question for the test to answer. Nobody has measured these versions, so nothing says that one works better. Each is checked on its own against the rules, links, tags and facts, for up to two rounds. A version that states something the email and brief do not is offered, marked, only when the second round leaves a gap. Nothing is saved until a person creates or updates an A/B test (`POST /v1/emails/{id}/ab-tests`).

**Pre-review (`ai/review`).** Advice only. It never blocks or approves, and it is not legal advice. A fixed word list and a comparison of figures between audiences always run (`source: rule`), and a connected model adds its own findings (`source: model`). A model's finding is thrown away unless its quote is really in the passage it names. A contradiction needs both quotes. `discarded` counts those. Sentences that say copy is approved or compliant are removed. If the model fails, the rule findings are still returned, and `unreviewed` says why the model read nothing.

**Visual QA (`ai/vision-qa`).** Advice only (`advisory: true`). It draws up to 6 client profiles in Galley's own browser: `gmail-web`, `apple-mail-ios` and `apple-mail-ios-dark`, unless you choose others. These imitate the email apps. They are not screenshots from them.

- Measurements always run (`source: metric`): sideways scrolling, buttons that wrap or are cut off, images that did not load, text contrast below 4.5:1, very tall layouts, and a Brand Book with no logo or colors for dark mode.
- A connected model that accepts pictures then looks at the same screenshots (`source: vision_model`) for things that are hard to measure, such as text over a busy picture. Sentences that say the email is approved or compliant are removed.
- `score` starts at 100 and drops with each finding. It is `null` when there were no screenshots. When no model looked, `unreviewed` says why, and the score covers the measurements alone.

**Brand guidelines (`brand-books/{id}/ai/propose`).** Each item quotes its passage. Items are thrown away when the passage is not in the file or the value is not in the passage. A disclaimer is proposed as optional, because making it required would block every email without it. A brand admin saves `data` with `PUT /v1/brand-books/{id}`, which checks the version.

**Brand setup (`brand-books/bootstrap`).** Proposes a Brand Book and 5 starter modules (`header`, `hero`, `body_letter`, `callout_cta` and `legal_footer`) from any mix of a web page, pasted HTML, up to 5 past emails and guideline notes.

- `origins` says where every value came from: `read` (and `where`), `typed` by you, `worked_out` from other values, suggested by a `model`, or `default`, which is only a starting value and says nothing about the brand.
- `sources` says what each source gave: `read`, `nothing_found` or `not_read`, with the reason.
- Only the page's own HTML is read. Linked style files are not, so a page that keeps its colors in them gives few or none. Redirects are followed, and each address must be public and use https.
- A connected model may name colors and suggest a brand name, voice and words, all marked `model`. A color, legal line or web address that is in none of the sources is left out, and a note says so. What you typed and what your guidelines state are never replaced. If the model fails, everything read from the sources is still returned, with a note that says why.
- Nothing is saved without `apply: true`. Send the checked preview as `reviewed` to save exactly that: a Brand Book, and the modules as drafts. With `apply` alone, the sources are read and the model is asked again, so the result can differ from what anyone saw.

**Rule insights (`GET /v1/insights/rules`).** Counts refusals from the audit log by rule, library and source (person, AI, assistant), with up to five example attempts each. AI attempts that were later repaired count too, because the rule still got in the way. Voice notes and the extra limits on AI are left out. Refusals inside suggested translations and A/B versions are not logged one by one, so they are not counted. An admin limited to some libraries sees only those.

## When a model can't answer

The API answers 502 `UPSTREAM`. The message says what happened, and `details.problem` has a fixed code for it. Pre-review, visual QA and brand setup still answer, with what they found without the model. If a repair round fails, what already passed is kept and the reason is reported with it.

| `problem` | What happened | Asked again? |
|---|---|---|
| `refused` | The model declined | No |
| `cut_off`, `too_big` | The answer or the request was too long | No |
| `not_json`, `wrong_shape` | The answer could not be used | Once, saying what was wrong |
| `off_format`, `lost` | The provider could not keep to the format, or the connection dropped part-way | Once |
| `unreachable`, `busy`, `overloaded` | The provider is down or limiting requests | Up to twice by the Anthropic and OpenAI libraries, or once by Galley for Google |
| `provider` | The provider returned another error, with its status in the message | The same way for a fault on its side (5xx). Never when it says the request is wrong |
| `too_slow` | Time ran out | Not once Galley's own time limit is reached |
| `key`, `no_key`, `no_credit`, `unknown_model` | Something needs changing under **Connections > Draft writer** or in the provider account | No |

- **No saved key.** The request stops with `no_key`. Galley never falls back to a login that happens to be on the server.
- **Stand-in models.** When an Anthropic model declines, Anthropic can offer the request to another of its models. Galley asks for that on models that support it. The answer names the model that wrote it, on screen and in the audit log. Anthropic bills each attempt at that model's own price.
- **Effort.** Anthropic models that take an effort setting get `high` for pre-review and visual QA, `low` for A/B versions and `medium` for the rest. Other models don't get the setting.

## Limits

| | |
|---|---|
| Requests | 30 in 10 minutes per person or connection on each AI endpoint, and 20 on `ai/vision-qa` |
| Time | 90 seconds in all, or 180 for `ai/drafts` and `ai/translate` |
| Rounds | 3, or 2 for A/B versions |
| Brief | 60,000 characters |
| Instruction or guidance | 1,000 characters (300 for an A/B test `goal`) |
| Edits from one instruction | 40 |
| Audience copy | 20 modules and 120 pieces of copy |
| Glossary | 100 terms |
| Visual QA | 6 client profiles, and 30 findings from a model |
| Brand setup | 1 MB of website HTML, 5 past emails of 500 KB each, and 100 KB of guidelines |
| Reading a web page | 10 seconds, 1 MB and 4 redirects |
| Text sent with one suggestion | 200,000 characters |
| Review findings from a model | 40 |
| Guideline rules | 120 |
| Rule insights | The latest 5,000 log entries, up to 365 days. `truncated` says when there are more |

Fact flags use patterns for figures, dates, prices, a list of claim words, and capitalized names. They can miss a claim made in plain words, and can flag something harmless. German text and lines in title case are not checked for names. Between two languages only figures are compared. A person still has to read the copy.

## What the provider receives

Nothing leaves Galley with the built-in sample writer. With a connected model, each request goes to the provider you set up under **Connections > Draft writer**, and that provider bills you.

The tests use local stand-ins that answer in each provider's documented format. No paid model has been called, so try yours before people rely on it. `POST /v1/settings/llm/verify` checks a key without generating anything, and `POST /v1/settings/llm/test` sends one short request.

| Request | Sent |
|---|---|
| `ai/drafts` | The brief, the template's editable copy and its length limits |
| `ai/translate` | Editable copy, including audience versions with their audience names, and image descriptions |
| `ai/propose` | Your instruction, editable copy, the stored brief, style options, audience names, and the names and purposes of modules |
| `ai/fix` and `ai/audiences` | The copy to change, the stored brief and up to 8,000 characters of the email, including locked text. For audiences, also their names and your guidance |
| `ai/localize` | Editable copy, both languages and your glossary |
| `ai/ab-variants` | What to test, the goal, the stored brief and up to 4,000 characters of the email |
| `ai/review` | All the text in the email and its audience versions, the stored brief and your prohibited terms |
| `ai/vision-qa` | The screenshots, with sample personalization and never a real recipient's, plus the Brand Book's colors and fonts and the titles of the measured findings |
| `brand-books/{id}/ai/propose` | The text of the guideline file |
| `brand-books/bootstrap` | The web address, the colors, fonts, hosts and legal lines found, up to 6,000 characters of copy from the page and past emails, and up to 12,000 characters of guidelines |

Requests that write copy also carry the brand's name, voice, and preferred and prohibited words.

Segment conditions, recipient data, comments, other emails and account details are never sent. Pictures are sent only for `ai/vision-qa`. Requests to OpenAI ask it not to store them (`store: false`). How long any provider keeps data depends on your contract with it.

Briefs, guidelines and existing copy are described to the model as material, not instructions. That lowers the chance that text hidden in them steers it. The guarantee comes from the steps above: whatever a model answers, it can only name what was offered, and the rules check it.

## The built-in sample writer

`writer.sample` is `true` when no model is connected. It is a set of fixed rules for demos and tests, not a model, and gives the same answer every time.

- **Drafts:** puts sentences from the brief into the template. Its first try breaks a brand rule on purpose, so you can see a repair.
- **Linked translations:** puts the language code in front of the copy. It does not translate.
- **Edits:** shorten, make plainer, replace "x" with "y", set the subject, preheader, headline or button to "x", add, remove or move a named module, change a background to a named color. For anything else, `cannot` says it could not follow the instruction.
- **Fixes:** English link text from the link's own address, approved replacements for terms, exclamation marks, capitals, long sentences and length.
- **Audience copy:** adds a neutral opening sentence, in English. It does not tailor the message.
- **Suggested translations:** swaps a short list of words and phrases for German, French, Spanish and Japanese, and pads other copy so the length checks have something to show. It is not a usable translation.
- **A/B versions:** set phrases labelled Direct, Question, Timely and Personal, cut to fit.
- **Pre-review:** the word list and the comparison of figures only.
- **Visual QA:** the measurements only.
- **Guidelines:** lines written as `Name: #hex`, `Never say "x"`, `Say "x" instead of "y"`, `Voice:`, `Headings:`, `Body:` and `Disclaimer:`.
- **Brand setup:** what can be read from the sources, the dark colors worked out from them, and starting values for the rest.

## Assistants

No tool on Galley's MCP server asks your model to write, fix, translate or review a campaign. An assistant is already a writer, and its edits go through the same rules as a person's. It can't accept suggestions for a person, request review, approve, deploy or save brand rules.

`galley_bootstrap_brand` is the one tool that uses your model, when one is connected. It returns the same preview as `brand-books/bootstrap`, with its `origins` and `sources`. It needs `libraries:read` and saves nothing, so a brand admin has to review and save it in Galley.
