// Apps Script side: setup, course details, the roll list, roles and the register.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { load } from './harness.js';

const OWNER = 'owner@example.edu';

function ready(opts) {
  const p = load(opts);
  p.api.setup();
  p.api.generateApiSecret();
  return p;
}

test('setup builds the tabs and makes whoever runs it the first admin', () => {
  const p = ready();
  for (const tab of ['Queue', 'Staff', 'Dashboard', 'Students']) assert.ok(p.main.getSheetByName(tab), tab + ' tab');
  assert.deepEqual(p.api.owners_(), [OWNER]);
  assert.equal(p.props.SHEET_ID, p.main.getId());
  assert.ok(p.props.API_SECRET.length >= 32);
  const role = p.call('role', OWNER);
  assert.equal(role.ok, true);
  assert.equal(role.data.admin, true);
});

test('setup is safe to run twice and keeps the owners', () => {
  const p = ready();
  p.api.setup();
  assert.deepEqual(p.api.owners_(), [OWNER]);
});

test('requests without the secret are refused', () => {
  const p = ready();
  const out = JSON.parse(p.api.doPost({ postData: { contents: JSON.stringify({ secret: 'wrong', action: 'ping', actor: OWNER }) } }));
  assert.equal(out.ok, false);
  assert.equal(out.status, 401);
});

test('ping reports the course, the roll-list size and the admins', () => {
  const p = ready();
  const out = p.call('ping', 'health@worker.invalid');
  assert.equal(out.ok, true);
  assert.equal(out.data.course, 'DEMO101');
  assert.equal(out.data.students, 0);
  assert.equal(out.data.admins, 1);
});

test('course details: defaults, admin-only save, validation, nothing private in the public copy', () => {
  const p = ready();
  assert.equal(p.api.course_().code, 'DEMO101');
  const denied = p.call('saveCourse', 'someone@example.edu', { course: { code: 'X' } });
  assert.equal(denied.status, 403);
  const bad = p.call('saveCourse', OWNER, { course: { rollPattern: '([' } });
  assert.equal(bad.status, 400);
  const badPrefix = p.call('saveCourse', OWNER, { course: { idPrefix: 'q-1' } });
  assert.equal(badPrefix.status, 400);
  const ok = p.call('saveCourse', OWNER, { course: {
    code: 'PHY101', title: 'Physics I', domain: '@Uni.EDU', threshold: 80,
    instructors: [{ name: 'Dr. A', email: 'a@uni.edu' }], scheme: { quizzes: 30, assignments: 20, minor: 20, major: 30 },
  } });
  assert.equal(ok.ok, true, ok.error);
  assert.equal(ok.data.course.code, 'PHY101');
  assert.equal(ok.data.course.domain, 'uni.edu');
  const pub = p.call('settings', 'settings@worker.invalid').data.course;
  assert.equal(pub.code, 'PHY101');
  assert.equal(pub.threshold, 80);
  assert.deepEqual(pub.instructors, ['Dr. A']);
  for (const k of ['attendanceSheet', 'gradeSheet', 'signature']) assert.ok(!(k in pub), k + ' must stay private');
});

test('an unreadable sheet link is refused when saving', () => {
  const p = ready();
  const out = p.call('saveCourse', OWNER, { course: { gradeSheet: 'https://docs.google.com/spreadsheets/d/NOPE_NOT_A_REAL_SHEET_ID_123/edit' } });
  assert.equal(out.status, 400);
  assert.match(out.error, /Share it/);
});

test('roll list: dry run, replace, enrolment and addresses', () => {
  const p = ready();
  const rows = [
    { roll: 'b26xx9001', name: 'Student One', batch: 'English medium' },
    { roll: 'B26XX9002', name: 'Student Two', batch: 'Hindi medium', email: 'two@personal.example' },
    { roll: 'B26XX9002', name: 'Duplicate' },
  ];
  const dry = p.call('saveStudents', OWNER, { rows, dryRun: true });
  assert.equal(dry.ok, true, dry.error);
  assert.equal(dry.data.count, 2);
  assert.deepEqual(dry.data.duplicates, ['B26XX9002']);
  assert.equal(p.call('students', OWNER).data.items.length, 0, 'a dry run writes nothing');

  assert.equal(p.call('saveStudents', OWNER, { rows }).ok, true);
  const list = p.call('students', OWNER).data.items;
  assert.deepEqual(list.map((s) => s.roll), ['B26XX9001', 'B26XX9002']);

  // Enrolled by roll@domain, or by the address the list gives.
  assert.equal(p.call('role', 'b26xx9001@example.edu').data.roll, 'B26XX9001');
  assert.equal(p.call('role', 'two@personal.example').data.roll, 'B26XX9002');
  assert.equal(p.call('role', 'b26xx9002@example.edu').data.roll, '', 'the listed address replaces roll@domain');
  assert.equal(p.call('role', 'stranger@example.edu').data.roll, '');
  assert.equal(p.api.emailOf_('B26XX9002'), 'two@personal.example');
  assert.equal(p.api.emailOf_('B26XX9001'), 'b26xx9001@example.edu');
});

test('roll list: roll numbers that break the pattern are rejected, and viewers cannot replace it', () => {
  const p = ready();
  const bad = p.call('saveStudents', OWNER, { rows: [{ roll: 'not a roll' }] });
  assert.equal(bad.status, 400);
  assert.match(bad.error, /pattern/);
  assert.equal(p.call('saveStudents', 'viewer@example.edu', { rows: [{ roll: 'B26XX9001' }] }).status, 403);
  // An empty pattern accepts any roll-shaped value.
  p.call('saveCourse', OWNER, { course: { rollPattern: '' } });
  assert.equal(p.call('saveStudents', OWNER, { rows: [{ roll: 'S-0042' }] }).ok, true);
});

test('admin addresses must be on the course domain', () => {
  const p = ready();
  assert.equal(p.call('saveAccess', OWNER, { admins: ['ta@gmail.com'], viewers: [] }).status, 400);
  const ok = p.call('saveAccess', OWNER, { admins: ['coadmin@example.edu'], viewers: [] });
  assert.equal(ok.ok, true, ok.error);
  assert.equal(p.call('role', 'coadmin@example.edu').data.admin, true);
});

test('attendance: Y, N, L, E and N/A from a register in another spreadsheet', () => {
  const grid = [
    ['DEMO101'],
    ['', '', '', 'Date', '03/08', '05/08', '07/08', '10/08', '12/08', '14/08'],
    ['SR', 'Roll Number', 'Name', '%', 'C1', 'C2', 'C3', 'C4', 'C5', 'C6'],
    ['1', 'B26XX9001', 'Student One', '', 'Y', 'N', 'L', 'E', 'N/A', ''],
    ['2', 'B26XX9002', 'Student Two', '', 'Y', 'Y', 'Y', 'Y', 'Y', ''],
  ];
  const p = ready({ books: { REGISTER_SHEET_ID_00000000000: { English: grid } } });
  p.call('saveCourse', OWNER, { course: { attendanceSheet: 'https://docs.google.com/spreadsheets/d/REGISTER_SHEET_ID_00000000000/edit' } });
  const a = p.api.attendanceFor_('B26XX9001');
  assert.equal(a.found, true);
  assert.equal(a.held, 5, 'C6 has no marks yet, so it is not held');
  assert.deepEqual([a.present, a.absent, a.leave, a.excused, a.notApplicable], [1, 1, 1, 1, 1]);
  assert.equal(a.percent, 33.3, 'Y / (Y + N + L)');
  assert.equal(a.remaining, 1);
  assert.equal(a.batch, 'English');
  assert.equal(p.api.attendanceFor_('B99XX0000').found, false);
});

test('doubt IDs use the configured prefix', () => {
  const p = ready();
  p.call('saveCourse', OWNER, { course: { idPrefix: 'PHY' } });
  p.main.getSheetByName('Staff').getRange(2, 1, 1, 3).setValues([['TA One', 'ta1@example.edu', 'TA']]);
  p.call('saveStudents', OWNER, { rows: [{ roll: 'B26XX9001', name: 'Student One', batch: 'English medium' }] });
  p.call('saveSettings', OWNER, { submissionsClose: '', modules: ['Module 1'], resolvedVia: ['In class'], portal: { ask: true } });
  const out = p.call('submit', 'b26xx9001@example.edu', {
    name: 'Student One', roll: 'B26XX9001', medium: 'English medium', category: 'Practice problem', doubt: 'Why?', files: [],
  });
  assert.equal(out.ok, true, out.error);
  assert.match(out.data.id, /^PHY-0001$/);
  assert.equal(p.outbox[0].to, 'b26xx9001@example.edu');
  assert.match(p.outbox[0].subject, /^\[DEMO101\]/);
});
