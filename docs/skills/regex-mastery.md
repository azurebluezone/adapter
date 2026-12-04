---
id: regex-mastery
name: Regex Mastery
description: Engine-agnostic regex craft — fixture-first contracts, strict classes, atomic groups, ReDoS audits, engine and parser decisions, and measured benchmarks. Use for extraction, validation and one-shot patterns.
---

# Regex Mastery

A regex is a specification with a test suite, not a clever string. The pattern
is accepted only when its accept/reject cases and its worst-case cost are both
known.

## 1. Contract before the pattern

Write the cases first; the regex is one implementation of them.

| input | expected | why this case exists |
|---|---|---|
| `user@example.com` | accept | ordinary valid address |
| `user@example` | reject | missing TLD |
| `""` | reject | empty input |
| `" user@x.io "` | reject | no implicit trimming |
| `"a@b.c" + "\n"` | reject | full-match, not prefix-match |
| `"a" * 100000` | reject | bounded time, no hang |

Cover at least one valid, one invalid, empty, boundary length, whitespace,
Unicode, a near-miss and a hostile long input. Turn each row into a test before
touching the pattern. A pattern without fixtures is `UNVERIFIED`.

## 2. Match scope is part of the contract

- Validation: full-match semantics (`fullmatch`, `FullMatch`, or explicit
  anchors with an absolute end such as `\Z`).
- Extraction: `search`/partial match, deliberately, anchored to a known prefix
  when possible.
- An unanchored search can attempt a match at every start position, turning a
  linear check into quadratic work on long text.

```python
import re

EMAIL = re.compile(r"[^@\s]+@[^@\s]+\.[a-z]{2,}", re.IGNORECASE)
assert EMAIL.fullmatch("user@example.com")
assert not EMAIL.fullmatch("user@example")
```

## 3. Ambiguity is the bug

Nested quantifiers and overlapping alternation give one character more than one
possible owner, so the engine explores every split when the overall match fails.

```text
Ambiguous:  ^(.*?,){11}P        # .*? can eat commas
Strict:     ^([^,\r\n]*,){11}P  # a field cannot contain a comma

Ambiguous:  (a+)+$              # nested repetition
Strict:     a+$                 # one quantifier
```

Rules:

1. No nested quantifiers over overlapping classes.
2. Replace `.` with an explicit class whenever "anything" is not required;
   `"[^"\n]*"` beats `".*?"`.
3. Make alternation branches disjoint, or order them with a proven prefix rule.
4. Exclude the delimiter from the inner token before reaching for a control
   mechanism.

## 4. Atomic groups and possessive quantifiers

An atomic group `(?>...)` discards backtracking positions created inside it; a
possessive quantifier (`*+`, `++`, `?+`, `{n,m}+`) does the same for a
repetition. Use them only when the matched text is provably disjoint from what
follows, and re-run the accept cases: atomicity can remove valid matches.

```text
Explosive:  (x+x+)+y
Atomic:     (?>(x+x+)+)y
Possessive: (x+x+)++y
```

Python supports both from 3.11. RE2-style engines do not need them because they
do not backtrack.

## 5. Backtracking cost model

Every `?`, `*`, `+`, `{n,m}` and `|` is a choice point. With `n` independent
binary choices the worst case is `2^n` paths; a Thompson NFA simulation tracks
the reachable state set and costs `O(mn)`. Catastrophic behaviour appears on the
**failing** input, not the happy path.

Scale the input (`n = 10, 15, 20, 25`) and time it. Exponential growth is a
red flag; linear growth with a large constant is a different problem.

## 6. ReDoS audit and containment

An "evil regex" is a repeated group containing a repetition or an overlapping
alternation: `(a+)+$`, `([a-zA-Z]+)*$`, `(a|aa)+$`, `(a|a?)+$`. OWASP documents
this as ReDoS: the attacker supplies a subject that forces exponential work.

1. Inventory every pattern that sees untrusted input, including routing, log
   parsing, WAF rules and user-configurable patterns.
2. Flag repeated groups with inner repetition or overlapping alternatives.
3. Probe with a long non-matching string: `"a" * 30 + "!"`, double the length,
   compare time.
4. For untrusted patterns prefer a text-directed engine (RE2, Go `regexp`, Rust
   `regex`) whose match time is linear in the input length.
5. If a backtracking engine is unavoidable, cap input length, set a match
   timeout (the PyPI `regex` module accepts `timeout=`), and abort rather than
   queue more work.
6. Treat user-supplied regex as code execution for CPU: do not accept it unless
   the engine is safe by construction.

## 7. Regex or parser

A regex denotes a regular language: a finite automaton with constant memory.
Nested or counted structure — balanced parentheses, `a^n b^n`, nested JSON,
HTML, SQL, source code — is context-free or beyond. Backreferences push the
problem further.

```text
Regular (regex is fine):   identifiers, dates, IP literals, log fields
Context-free (parser):     JSON objects, HTML trees, balanced parentheses
Harder (parser/engine):    a^n b^n, backreferences, arbitrary nesting depth
```

Use regex to lex tokens; use a parser to validate structure.

## 8. Precompile, escape, bound the cache

- Compile once at module load or service start; never inside the hot loop.
- Escape dynamic literals with `re.escape`; never concatenate untrusted text
  into a pattern.
- Bound any match cache: the key (input text) can be the memory problem.
- Measure compile time separately from match time.

## 9. Benchmark the failing input

```python
import re, time

PATTERN = re.compile(r"[^@\s]+@[^@\s]+\.[a-z]{2,}")

def probe(text: str) -> float:
    t0 = time.perf_counter()
    PATTERN.fullmatch(text)
    return (time.perf_counter() - t0) * 1000

for n in (10, 15, 20, 25):
    print(n, f"{probe('a' * n + '!'):.3f} ms")
```

Report the worst input, not the average. A pattern that takes 2 ms on valid data
and 40 s on a hostile line is a denial-of-service bug.

## Sources

- OWASP — Regular expression Denial of Service (ReDoS):
  https://owasp.org/www-community/attacks/Regular_expression_Denial_of_Service_-_ReDoS
- Google RE2 — README (linear-time guarantee, syntax limits):
  https://raw.githubusercontent.com/google/re2/main/README.md
- Russ Cox — Regular Expression Matching Can Be Simple And Fast:
  https://swtch.com/~rsc/regexp/regexp1.html
- Regular-Expressions.info — Catastrophic Backtracking:
  https://www.regular-expressions.info/catastrophic.html
- Regular-Expressions.info — Preventing ReDoS:
  https://www.regular-expressions.info/redos.html
- Regular-Expressions.info — Atomic Grouping:
  https://www.regular-expressions.info/atomic.html
- Wikipedia — Regular language:
  https://en.wikipedia.org/wiki/Regular_language
