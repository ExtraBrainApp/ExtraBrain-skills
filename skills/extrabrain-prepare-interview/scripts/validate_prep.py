#!/usr/bin/env python3
"""Validate an interview prep directory before importing it into ExtraBrain.

Usage: python3 -I validate_prep.py <prep-directory>

Checks the interview brief and the topic files against the completion checklist in
references/file-formats.md. Keep the two in sync.
Prints every problem found and exits 1 if any required content is missing.
"""

import re
import sys
from pathlib import Path

BRIEF_SECTIONS = [
    "The interview",
    "What they will assess",
    "Research summary",
    "Preparation files",
    "Preparation plan",
    "Questions to ask them",
    "Sources",
]

# Required `##` heading prefixes per kind, in order. Extra sections may sit between them.
KIND_SECTIONS = {
    "questions": ["Why it matters", "Q1.", "Common mistakes", "Sources"],
    "concepts": ["Why it matters", "Core concepts", "Worked examples", "Common mistakes",
                 "Likely questions", "Sources"],
    "stories": ["Why it matters", "Competency map", "Story 1.", "Likely questions", "Sources"],
    "case": ["Why it matters", "Prompt", "Clarifying questions", "Approach", "Model answer",
             "Trade-offs and alternatives", "Follow-ups", "Timed walkthrough", "Sources"],
    "cheatsheet": ["Why it matters", "Quick reference", "Likely questions", "Sources"],
}

# Bold labels inside one question or story, used to find where the text of a label ends.
QUESTION_LABELS = ["What they are testing", "Model answer", "Follow-ups"]
STORY_LABELS = ["Situation", "Task", "Action", "Result", "Lesson", "Use for"]

MIN_TOPIC_FILES = 3
MAX_TOPIC_FILES = 12
MAX_BLOCK_CHARS = 1500
MAX_FILE_BYTES = 10 * 1024 * 1024


def split_sections(text):
    """Return [(heading, body)] for each `## ` heading."""
    parts = re.split(r"^## +(.+?)\s*$", text, flags=re.M)
    return [(parts[i].strip(), parts[i + 1]) for i in range(1, len(parts) - 1, 2)]


def section_body(sections, prefix):
    return next((body for title, body in sections if title.startswith(prefix)), "")


def numbered_items(body):
    return len(re.findall(r"^[ \t]*\d+\.[ \t]+\S", body, flags=re.M))


def label_text(body, label, labels):
    """Text after `**label:**` (or a heading or line with that label) up to the next of `labels`.

    None when the label is missing.
    """
    start = r"(?:\*\*|^[ \t]*(?:[-*][ \t]+|#+[ \t]+)?)"
    match = re.search(rf"{start}{label}s?\b(?:[^\n:*]*(?::\*\*|\*\*:?|:))?", body, flags=re.M)
    if not match:
        return None
    rest = body[match.end():]
    following = re.search(rf"{start}(?:{'|'.join(labels)})s?\b", rest, flags=re.M)
    return rest[:following.start()] if following else rest


def check_label(name, title, body, label, labels, errors):
    text = label_text(body, label, labels)
    if text is None:
        errors.append(f"{name}: '{title}' needs a {label}")
    elif not re.search(r"\w", text):
        errors.append(f"{name}: '{title}' has nothing after {label}")


def check_empty_sections(name, sections, errors):
    for heading, body in sections:
        if not body.strip():
            errors.append(f"{name}: section '{heading}' is empty")


def check_ordered_sections(name, sections, required, errors):
    titles = [title for title, _ in sections]
    position = -1
    for section in required:
        matches = [i for i, title in enumerate(titles) if title.startswith(section)]
        if not matches:
            errors.append(f"{name}: missing section '{section}'")
            continue
        if matches[0] < position:
            errors.append(f"{name}: section '{section}' is out of order")
        position = matches[0]
    if titles and not titles[-1].startswith("Sources"):
        errors.append(f"{name}: Sources must be the last section")


def listed_sources(sources):
    """Numbers of the sources listed as `[S1] ...`, `- [S1] ...`, `1. [S1] ...` or `1. ...`."""
    listed = set()
    for line in sources.splitlines():
        match = re.match(r"\s*(?:[-*]\s*|(\d+)\.\s+)?(?:\[S(\d+)\])?", line)
        number = match.group(2) or match.group(1)
        if number:
            listed.add(int(number))
    return listed


def cited_sources(text):
    """Numbers cited as `[S1]` or `[S1, S2]`.

    A bare `S3` (as in Amazon S3) and a Markdown link such as `[S3](https://...)` are not
    citations. Other forms such as `[S1-S3]` or `[S1; S2]` are not recognized at all.
    """
    groups = re.findall(r"\[(S\d+(?:\s*,\s*S\d+)*)\](?!\()", text)
    return {int(number) for group in groups for number in re.findall(r"\d+", group)}


def check_citations(name, text, errors):
    sources = section_body(split_sections(text), "Sources")
    if not re.search(r"https?://|User-provided material", sources):
        errors.append(f"{name}: Sources needs URLs or the line 'User-provided material'")
    body_text = text.replace(sources, "")
    for number in sorted(cited_sources(body_text) - listed_sources(sources)):
        errors.append(f"{name}: [S{number}] is cited but not listed in Sources")


def check_gaps(name, text, errors):
    """Every open gap needs a sentence the user can say aloud."""
    prose = re.sub(r"^[ \t]*(```|~~~).*?(?:^[ \t]*\1|\Z)", "", text, flags=re.M | re.S)
    # `[confirm]` in inline code or before a link target is not a gap; citations may nest in one.
    gaps = re.findall(r"\[confirm\s*:(?:[^\[\]]|\[[^\]]*\])*\]?|(?<!`)\[confirm\](?![(`])", prose,
                      flags=re.I)
    for gap in gaps:
        if not re.search(r"\|\s*say:\s*[\"\u201c][^\"\u201d]*\w[^\"\u201d]*[\"\u201d]\s*\]$", gap, flags=re.I):
            errors.append(f"{name}: gap '{gap[:60]}' needs a sentence to say aloud: "
                          "[confirm: <fact> | say: \"<sentence>\"]")


def check_blocks(name, text, errors):
    for block in re.split(r"\n\s*\n", text):
        if block.lstrip().startswith("```"):
            continue
        if len(block) > MAX_BLOCK_CHARS:
            errors.append(f"{name}: paragraph over {MAX_BLOCK_CHARS} chars starting "
                          f"'{block.strip()[:60]}...'; split it for retrieval")


def check_kind(name, kind, sections, errors):
    if kind == "questions":
        questions = [(t, b) for t, b in sections if re.match(r"Q\d+\.", t)]
        for title, body in questions:
            check_label(name, title, body, "Model answer", QUESTION_LABELS, errors)
    elif kind == "stories":
        stories = [(t, b) for t, b in sections if re.match(r"Story \d+\.", t)]
        for title, body in stories:
            for part in ("Situation", "Action", "Result"):
                check_label(name, title, body, part, STORY_LABELS, errors)
        if not re.search(r"^\|.*\|\s*$", section_body(sections, "Competency map"), flags=re.M):
            errors.append(f"{name}: Competency map needs a table")
    elif kind == "case":
        if not numbered_items(section_body(sections, "Follow-ups")):
            errors.append(f"{name}: Follow-ups needs numbered items")
        walkthrough = section_body(sections, "Timed walkthrough")
        if len(re.findall(r"\d+\s*[–-]\s*\d+", walkthrough)) < 3:
            errors.append(f"{name}: Timed walkthrough needs at least three timed phases")
    elif kind == "cheatsheet":
        reference = section_body(sections, "Quick reference")
        if not re.search(r"^[ \t]*(\|.*\||([-*]|\d+\.)[ \t]+\S)", reference, flags=re.M):
            errors.append(f"{name}: Quick reference needs a table or list")
    if kind in ("concepts", "stories", "cheatsheet"):
        if not numbered_items(section_body(sections, "Likely questions")):
            errors.append(f"{name}: Likely questions needs numbered items")


def check_topic(path, title, errors):
    name = path.name
    text = path.read_text(encoding="utf-8")
    first = text.splitlines()[0] if text else ""
    if not first.startswith(f"# {title}:"):
        errors.append(f"{name}: first line must be '# {title}: <Topic title>'")
    header = text.split("\n## ", 1)[0]
    match = re.search(r"^\*\*Kind:\*\*\s*`?(\w+)", header, flags=re.M)
    kind = match.group(1) if match else ""
    if kind not in KIND_SECTIONS:
        errors.append(f"{name}: needs a '**Kind:**' line naming one of "
                      f"{', '.join(KIND_SECTIONS)}")
    sections = split_sections(text)
    if kind in KIND_SECTIONS:
        check_ordered_sections(name, sections, KIND_SECTIONS[kind], errors)
        check_kind(name, kind, sections, errors)
    for heading, _ in sections:
        if not re.search(r"\s-\s\S", heading):
            errors.append(f"{name}: heading '{heading}' must end with ' - <short topic name>'")
    check_empty_sections(name, sections, errors)
    check_citations(name, text, errors)
    check_blocks(name, text, errors)
    check_gaps(name, text, errors)


def check_brief(path, topic_count, errors):
    name = path.name
    text = path.read_text(encoding="utf-8")
    first = text.splitlines()[0] if text else ""
    match = re.match(r"# (.+?): Interview brief\s*$", first)
    if not match:
        errors.append(f"{name}: first line must be '# <Interview title>: Interview brief'")
    sections = split_sections(text)
    check_ordered_sections(name, sections, BRIEF_SECTIONS, errors)
    check_empty_sections(name, sections, errors)
    listed = numbered_items(section_body(sections, "Preparation files"))
    if listed != topic_count:
        errors.append(f"{name}: Preparation files lists {listed} files, "
                      f"but there are {topic_count} topic files")
    if not numbered_items(section_body(sections, "Questions to ask them")):
        errors.append(f"{name}: Questions to ask them needs numbered items")
    check_citations(name, text, errors)
    check_blocks(name, text, errors)
    return match.group(1).strip() if match else ""


def main():
    # A Windows console or pipe may not use UTF-8; never crash on non-ASCII headings.
    sys.stdout.reconfigure(errors="backslashreplace")
    if len(sys.argv) != 2:
        print(__doc__.strip())
        return 2
    directory = Path(sys.argv[1])
    if not directory.is_dir():
        print(f"FAIL: {directory} is not a directory")
        return 1
    errors = []
    files = sorted(p for p in directory.iterdir() if p.is_file())
    briefs = [p for p in files if re.fullmatch(r"00-[a-z0-9-]+-brief\.md", p.name)]
    slug = briefs[0].name[3:-len("-brief.md")] if len(briefs) == 1 else ""
    topics = [p for p in files if re.fullmatch(r"(?!00)\d\d-[a-z0-9-]+\.md", p.name)]
    extra = [p.name for p in files if p not in briefs and p not in topics]

    if len(briefs) != 1:
        errors.append("expected exactly one 00-<interview-slug>-brief.md")
    if not MIN_TOPIC_FILES <= len(topics) <= MAX_TOPIC_FILES:
        errors.append(f"expected {MIN_TOPIC_FILES} to {MAX_TOPIC_FILES} topic files, "
                      f"found {len(topics)}")
    numbers = [int(p.name[:2]) for p in topics]
    if numbers != list(range(1, len(topics) + 1)):
        errors.append("topic files must be numbered 01, 02, ... without gaps or duplicates")
    if extra:
        errors.append(f"unexpected files: {', '.join(extra)}")
    for path in files:
        if path.stat().st_size > MAX_FILE_BYTES:
            errors.append(f"{path.name}: larger than 10 MiB")

    title = check_brief(briefs[0], len(topics), errors) if len(briefs) == 1 else ""
    for topic in topics:
        if slug and not topic.name[3:].startswith(f"{slug}-"):
            errors.append(f"{topic.name}: file name must start with NN-{slug}-")
        check_topic(topic, title, errors)

    if errors:
        print(f"FAIL: {len(errors)} problem(s)")
        for error in errors:
            print(f"- {error}")
        return 1
    print(f"OK: {title} brief and {len(topics)} topic files are complete")
    return 0


if __name__ == "__main__":
    sys.exit(main())
