"""The fixed questions of the Intelligence Test and the grading of their answers.

Every question has one short answer that a program can check, so no model judges another model. The
questions are the same in every run: only then can today's result be compared with earlier ones. Changing
a question or an expected answer changes what a score means, so ``SUITE_VERSION`` must change with it;
results of different versions are never pooled.
"""

from __future__ import annotations

import re
from dataclasses import dataclass

SUITE_VERSION = 1

CATEGORIES = ("Calculation", "Counting", "Logic", "Code tracing", "State tracking", "Planning")

_RULES = (
    "Work this out yourself, step by step. Do not use any tools, do not run code and do not read files. "
    "End your reply with one last line in exactly this form, with nothing after it:\nANSWER: <{form}>"
)


@dataclass(frozen=True, slots=True)
class Question:
    id: str
    title: str
    category: str
    body: str
    form: str  # what the reply has to give, named in the prompt
    expected: str  # normalised, see ``normalise``

    @property
    def prompt(self) -> str:
        return f"{self.body}\n\n{_RULES.format(form=self.form)}"


QUESTIONS: tuple[Question, ...] = (
    Question(
        id="modular-power",
        title="Modular power",
        category="Calculation",
        body="Compute 48371 to the power of 2027, modulo 9973.",
        form="the number",
        expected="6523",
    ),
    Question(
        id="base-conversion",
        title="Base conversion",
        category="Calculation",
        body="Write the decimal number 918273645546 in base 7.",
        form="the base-7 digits",
        expected="123225451126035",
    ),
    Question(
        id="letter-count",
        title="Letter count",
        category="Counting",
        body=(
            "How many times does the letter r occur in this string?\n\n"
            "uvmmmrucermnesserurcnmewnvvrreuecmmmrrmecrerrmvrrrcrerucserverwrremmrcwnwrrrcsrvwruercrscsrnuerrcvwrrrcnrr"
            "mrscrwcrnmumrnnnrrmsewrrwceurrcrwueuucmrrcrrrnrrsremsrwnrswuccew"
        ),
        form="the number",
        expected="57",
    ),
    Question(
        id="number-count",
        title="Numbers with conditions",
        category="Counting",
        body=(
            "How many whole numbers from 1 to 1000, both included, are divisible by exactly one of 6, 8 and 10 "
            "and have a digit sum that leaves remainder 1 when divided by 4?"
        ),
        form="the number",
        expected="55",
    ),
    Question(
        id="queue-order",
        title="Queue order",
        category="Logic",
        body=(
            "Ana, Ben, Cleo, Dev, Eva, Finn and Gus stand in one queue. Position 1 is the front.\n"
            "- Dev is somewhere ahead of Ana.\n"
            "- Exactly two people stand between Ben and Eva.\n"
            "- Cleo is directly behind Gus.\n"
            "- Finn is neither first nor last.\n"
            "- Ana is directly next to Finn.\n"
            "- Eva is somewhere ahead of Gus.\n"
            "- Dev is not first.\n"
            "Find the order of the queue from front to back."
        ),
        form="the seven initials from front to back, without spaces",
        expected="EGCBDFA",
    ),
    Question(
        id="knights-knaves",
        title="Knights and knaves",
        category="Logic",
        body=(
            "Each of A, B, C, D, E, F, G, H, J and K is either a knight, who always tells the truth, or a knave, "
            "who always lies.\n"
            "A says: B and K are different kinds.\n"
            "B says: E and A are different kinds.\n"
            "C says: D and G are the same kind.\n"
            "D says: B and G are different kinds.\n"
            "E says: G is a knave or F is a knight.\n"
            "F says: E is a knave or G is a knight.\n"
            "G says: D and F are different kinds.\n"
            "H says: Exactly 6 of the ten of us are knaves.\n"
            "J says: Both G and D are knaves.\n"
            "K says: Both H and G are knaves.\n"
            '"Or" is inclusive. Who are the knaves?'
        ),
        form="the letters of all knaves in alphabetical order, without spaces",
        expected="BDFGH",
    ),
    Question(
        id="code-loop",
        title="Loop with branches",
        category="Code tracing",
        body=(
            "What does this Python 3 program print?\n\n"
            "a, b, total = 7, 11, 0\n"
            "for i in range(1, 41):\n"
            "    a, b = b, (a * 3 + b + i) % 97\n"
            "    if b % 2 == 0:\n"
            "        total += b\n"
            "    elif b % 3 == 0:\n"
            "        total -= a\n"
            "    else:\n"
            "        total += i\n"
            "print(total)"
        ),
        form="the printed number",
        expected="727",
    ),
    Question(
        id="code-list",
        title="List rotation",
        category="Code tracing",
        body=(
            "What does this Python 3 program print?\n\n"
            "items = [9, 4, 7, 1, 8, 3, 6, 2, 5, 11, 14, 10, 13, 12]\n"
            "out = []\n"
            "while len(items) > 1:\n"
            "    k = items[0] % len(items)\n"
            "    items = items[k:] + items[:k]\n"
            "    out.append(items.pop())\n"
            "    if len(items) % 3 == 0:\n"
            "        items.reverse()\n"
            "print(*out, *items)"
        ),
        form="the printed numbers in order",
        expected="5310298412131117146",
    ),
    Question(
        id="cup-swaps",
        title="Cup swaps",
        category="State tracking",
        body=(
            "Ten cups stand in positions 1 to 10. From position 1 to 10 they hold the letters A B C D E F G H J K. "
            "Each step swaps the cups at two positions. Do these steps in order:\n"
            "4-7, 5-10, 2-9, 6-10, 4-5, 6-8, 7-9, 9-10, 5-7, 7-9, 2-5, 3-10, 1-6, 4-9, 1-10, 1-9, 2-10, 3-5, 3-6, "
            "1-9, 7-10, 2-5, 2-6, 1-8, 3-8, 7-9, 2-7, 1-2, 1-7, 1-3, 5-10, 3-9, 2-10, 1-9, 7-9, 2-3, 4-8, 6-9, "
            "6-8, 4-10\n"
            "Which letters are in positions 1 to 10 at the end?"
        ),
        form="the ten letters from position 1 to 10, without spaces",
        expected="JBHEFGCKDA",
    ),
    Question(
        id="rolling-die",
        title="Rolling die",
        category="State tracking",
        body=(
            "A normal die (opposite faces add up to 7) lies on a grid. The top face shows 1, the face towards "
            "north shows 2 and the face towards east shows 3. The die is rolled over its edge one square at a time "
            "in these directions (N north, S south, E east, W west):\n"
            "W W W E W N E S S S W E S E S S E E S E S W S S W E N W N S S E N S W W W W N W\n"
            "Which numbers are then on the top face, the north face and the east face?"
        ),
        form="the three digits top, north, east, without spaces",
        expected="415",
    ),
    Question(
        id="round-trip",
        title="Shortest round trip",
        category="Planning",
        body=(
            "These are the distances between eight towns in km:\n"
            "A-B 41, A-C 48, A-D 17, A-E 43, A-F 51, A-G 38, A-H 25, B-C 23, B-D 57, B-E 51, B-F 48, B-G 13, B-H 41, "
            "C-D 17, C-E 50, C-F 38, C-G 12, C-H 16, D-E 12, D-F 14, D-G 57, D-H 33, E-F 42, E-G 40, E-H 28, F-G 36, "
            "F-H 45, G-H 15\n"
            "A trip starts in A, visits every other town exactly once and returns to A. How long is the shortest "
            "such trip?"
        ),
        form="the length in km, number only",
        expected="182",
    ),
    Question(
        id="best-load",
        title="Best load",
        category="Planning",
        body=(
            "A bag carries at most 90 kg. Each item can be packed once or left out (weight, value):\n"
            "M 28 kg 11, N 24 kg 57, P 21 kg 49, Q 20 kg 63, R 6 kg 29, S 27 kg 48, T 13 kg 27, U 11 kg 62, "
            "V 10 kg 18, W 10 kg 38, X 18 kg 38, Y 11 kg 32\n"
            "What is the highest total value the bag can carry?"
        ),
        form="the total value, number only",
        expected="291",
    ),
)

_ANSWER = re.compile(r"ANSWER[\s*_`]*[:：](.*)", re.IGNORECASE)
_NOISE = re.compile(r"\\?boxed|\.(?!\d)|(?<=[A-Z])\s*-|[\s,*_`$'\"<>()\[\]{}\\]", re.IGNORECASE)


def normalise(value: str) -> str:
    """Ignore everything that is only notation: case, spaces, separators and markdown."""
    return _NOISE.sub("", value).upper()


def grade(question: Question, reply: str) -> str:
    """``correct``, ``wrong`` or ``no_answer`` (the reply does not have the requested last line)."""
    found = [value for value in map(normalise, _ANSWER.findall(reply)) if value]
    if not found:
        return "no_answer"
    return "correct" if found[-1] == question.expected else "wrong"
