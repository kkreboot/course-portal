// Sheets side: creating the register and grade sheet, checking links, custom headings, roll-list sync,
// the publishing token, snapshots and the edit trigger.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { load } from './harness.js';

const OWNER = 'owner@example.edu';
const ROWS = [
  { roll: 'B26XX9001', name: 'Student One', batch: 'English medium' },
  { roll: 'B26XX9002', name: 'Student Two', batch: 'Hindi medium' },
  { roll: 'B26XX9003', name: 'Student Three', batch: 'English medium' },
];

function ready(opts) {
  const p = load(opts);
  p.api.setup();
  p.api.generateApiSecret();
  assert.equal(p.call('saveStudents', OWNER, { rows: ROWS }).ok, true);
  return p;
}

test('create a class register from the roll list and a timetable', () => {
  const p = ready();
  const out = p.call('createRegister', OWNER, { start: '2026-08-03', end: '2026-08-16', days: [1, 3, 5], holidays: ['2026-08-07'], share: false });
  assert.equal(out.ok, true, out.error);
  assert.equal(out.data.classes, 5, 'Mon/Wed/Fri over two weeks, less one holiday');
  assert.deepEqual(out.data.tabs.map((t) => [t.name, t.students]), [['English', 2], ['Hindi', 1]]);
  const book = p.created[0];
  const grid = book.getSheetByName('English')._data();
  assert.deepEqual(grid[2].slice(0, 6), ['SR', 'Roll Number', 'Name', '%', 'C1', 'C2']);
  assert.equal(grid[1][4], '03/08');
  assert.equal(grid[3][1], 'B26XX9001');
  assert.match(String(grid[3][3]), /^=IFERROR\(ROUND\(COUNTIF\(E4:I4,"Y"\)/);
  // It is linked, and the portal reads it as a register straight away.
  assert.equal(p.api.course_().attendanceSheet, book.getUrl());
  assert.ok(p.api.parseRegister_(grid));
  assert.equal(p.api.attendanceFor_('B26XX9002').found, true);
});

test('create a grade sheet with a weighted total', () => {
  const p = ready();
  const out = p.call('createGradeSheet', OWNER, { quizzes: 2, quizMax: 10, assignments: 3, assignMax: 10, minorMax: 25, majorMax: 45 });
  assert.equal(out.ok, true, out.error);
  const g = p.created[0].getSheetByName('Grades')._data();
  assert.deepEqual(g[0], ['S.No.', 'Roll No', 'Name', 'Batch', 'Quiz 1 (/10)', 'Quiz 2 (/10)', 'Assignment 1 (/10)', 'Assignment 2 (/10)', 'Assignment 3 (/10)', 'Minor (/25)', 'Major (/45)', 'Total (/100)']);
  assert.match(g[1][11], /^=ROUND\(\(N\(E2\)\+N\(F2\)\)\*20\/20\+\(N\(G2\)\+N\(H2\)\+N\(I2\)\)\/3\*10\/10\+N\(J2\)\*25\/25\+N\(K2\)\*45\/45,2\)$/);
  assert.equal(p.call('marks', 'b26xx9001@example.edu').data.found, true);
});

test('creating sheets needs a roll list and an admin', () => {
  const p = load();
  p.api.setup();
  p.api.generateApiSecret();
  assert.equal(p.call('createRegister', OWNER, { start: '2026-08-03', end: '2026-08-16', days: [1] }).status, 400);
  assert.equal(p.call('createGradeSheet', 'ta@example.edu', { quizzes: 1 }).status, 403);
});

test('checking a link reports tabs, and custom headings make an odd register readable', () => {
  const odd = [
    ['Physics register'],
    ['', '', '03/08', '05/08'],
    ['Enrolment No', 'Student', 'Lecture 1', 'Lecture 2'],
    ['B26XX9001', 'Student One', 'Y', 'N'],
    ['B26XX9099', 'Someone Else', 'Y', 'Y'],
  ];
  const p = ready({ books: { ODD_REGISTER_ID_0000000000000: { Sec1: odd } } });
  const link = 'https://docs.google.com/spreadsheets/d/ODD_REGISTER_ID_0000000000000/edit';
  const before = p.call('inspectSheet', OWNER, { kind: 'register', link });
  assert.equal(before.ok, true, before.error);
  assert.equal(before.data.tabs.length, 0);
  assert.ok(before.data.preview[0].headings.includes('Enrolment No'), 'shows the headings it found');
  const after = p.call('inspectSheet', OWNER, { kind: 'register', link, registerRoll: 'Enrolment No', registerClass: '/^Lecture\\s*\\d+$/' });
  assert.equal(after.data.tabs[0].classes, 2);
  assert.equal(after.data.tabs[0].notOnRoll, 1);
  assert.equal(after.data.missing, 2, 'two students on the roll list are not in this register');
  // Saved, the same headings are used everywhere.
  p.call('saveCourse', OWNER, { course: { attendanceSheet: link, registerRoll: 'Enrolment No', registerClass: '/^Lecture\\s*\\d+$/' } });
  const a = p.api.attendanceFor_('B26XX9001');
  assert.equal(a.found, true);
  assert.equal(a.sessions.map((x) => x.label).join(), 'C1,C2');
  assert.equal(a.percent, 50);
});

test('missing students are appended to their batch tab and the grade sheet, never changing existing rows', () => {
  const p = ready();
  p.call('createRegister', OWNER, { start: '2026-08-03', end: '2026-08-07', days: [1], share: false });
  p.call('createGradeSheet', OWNER, { quizzes: 1, quizMax: 10 });
  p.call('saveStudents', OWNER, { rows: ROWS.concat([{ roll: 'B26XX9004', name: 'Late Joiner', batch: 'Hindi medium' }]) });
  const dry = p.call('syncRoster', OWNER, { target: 'register', dryRun: true });
  assert.equal(JSON.stringify(dry.data.rolls), '["B26XX9004"]');
  const reg = p.call('syncRoster', OWNER, { target: 'register' });
  assert.deepEqual(reg.data.byTab, [{ tab: 'Hindi', count: 1 }]);
  const hindi = p.created[0].getSheetByName('Hindi')._data();
  assert.equal(hindi[hindi.length - 1][1], 'B26XX9004');
  assert.equal(hindi[3][1], 'B26XX9002', 'the existing row is untouched');
  assert.equal(p.call('syncRoster', OWNER, { target: 'grades' }).data.added, 1);
  assert.equal(p.call('syncRoster', OWNER, { target: 'register', dryRun: true }).data.added, 0);
});

test('the publishing token publishes seating, and only while it is valid', () => {
  const p = ready();
  const rows = [{ roll: 'B26XX9001', name: 'Student One', room: 'LHC 110', block: 'A' }];
  assert.equal(p.call('publishByToken', 'dashboard@token.invalid', { token: 'nope', rows }).status, 403);
  const t = p.call('publishToken', OWNER, { action: 'create' }).data.token;
  assert.match(t, /^cpt_[0-9a-f]{64}$/);
  const ok = p.call('publishByToken', 'dashboard@token.invalid', { token: t, kind: 'classroom', rows });
  assert.equal(ok.ok, true, ok.error);
  assert.equal(ok.data.published, 1);
  assert.equal(p.call('seat', 'b26xx9001@example.edu').data.classroom.block, 'A');
  p.call('publishToken', OWNER, { action: 'revoke' });
  assert.equal(p.call('publishByToken', 'dashboard@token.invalid', { token: t, rows }).status, 403);
});

test('snapshots: sent when the data changed, with the secret, and not again until it changes', () => {
  const p = ready();
  p.call('saveCourse', OWNER, { course: { portalUrl: 'https://portal.example.workers.dev' } });
  p.call('createRegister', OWNER, { start: '2026-08-03', end: '2026-08-07', days: [1], share: false });
  p.call('createGradeSheet', OWNER, { quizzes: 1, quizMax: 10 });
  assert.equal(p.api.pushSnapshot(), 'Snapshot sent to the portal.');
  const sent = p.fetched[0];
  assert.equal(sent.url, 'https://portal.example.workers.dev/api/snapshot');
  assert.equal(sent.opt.headers['X-Portal-Secret'], p.props.API_SECRET);
  const body = JSON.parse(sent.opt.payload);
  assert.equal(body.ver, p.api.dataVer_());
  assert.equal(body.shards.length, 8);
  const all = Object.assign({}, ...body.shards);
  assert.deepEqual(Object.keys(all).sort(), ['B26XX9001', 'B26XX9002', 'B26XX9003']);
  assert.equal(all.B26XX9001.attendance.found, true);
  assert.equal(p.api.pushSnapshot(), '', 'nothing changed: nothing sent');
  assert.equal(p.call('saveSettings', OWNER, { submissionsClose: '', modules: ['Module 1'], resolvedVia: ['In class'], portal: { final: true } }).ok, true);
  assert.notEqual(p.api.dataVer_(), body.ver, 'a settings change (here: final marks shown) changes the data version');
  assert.equal(p.api.pushSnapshot(), 'Snapshot sent to the portal.');
});

test('an edit in a linked sheet changes the data version and is recorded', () => {
  const p = ready();
  const before = p.api.dataVer_();
  p.api.onLinkedEdit({ source: p.main, user: { getEmail: () => 'ta@example.edu' }, range: { getSheet: () => ({ getName: () => 'English' }), getA1Notation: () => 'F12' } });
  assert.notEqual(p.api.dataVer_(), before);
  const last = p.call('lastEdit', OWNER).data;
  assert.equal(last.by, 'ta@example.edu');
  assert.equal(last.cell, 'F12');
});
