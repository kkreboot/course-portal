#!/usr/bin/env python3
"""Builds the invented DEMO101 sample files in samples/ from samples/students_sample.csv.

Nothing here is real: names are random pairs, roll numbers follow a common Indian institute
*format* with serials no real batch uses, and every mark is drawn from a seeded generator,
so the same files come out every time. The roll list is the same invented class the seating
and attendance dashboard (github.com/kkreboot/course-attendance-dashboard) ships with.

    python3 scripts/make_samples.py        # needs openpyxl (pip install openpyxl)

Writes
    samples/class_register_sample.xlsx      English, Hindi and Combined tabs (Roll Number, C1, C2, ...)
    samples/grade_sheet_sample.xlsx         Grades tab: Roll No, Name, Quiz 1 (/10), ..., Total (/100)
    samples/staff_sample.csv                the Staff tab: Name, Email, Role
    samples/assignment_evaluators_sample.csv  for Admin › Mark queries › Assignment evaluators
    samples/classroom_seating_sample.csv    for Admin › Seating › Publish from a CSV
    samples/exam_seating_sample.csv         one exam's seats, same page
    samples/calendar_events_sample.txt      for Admin › Settings › Calendar events
    public/samples/students_sample.csv      the copy the Students page offers for download
"""
import csv
import random
import shutil
from datetime import date, timedelta
from pathlib import Path

from openpyxl import Workbook
from openpyxl.styles import Alignment, Font, PatternFill

ROOT = Path(__file__).resolve().parent.parent
S = ROOT / "samples"
rng = random.Random(1010)

students = list(csv.DictReader(open(S / "students_sample.csv", newline="", encoding="utf-8")))
BATCHES = ["English medium", "Hindi medium"]

# ── Class dates: Mon/Wed/Fri from 3 Aug 2026, 39 classes, no class in the mid-semester week. ──
dates, d = [], date(2026, 8, 3)
while len(dates) < 39:
    if d.weekday() in (0, 2, 4) and not (date(2026, 9, 14) <= d <= date(2026, 9, 19)):
        dates.append(d)
    d += timedelta(days=1)
HELD = 36                       # the last three columns are still to be held: blank for everyone

# Each student gets a habit: most attend nearly always, some drift, a few are often away.
def habit():
    x = rng.random()
    return 0.97 if x < 0.62 else 0.88 if x < 0.85 else 0.74 if x < 0.95 else 0.55

marks = {}
for s in students:
    p = habit()
    row = []
    for i in range(len(dates)):
        if i >= HELD:
            row.append("")
            continue
        r = rng.random()
        row.append("Y" if r < p else "L" if r < p + (1 - p) * 0.15 else "E" if r < p + (1 - p) * 0.22 else "N")
    marks[s["Roll"]] = row
# One late admission: the first five classes do not apply to them.
late = students[-1]["Roll"]
marks[late][:5] = ["N/A"] * 5

def pct(row):
    y = row.count("Y"); n = row.count("N") + row.count("L")
    return round(y / (y + n) * 100, 1) if y + n else ""

HEAD_FILL = PatternFill("solid", fgColor="0E2F5C")
WHITE = Font(bold=True, color="FFFFFF")

def register_tab(ws, title, rows, with_batch):
    ws.append(["DEMO101 Demo Course · Class register" + (" · " + title if title else "")])
    ws["A1"].font = Font(bold=True, size=13)
    lead = ["", "", "", ""] + ([""] if with_batch else [])
    ws.append(lead[:-1] + ["Date"] + [x.strftime("%d/%m") for x in dates])
    head = ["SR", "Roll Number", "Name"] + (["Batch"] if with_batch else []) + ["%"] + ["C%d" % (i + 1) for i in range(len(dates))]
    ws.append(head)
    for c in ws[3]:
        c.font = WHITE; c.fill = HEAD_FILL; c.alignment = Alignment(horizontal="center")
    for i, s in enumerate(rows, 1):
        row = marks[s["Roll"]]
        ws.append([i, s["Roll"], s["Name"]] + ([s["Batch"].replace(" medium", "")] if with_batch else []) + [pct(row)] + row)
    ws.freeze_panes = "E4" if not with_batch else "F4"
    ws.column_dimensions["B"].width = 13
    ws.column_dimensions["C"].width = 22

wb = Workbook()
wb.remove(wb.active)
for b in BATCHES:
    register_tab(wb.create_sheet(b.replace(" medium", "")), b, [s for s in students if s["Batch"] == b], False)
register_tab(wb.create_sheet("Combined"), "both batches", sorted(students, key=lambda s: s["Roll"]), True)
wb.save(S / "class_register_sample.xlsx")

# ── Grade sheet ──
COLS = [("Quiz 1 (/10)", 10), ("Quiz 2 (/10)", 10), ("Assignment 1 (/10)", 10), ("Assignment 2 (/10)", 10),
        ("Assignment 3 (/10)", 10), ("Minor (/25)", 25), ("Major (/45)", 45)]
wb = Workbook()
ws = wb.active
ws.title = "Grades"
ws.append(["S.No.", "Roll No", "Name", "Batch"] + [c for c, _ in COLS] + ["Total (/100)"])
for c in ws[1]:
    c.font = WHITE; c.fill = HEAD_FILL
for i, s in enumerate(students, 1):
    ability = min(0.98, max(0.25, rng.gauss(0.68, 0.14)))
    got = []
    for name, mx in COLS:
        if rng.random() < 0.015:
            got.append("AB")            # absent from that assessment: counts as 0
            continue
        v = min(mx, max(0, rng.gauss(ability * mx, mx * 0.12)))
        got.append(round(v * 2) / 2)
    num = [0 if g == "AB" else g for g in got]
    total = num[0] + num[1] + (num[2] + num[3] + num[4]) / 3 + num[5] + num[6]
    ws.append([i, s["Roll"], s["Name"], s["Batch"].replace(" medium", "")] + got + [round(total, 1)])
ws.freeze_panes = "E2"
ws.column_dimensions["B"].width = 13
ws.column_dimensions["C"].width = 22
wb.save(S / "grade_sheet_sample.xlsx")

# ── Staff: two faculty, a coordinator TA and twenty TAs ──
staff = [("Dr. Instructor One", "instructor.one@example.edu", "Faculty"),
         ("Dr. Instructor Two", "instructor.two@example.edu", "Faculty")]
staff += [("TA %02d" % i, "ta%02d@example.edu" % i, "TA") for i in range(1, 21)]
with open(S / "staff_sample.csv", "w", newline="") as f:
    w = csv.writer(f)
    w.writerow(["Name", "Email", "Role"])
    w.writerows(staff)

tas = [n for n, _, r in staff if r == "TA"]
with open(S / "assignment_evaluators_sample.csv", "w", newline="") as f:
    w = csv.writer(f)
    w.writerow(["Roll no.", "Name", "Batch", "Assignment-1 TA", "Assignment-2 & 3 TA"])
    for i, s in enumerate(students):
        w.writerow([s["Roll"], s["Name"], s["Batch"], tas[i % len(tas)], tas[(i + 7) % len(tas)]])

# ── Seating: classroom blocks per batch, and one exam ──
ROOM = {"English medium": ("LHC 110", "ABCDEFG"), "Hindi medium": ("LHC 101", "ABCD")}
with open(S / "classroom_seating_sample.csv", "w", newline="") as f:
    w = csv.writer(f)
    w.writerow(["Roll", "Name", "Cohort", "Room", "Block", "Seat"])
    for b in BATCHES:
        room, blocks = ROOM[b]
        group = [s for s in students if s["Batch"] == b]
        per = -(-len(group) // len(blocks))
        for i, s in enumerate(group):
            blk = blocks[i // per]
            w.writerow([s["Roll"], s["Name"], b.replace(" medium", ""), room, blk, "%s-%03d" % (blk, i % per + 1)])
with open(S / "exam_seating_sample.csv", "w", newline="") as f:
    w = csv.writer(f)
    w.writerow(["Roll", "Name", "Room", "Block", "Seat"])
    for i, s in enumerate(sorted(students, key=lambda s: s["Roll"])):
        room = "LHC 110" if i < 280 else "LHC 105"
        j = i if i < 280 else i - 280
        blk = "ABCDEFG"[j // 40] if room == "LHC 110" else "R%02d" % (j // 15 + 1)
        w.writerow([s["Roll"], s["Name"], room, blk, "%s-%03d" % (blk, j % 40 + 1) if room == "LHC 110" else "C%02d" % (j % 15 + 1)])

(S / "calendar_events_sample.txt").write_text(
    "2026-08-31 | 18:00-19:00 | Quiz 1 | LHC 110\n"
    "2026-09-16 | 10:00-12:00 | Minor exam | LHC 110 and LHC 105\n"
    "2026-10-02 | | Holiday: no class\n"
    "2026-10-26 | 18:00-19:00 | Quiz 2 | LHC 110\n"
    "2026-11-21 | 10:00-13:00 | Major exam | LHC 110 and LHC 105\n", encoding="utf-8")

(ROOT / "public" / "samples").mkdir(exist_ok=True)
shutil.copy(S / "students_sample.csv", ROOT / "public" / "samples" / "students_sample.csv")
print("%d students, %d classes (%d held), files in %s" % (len(students), len(dates), HELD, S))
