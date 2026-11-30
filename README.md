# Course Portal

A web portal for a university course, run from a Google Sheet. Students sign in with their
institute Google account and see their own marks, attendance, classroom and exam seat, and course
calendar. They can ask doubts, which TAs answer from a shared queue, and report a mark they think is
wrong. Instructors manage everything from an admin page.

- **Free to run.** It uses a free Cloudflare Worker, Google Apps Script and Google Sheets. There is
  no server or database to look after.
- **Your data stays in Google Sheets you own.** That covers the roll list, the class register, the
  grade sheet and every doubt.
- **Any course.** The course name, institute, email domain, instructors, roll-number format,
  attendance threshold and marks weighting are set on the admin page, not in the code.

It was built for and used through a full semester of a first-year physics course of about 365
students in two batches, at IIT Jodhpur. It pairs with the
[course attendance & seating dashboard](https://github.com/kkreboot/course-attendance-dashboard),
which prints signature sheets and seating plans and can publish seating to this portal. Neither one
needs the other.

| Student: marks | Student: attendance | TA: doubt queue |
|---|---|---|
| ![Marks](docs/screenshots/student-marks.png) | ![Attendance](docs/screenshots/student-attendance.png) | ![TA queue](docs/screenshots/ta-queue.png) |
| **Admin: attendance** | **Admin: course details** | **Admin: roll list** |
| ![Admin attendance](docs/screenshots/admin-attendance.png) | ![Course details](docs/screenshots/admin-course.png) | ![Roll list](docs/screenshots/admin-students.png) |

## Try it first (two minutes, nothing to set up)

```bash
git clone https://github.com/kkreboot/course-portal.git
cd course-portal
npm run demo
```

Open http://localhost:8788. These are the real pages, running on an invented class (DEMO101, 365
students) entirely inside your browser. A bar at the bottom switches between the student, TA and
admin views. A doubt you ask as the student shows up in the TA queue, and an answer you send from the
TA view shows up for the student. Only [Node.js](https://nodejs.org) 20 or later is needed.

---

## What it does

**Students** (`/`)
- **Marks.** Each student sees only their own row of the grade sheet, and only the assessments an
  admin has released. The page shows the class average, a distribution chart, and a total built from
  the course's own weighting.
- **Report a mark.** The course instructors are emailed. The student sees when the report is
  resolved and reads the note that comes with it.
- **Attendance.** Shows the percentage, present / absent / leave / excused counts, a trend line
  against the threshold, a class-by-class strip, and how many classes in a row it takes to recover.
  If the threshold can no longer be reached, it shows the best percentage still possible.
- **My seat.** Shows the classroom room and block, and the room, block and seat for each exam.
- **Ask a doubt.** The student picks the batch, the type and the lecture module, and can write
  equations (`$…$` with symbol buttons) and attach up to three photos or PDFs, which can be drawn on.
- **My doubts.** Shows the status, the answer and any files, with follow-ups. A doubt can be edited
  until a TA claims it.
- **Calendar.** Classes, exams, deadlines and events, which the student can add to their own
  calendar (.ics).

**TAs and faculty** (`/ta`)
- **The doubt queue.** Filters for Open / Mine / Claimed / Escalated / Answered / Closed, batch,
  type and module.
- **Answering.** A TA claims a doubt (so two people don't answer the same one), writes the answer
  with a live equation preview, attaches files and sends it. The student is emailed.
- **Other actions.** Saved replies, marking a doubt as a duplicate (the answer is copied across),
  escalating to faculty, and "resolved without email" for doubts settled in class.
- **Stale claims.** A doubt claimed for 48 hours with no answer goes back to Open.
- **Mark queries.** TAs see the mark queries an admin passes to them.
- **Statistics** (`/stats`) show counts only, never names.

**Admins** (`/admin`)
- **Course details and Students.** Admins set the course name, instructors, email domain and
  linked sheets, and upload the roll list. See below.
- **Attendance.** A summary by batch, attendance bands, class-by-class turnout and the list of
  students below the threshold. It also offers Excel and CSV downloads and a printable report.
- **Attendance notices.** Notices go out at L1 / L2 / L3 (5, 9 and 13 absences), with a template
  chosen by whether the threshold is still reachable. Instructors are copied in. A notice log stops
  anyone being sent the same notice twice.
- **At-risk list.** Students low on attendance, on marks, or both.
- **Deregistered students.** They are left out of every class figure and see a notice explaining
  why.
- **Signature sheets.** Printable sheets in register order, with an optional attendance column.
- **Seating.** Publishing classroom and exam seating from a CSV, moving a student between blocks,
  and exam seating mail (one mail per block).
- **Mark queries.** Resolve a query with or without emailing the student, or pass it to the TA who
  evaluated that assignment.
- **View as student.** Opens the portal read-only exactly as a chosen student sees it. Each visit is
  logged.
- **Share portal.** A QR code poster for the classroom.
- **Settings.** Admins can turn each student section on or off, show the final marks, close mark
  reports, set the doubt deadline and add calendar events.
- **Health and Activity.** A setup checklist and an audit log of every change.
- **Admins and viewers.** Viewers have read-only access.

---

## How it fits together

```
 browser ──► Cloudflare Worker ──► Google Apps Script ──► Google Sheets
 (pages)     sign-in, sessions,     web API (secret-       course sheet: Queue, Staff,
             access rules           protected)             Students, Seating, logs …
                                                           + class register, grade sheet
```

- **The Worker** serves the pages and checks Google's signature on every sign-in. It allows only
  accounts on your domain, and it keeps the session in a signed cookie.
- **Apps Script** runs as you, so it can read your sheets and send mail from your account. It answers
  only requests that carry a shared secret.
- **Three spreadsheets** hold the data. They can also be one spreadsheet with several tabs (see
  [Sheets and file formats](#sheets-and-file-formats)):
  - **Course sheet.** The script lives in this one. It holds the doubt queue, staff, roll list,
    seating, mark queries and logs.
  - **Class register.** One tab per batch, with columns `Roll Number`, `C1`, `C2`, … and marks Y, N,
    L, E.
  - **Grade sheet.** One row per student and one column per assessment.

---

## Setting it up for your course

Allow about 45 minutes the first time. You need:
- a **Google account** on your institute's Workspace domain (for example `you@iitj.ac.in`);
- a free **Cloudflare account** (https://dash.cloudflare.com/sign-up);
- **Node.js 20+** and **git** on your computer.

### 1. Get the code

```bash
git clone https://github.com/kkreboot/course-portal.git
cd course-portal
npm install
```

### 2. Create the course sheet and its script

1. Go to https://sheets.new and create a Google Sheet. Name it, for example, *DEMO101 Course Portal*.
2. Open **Extensions › Apps Script**. Name the project after the course.
3. Replace the contents of the starting file `Code.gs` with
   [`apps-script/DoubtDesk.gs`](apps-script/DoubtDesk.gs). Then add two more script files with
   **＋ › Script**, named `Course` and `WebApi`, and paste in
   [`apps-script/Course.gs`](apps-script/Course.gs) and [`apps-script/WebApi.gs`](apps-script/WebApi.gs).
4. Optional: in `Course.gs`, put your email in `SETUP.FIRST_ADMIN`. If you leave it empty, whoever
   runs setup becomes the first admin.
5. Choose **`setup`** in the function list at the top and press **Run**. Google asks for permission:
   choose your account, then **Advanced › Go to … (unsafe) › Allow**. "Unsafe" only means Google
   hasn't reviewed a script you wrote yourself. Setup creates the Queue, Staff, Dashboard and
   Students tabs and makes you the first admin.
6. Choose **`generateApiSecret`** and press **Run**, then open the **Execution log** and copy the
   `API_SECRET = …` value. Keep it private: it is the key to your data.

### 3. Deploy the script as a web app

1. **Deploy › New deployment › ⚙ › Web app.**
2. Set **Execute as: Me** and **Who has access: Anyone**. "Anyone" is safe because every request
   without the secret is refused.
3. Press **Deploy** and copy the **Web app URL**. It ends in `/exec`.

After you change any `.gs` file later, go to **Deploy › Manage deployments › ✏ › Version: New
version › Deploy**. The URL stays the same.

### 4. Create the Google sign-in client

1. Go to https://console.cloud.google.com and create a project.
2. Open **APIs & Services › OAuth consent screen**. Choose **Internal** if you are on a Workspace
   domain (only your institute's accounts), add an app name and support email, and save.
3. Open **APIs & Services › Credentials › Create credentials › OAuth client ID** and set the
   **Application type** to **Web application**.
4. You add the site's address under **Authorized JavaScript origins** after step 5 prints it. Save
   for now.
5. Copy the **Client ID**. It ends in `.apps.googleusercontent.com`.

### 5. Deploy the portal to Cloudflare

```bash
npm run setup
```

The setup wizard:
1. signs you in to Cloudflare;
2. asks for a site name, the client ID, your email domain and the course code, and saves them in
   `wrangler.toml`;
3. asks for the web app URL and the API secret (the secret is typed hidden);
4. deploys the Worker and stores three secrets with Cloudflare: the URL, the API secret, and a
   session key it generates.

Nothing secret is written to disk. The wizard prints the site's address, for example
`https://course-portal.yourname.workers.dev`.

Then go back to the OAuth client from step 4, add that address under **Authorized JavaScript
origins**, and save. Google can take a few minutes to apply it.

### 6. Set up the course from the admin page

Open `https://<your-site>/admin` and sign in. A new install opens on **Course details**.

1. **Course details.** Fill in the code, title, institute, department, session, time zone,
   instructors (`Name | email`, one per line) and mail signatures. Also check:
   - **Email domain** must match the domain the wizard saved (`ALLOWED_DOMAIN`).
   - **Roll-number pattern** is what a valid roll number looks like. Leave it empty to accept any.
   - **Batches** are the choices on the Ask form.
   - **Attendance required** and the **marks weighting**.
   - The links to your **class register** and **grade sheet**. Share each of them (Viewer is enough)
     with the account that deployed the script.
   - **Portal address.**
2. **Students.** Upload the roll list as CSV or Excel. A `Roll` column is needed; `Name`, `Batch`
   and `Email` are optional. Common headings such as *Roll No.*, *Enrolment No*, *Medium* and
   *Institute Email* are recognised, so the export from your academic office usually works as it is.
   Uploading replaces the whole list, and the page shows what changes before you confirm. Students
   not on the list cannot sign in.
3. **Staff tab.** Add your TAs and faculty in the course sheet's **Staff** tab (Name | Email | TA or
   Faculty). They can then open `/ta`.
4. **Settings.** Choose which sections students see, the doubt deadline and the lecture modules.
5. **Health.** Every line should be green.

Share `https://<your-site>/` with your students. **Share portal** prints a QR poster.

### Updating later

```bash
git pull
npm run deploy                 # pages and Worker
```

If anything in `apps-script/` changed, paste the new files into the editor and deploy a new
version (step 3). Your course details, roll list and settings are kept in the sheet and script
properties, so updating never resets them.

---

## Sample data

Everything in [`samples/`](samples) is invented: the course *DEMO101*, 365 made-up students in two
batches, and the same class as the dashboard's demo. Use the files to try a real install before your
own data is ready, or as templates for the formats. Replace them with your own whenever you like.

| File | What it is | Where it goes |
|---|---|---|
| `students_sample.csv` | The roll list: Roll, Name, Batch, Email (blank = roll@domain) | Admin › Students › upload |
| `class_register_sample.xlsx` | The class register: English, Hindi and Combined tabs, 39 classes, 36 held | **File › Import** into a new Google Sheet, then paste its link in Course details |
| `grade_sheet_sample.xlsx` | The grade sheet: Grades tab, Quiz 1 (/10) … Major (/45), Total (/100) | Same as the register |
| `staff_sample.csv` | Name, Email, Role (TA or Faculty) | Paste into the **Staff** tab |
| `assignment_evaluators_sample.csv` | Who evaluated each student's assignments | Admin › Mark queries › Assignment evaluators |
| `classroom_seating_sample.csv` | Roll, Name, Cohort, Room, Block, Seat | Admin › Seating › Publish from a CSV (Classroom) |
| `exam_seating_sample.csv` | One exam's seats | Same page, "One exam's seats" |
| `calendar_events_sample.txt` | `date \| time \| title \| note`, one per line | Admin › Settings › Calendar events |

Regenerate them with `python3 scripts/make_samples.py` (needs `openpyxl`).

**Your real class lists never go in the repository.** The roll list lives in the course sheet's
Students tab. `.gitignore` excludes a `private/` folder for anything you keep beside the code, and
`npm run check` fails if an old-style `roster.txt` appears.

---

## Sheets and file formats

**Class register.** One tab per batch is read. The script finds:
- the header row by a cell reading **`Roll Number`**;
- the class columns by headings **`C1`, `C2`, …**, with the date of each class (dd/mm) in the row
  above;
- the **`Name`** column, and a **`Batch`** column if the tab is a combined copy of all batches.

Each student's mark for a class is one of:

| Mark | Meaning | Effect on the percentage |
|---|---|---|
| `Y` | present | counts as attended |
| `N` | absent | counts against it |
| `L` | leave | counts against it, but is shown as leave rather than as an absence |
| `E` | excused absence | counts neither way |
| `N/A` | not applicable, for example before a late admission joined | counts neither way |
| blank | not yet recorded | counts neither way |

The percentage is `Y / (Y + N + L)`. A class counts as held once anyone has a mark in it. Other
columns, such as a `%` formula or a serial number, are ignored, and the columns can move.

**Grade sheet.** It needs a **`Roll No`** column and one column per assessment, with the maximum in
the heading: `Quiz 1 (/10)` or `Minor (out of 25)`. A heading starting with *Total* is the total.
`AB` counts as 0. The student page's total uses the weighting in Course details and matches columns
by name: *Quiz…*, *Assign…*, *Minor* and *Major*. Admin › Settings › Marks chooses which columns
students see. The Major and the total stay hidden until **Final marks** is switched on.

**One spreadsheet or three?** If the register and grade-sheet links are left empty, the course sheet
itself is used. Register tabs are found by their `Roll Number` header, and the grades are read from
the tab named in **Grade tab** (default `Grades`). Keeping them separate is usually easier when the
department already maintains them.

---

## Troubleshooting

| What you see | Cause and fix |
|---|---|
| Google "Error 400: origin_mismatch" | The site address is missing from the OAuth client's **Authorized JavaScript origins** (step 4) |
| "Please sign in with your @… account" | `ALLOWED_DOMAIN` in `wrangler.toml` is not your domain. Fix it and run `npm run deploy` |
| "This site is only for students enrolled in …" | That student is not on the roll list (Admin › Students), or the list gives them a different email |
| "Could not reach the course sheet" | `APPS_SCRIPT_URL` is wrong. Run `npm run setup` again |
| "The course sheet is not configured correctly" | The API secret in Cloudflare differs from the script's. Run `generateApiSecret`, then `npm run setup` |
| "The course sheet did not respond properly" | The web app is not deployed as *Execute as: Me* / *Anyone* |
| "reachable, but running an old WebApi.gs" (Health) | Deploy a new version of the script (step 3) |
| "Cannot open the class register link" | Share that sheet with the account that deployed the script |
| "No "Grades" tab" | Paste the grade sheet link in Course details, or name the tab as in **Grade tab** |
| "Not on the staff list" on `/ta` | Add the email to the Staff tab, then sign out and in |
| Admin page says "Only course admins" | Add them under Settings › Who can open this page, or run `setup()` again with `SETUP.FIRST_ADMIN` set |

`https://<your-site>/api/health` checks everything without revealing any value; sign in as an admin
to see each line. For anything else, watch the Worker's log while you reproduce the problem:
`npx wrangler tail --format pretty`.

---

## Limits worth knowing

- **Doubts.** 10 doubts per student per day, and 3 files per doubt or answer.
- **Files.** Photos are resized on the phone; PDFs can be up to 4 MB.
- **Mail.** Mail is sent from the account that deployed the script and counts against its daily
  quota: about 1,500 a day on Workspace, 100 on a personal Gmail.
- **Cloudflare free plan.** 100,000 requests a day, far above what a few hundred students use.
- **Speed.** Each action goes through Apps Script and takes 1–3 seconds. Read-heavy pages are cached
  for a minute or so.

## Security

See [SECURITY.md](SECURITY.md). In short:
- **Sign-in.** Google's signature is checked on every sign-in, only your domain is allowed, and
  students must also be on the roll list.
- **Sessions.** Sessions are signed HttpOnly cookies, and POSTs from other sites are refused.
- **The Apps Script web app** answers only requests carrying a secret that lives in Cloudflare and
  in the script's properties.
- **Students** can read only their own row, doubts and files.
- **Staff rights** are checked again by the script on every request.

## Development

```bash
npm run demo     # pages on localhost with sample data
npm test         # Apps Script (in a Node sandbox) and Worker tests
npm run check    # syntax of every file, wrangler.toml, no real data in the repo
npm run dev      # the Worker locally (wrangler dev); needs .dev.vars with the three secrets
```

Layout: `src/worker.js` is the Worker, `public/` holds the pages, `apps-script/` the Google side,
`demo/` the browser-only demo back end, `samples/` the invented data, `scripts/` setup, check and
sample generation, and `test/` the tests.

## License

MIT. See [LICENSE](LICENSE).
