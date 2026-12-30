# Interview Preparation File Formats

Every file must contain every required section for its kind, in the order given, with these
exact `##` heading prefixes. You may add extra `##` sections between required ones when a topic
needs them. Cover what the round needs, no padding: no section, answer or list has a minimum length.
If a required section matters little for a topic, still write it, in one sentence if that is enough.
Never omit it.

## Completion checklist

Every item is mandatory. `scripts/validate_prep.py` checks the structural items automatically
when Python 3 is available; otherwise check each one by hand for every file. No script checks the
accuracy and consistency items: review them yourself for every file.

Directory:

- [ ] One `00-<interview-slug>-brief.md` and 3 to 12 topic files named
      `NN-<interview-slug>-<topic-slug>.md`, numbered from 01 without gaps, each under 10 MiB,
      and no other files.

Brief:

- [ ] First line `# <Interview title>: Interview brief`.
- [ ] `##` sections in order: `The interview`, `What they will assess`, `Research summary`,
      `Preparation files`, `Preparation plan`, `Questions to ask them`, `Sources`.
- [ ] `Preparation files` is a numbered list with exactly one item per topic file.
- [ ] `Questions to ask them` is a numbered list.

Each topic file:

- [ ] First line `# <Interview title>: <Topic title>`, followed by a `**Kind:**` line naming one
      of `questions`, `concepts`, `stories`, `case`, or `cheatsheet`.
- [ ] Every required section for its kind, in order, each `##` heading ending with
      ` - <short topic name>`, and each with content that covers what the round needs, no padding.
- [ ] The kind-specific checks below.
- [ ] Every gap is written as `[confirm: <fact> | say: "<sentence>"]`. A "how did you" gap has the
      closest true fact and an "I would" approach in front of it. An opinion, lesson or example
      question has a direct answer from the user's material in front of it. A reason, motive or
      feeling gap has neither, only the holding line.
- [ ] No answer says that the user lacks experience or has not done something, unless the user or
      their material says so, and nothing the user would, could or might do is told as done.
- [ ] No paragraph or list block over 1,500 characters outside fenced code.

Brief and topic files:

- [ ] A Sources section with URLs, or the line `User-provided material` when the file relies
      only on what the user supplied, and every `[S#]` cited in the file listed there.

Accuracy and consistency, for each topic file:

- [ ] Every factual claim is correct for the field and current: definitions, APIs and their
      complexity, formulas, regulations, protocols, and company facts. Claims you could not
      verify are marked as such or removed.
- [ ] Every code sample, calculation, and worked example is recomputed or traced by hand and
      gives the stated result. Each number has one value across sections and files.
- [ ] Model answers, follow-ups, and walkthroughs agree with each other and with the concepts,
      cases, and cheat sheets they rely on; no file contradicts another.
- [ ] Answers and stories use only details the user supplied, and every `say` sentence states a
      supplied fact or is a holding line; each story's `Use for` matches the questions that
      point to it.
- [ ] A `case` with a technical design is internally consistent: every table, field, and status
      the API or flows use is defined in its data model, idempotency keys match the stored
      unique keys, and every uniqueness guarantee is enforceable in the chosen store.

Brief:

- [ ] Its file list, assessed areas, and points to memorise match the final topic files exactly.

## Write for live retrieval

ExtraBrain finds answers in the topic files with keyword search and usually gives its AI about three
passages of up to 1,200 characters for each question. The brief is not imported. So:

- End each `##` heading with ` - <short topic name>`, for example
  `## Q3. How do you handle a missed deadline? - Delivery stories`, so every chunk names its
  topic.
- Make each question its own `##` section, so a chunk holds a whole question and its answer.
- Open each section with one plain sentence that names the interview topic it belongs to. Keep
  paragraphs and lists under about 1,200 characters, separated by blank lines, and put the direct
  answer first, because a long passage is cut.
- Use the words an interviewer would say, plus concrete names, numbers, and examples. Generic
  advice is not useful in a live interview.
- Search counts how often each word appears. Name the company or role where a section needs it,
  but do not repeat it: a file that keeps saying it pushes better answers down.
- Write answers the user could say aloud: lead with the direct answer, then the support.

## Facts only the user knows

Never leave a bare `[confirm: ...]`: in the interview it gives the user nothing to say. Write each
unknown fact as one marker, on its own line after the answer:

```markdown
[confirm: notice period | say: "I'll check my contract and send you the exact notice period."]
```

- A `say` sentence is one of two things. Either it states a fact the user gave or a file cites, or
  it is an honest holding line, such as "I'd want to check that and come back to you" or "I'd like
  to give you a proper answer to that. Can we come back to it?". Anything else is an invented
  fact. The same goes for a promise in a model answer or a holding line: no time, date, price or action
  the user did not agree to.
- Reasons, motives, preferences, feelings, and other interviews are facts only the user knows. If the
  user did not state one, use a holding line, and leave it out of the answer around the marker too. A
  likely or flattering guess is still invented:
  - Why are you leaving? Not "I'm looking for bigger scope", unless the user wrote that.
  - Why us? Not "What draws me is your mission".
  - Are you interviewing elsewhere? Not "I'm talking to a few companies".
- A feeling, a denial, and a commitment are facts too. Not "I've enjoyed my time there", "I haven't
  seen your guidance", or "I'm happy with the advertised range", unless the user said so. For missing
  experience, a soft form is still a claim: not "that's not on my CV", "not yet", or "I haven't started
  one". Open with the closest true fact instead.
- A `say` sentence does not hint at an unknown fact either: not "the rota I was on" when nobody said
  there was one.
- It sounds natural aloud, is not an instruction to the user, and does not mention documents.
- The answer around the marker is complete without it. Never put a marker inside a sentence the user
  would speak, or in a table.
- For a "how did you" gap (a method, a design, a technical choice, how they communicated, mentored,
  or kept people aligned), put what the user can say until then in front of the marker: the closest
  true fact from their material and a general approach in first person that starts "I would". It
  says how they would do it, never that they did it, and never picks an example for them.
- An opinion, lesson or example question gets a direct answer from the user's material, with one
  specific example when the material has one. Tell what happened as fact. Say a view or lesson the user
  did not state as what they would do, never as "I learned" or "I believe". If a marker follows, it
  only adds the missing detail. For a resume that says shadow mode ran five weeks before a ledger
  switch:
  - What did you learn from that project? "I'd run the new ledger next to the old one again before
    switching. On the payouts ledger we did that for five weeks and switched with no downtime."
  - Tell me about a disagreement, or a mistake you made, with nothing in the material: no invented
    one and no "I haven't had one". Say how the user would handle one, such as "I would say so early,
    fix the impact first, then change the step that let it happen", then the marker. Never write
    advice on how to pick or tell an example: it is not something to say aloud.
- Reasons, motives and feelings get no closest fact and no general approach, as above: only the
  holding line.
- Keep the marker in the same section as the question, so one search result holds both.

## Interview brief

The plan for the user to read. Do not import it.

````markdown
# <Interview title>: Interview brief

## The interview
Company, role, level, round or rounds, format, duration, interviewers, date, and language, with
what is known versus assumed.

## What they will assess
The competencies, skills, and knowledge areas in priority order, each with the evidence for it
(job posting, reported process, role norms) and citations [S#].

## Research summary
What the company or organisation does, its current priorities, and facts worth mentioning in
answers. For a subject-only interview, the syllabus or standard the questions draw on.

## Preparation files
1. `01-<interview-slug>-<topic-slug>.md` (`<kind>`): one line on what it covers and why.

## Preparation plan
A schedule up to the interview date when known, otherwise by priority. For each file, the points
to memorise. Then the employer's AI rule with its citation, and how to use ExtraBrain: for a rehearsal
setup, in mock interviews only and closed before the real interview; otherwise, which profile is pinned.

## Questions to ask them
Numbered, specific questions for the interviewer, each with why it is a good one.

## Sources
Numbered URLs cited in this file as [S1], [S2], and so on, or `User-provided material`.
````

## Topic file header

Every topic file starts with:

```markdown
# <Interview title>: <Topic title>

**Kind:** <questions | concepts | stories | case | cheatsheet> · **Priority:** <High | Medium | Lower> · **Round:** <round>
```

Then the sections for its kind. Every kind starts with `Why it matters` and ends with `Sources`.

## Kind: questions

A bank of likely questions with full model answers.

````markdown
## Why it matters - <short>
Why this topic will come up in this interview, with citations [S#].

## Q1. <The question as an interviewer would ask it> - <short>
**What they are testing:** one sentence.
**Model answer:** the complete answer the user could give, in their voice and at their level.
**Follow-ups:** the likely follow-ups, each with a short answer.

## Q2. ... - <short>
(the questions the round is likely to ask, ordered from most to least likely)

## Common mistakes - <short>
The answers that lose points on this topic and what to say instead.

## Sources - <short>
````

Checks: every `Q<n>.` section contains `Model answer`.

## Kind: concepts

Knowledge notes for a subject the interview will probe.

````markdown
## Why it matters - <short>

## Core concepts - <short>
Each concept with a precise definition, how it works, and when it applies. Add more `##`
sections after this one for large sub-areas, each ending with ` - <short>`.

## Worked examples - <short>
Concrete examples worked through step by step: code, calculations, scenarios, or procedures, as the
field requires.

## Common mistakes - <short>

## Likely questions - <short>
The likely questions, numbered, each with a direct answer.

## Sources - <short>
````

Checks: numbered items in `Likely questions`.

## Kind: stories

Behavioral stories built only from the user's real experience. When a detail is unknown, never
invent it: write a gap as described in "Facts only the user knows".

````markdown
## Why it matters - <short>
The competencies or values this interviewer assesses, with citations [S#].

## Competency map - <short>
A table mapping each competency to the story that best evidences it.

## Story 1. <Short title> - <short>
**Situation:** ... **Task:** ... **Action:** what the user personally did, with specifics.
**Result:** measurable outcome. **Lesson:** what they would repeat or change.
**Use for:** the questions this story answers.

## Story 2. ... - <short>
(one section for each real story worth telling in this round; never stretch or split one to have more.
A likely question with no real story is not a story: never write an empty one. Give it its own
`## Q<n>.` section with `Model answer`, here or in a questions file, as "Facts only the user knows"
describes)

## Likely questions - <short>
The likely behavioral questions, numbered, each naming the story to use and the angle to stress.

## Sources - <short>
````

Checks: every `Story <n>.` section contains `Situation`, `Action`, and `Result`; a table in
`Competency map`; numbered items in `Likely questions`.

## Kind: case

A case or design problem with a complete model walkthrough: system or ML design, product sense,
consulting or market sizing, a clinical or legal scenario, a take-home presentation.

````markdown
## Why it matters - <short>

## Prompt - <short>
The case as the interviewer would state it.

## Clarifying questions - <short>
Questions to ask first and the assumption to make for each if unanswered.

## Approach - <short>
The framework or structure to follow and why it fits this case.

## Model answer - <short>
The full walkthrough with concrete content: numbers, designs, decisions, and their reasoning.
For a technical design include the API, data model, architecture, and scaling. Add more `##`
sections after this one for large parts of the answer.

## Trade-offs and alternatives - <short>

## Follow-ups - <short>
The likely follow-up questions, numbered, each with a direct answer.

## Timed walkthrough - <short>
At least three timed phases such as `0–5 min`, each with what to say and one thing to watch.

## Sources - <short>
````

Checks: numbered items in `Follow-ups`; at least three timed phases in
`Timed walkthrough`.

## Kind: cheatsheet

Dense quick-reference material to glance at during preparation or the interview.

````markdown
## Why it matters - <short>

## Quick reference - <short>
Facts, numbers, formulas, definitions, commands, or snippets, as tables or short lists. Add more
`##` sections after this one to group them.

## Likely questions - <short>
The likely questions, numbered, answered directly from the reference above.

## Sources - <short>
````

Checks: a table or list in `Quick reference`; numbered items in `Likely questions`.
