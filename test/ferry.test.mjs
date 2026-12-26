import { test } from 'node:test';
import assert from 'node:assert/strict';
import { compare, html, parse } from '../ferry.mjs';
import { auditOccurrences } from '../occurrences.mjs';
const event = s => `BEGIN:VCALENDAR\nBEGIN:VEVENT\nUID:one\n${s}\nEND:VEVENT\nEND:VCALENDAR`;
test('identical supported fields are preserved',()=>assert.equal(compare(event('SUMMARY:Hello'),event('SUMMARY:Hello')).findings[0].status,'preserved'));
test('dropped description is changed',()=>assert.deepEqual(compare(event('DESCRIPTION:hi'),event('SUMMARY:hi')).findings[0].changedFields,['SUMMARY','DESCRIPTION']));
test('recurrence is explicitly unverifiable',()=>assert.equal(compare(event('RRULE:FREQ=DAILY'),event('RRULE:FREQ=DAILY')).findings[0].status,'unverifiable'));
test('rewritten IDs are not silently paired',()=>assert.equal(compare(event('SUMMARY:X'),event('SUMMARY:X').replace('UID:one','UID:two')).findings.filter(x=>x.status==='unverifiable').length,2));
test('duplicate UIDs require review',()=>assert.match(compare(event('SUMMARY:X').replace('END:VCALENDAR','BEGIN:VEVENT\nUID:one\nEND:VEVENT\nEND:VCALENDAR'),event('SUMMARY:X')).findings[0].reason,/Duplicate/));
test('folded lines are joined',()=>assert.equal(parse(event('SUMMARY:hel\n lo'))[0].fields.SUMMARY[0],'SUMMARY:hello'));
test('html escapes event text',()=>assert.ok(!html(compare(event('SUMMARY:<script>'),event('SUMMARY:a'))).includes('<script>')));
test('unfinished events fail',()=>assert.throws(()=>parse('BEGIN:VEVENT\nUID:x')));

test('complete empty calendars have zero events', () => {
  assert.deepEqual(parse('BEGIN:VCALENDAR\r\nVERSION:2.0\r\nEND:VCALENDAR\r\n'), []);
});

test('mixed-case component names and a UTF-8 BOM preserve the event', () => {
  const source = event('SUMMARY:Workshop');
  const mixed = '\uFEFF' + source.replace(/^(BEGIN|END):.*/gm, line => line.toLowerCase());
  const report = compare(source, mixed);
  assert.deepEqual(report.counts, { before: 1, after: 1 });
  assert.equal(report.findings[0].status, 'preserved');
});

test('mismatched component nesting fails clearly', () => {
  const source = event('BEGIN:VALARM\nDESCRIPTION:Reminder\nEND:VTODO');
  assert.throws(() => parse(source), /Mismatched calendar component delimiters/);
});

test('report distinguishes dropped, empty and changed values without changing JSON', () => {
  const report = compare(event('DESCRIPTION:Bring a notebook\nSUMMARY:Tea & toast'), event('SUMMARY:'));
  const page = html(report);
  assert.match(page, /DESCRIPTION.*Before.*Bring a notebook.*After.*Missing/);
  assert.match(page, /Tea &amp; toast.*After.*Empty/);
  assert.doesNotMatch(page, /<pre>|inputSha256/);
  assert.doesNotMatch(JSON.stringify(report), /Bring a notebook/);
});

test('the occurrence report distinguishes a moved instance from a regular start at the same time', () => {
  const series = event('DTSTART:20270310T090000Z\nRRULE:FREQ=DAILY;COUNT=2');
  const before = series.replace('END:VCALENDAR',
    'BEGIN:VEVENT\nUID:one\nRECURRENCE-ID:20270311T090000Z\nDTSTART:20270311T100000Z\nEND:VEVENT\nEND:VCALENDAR');
  const after = event('DTSTART:20270311T100000Z');
  const report = compare(before, after);
  report.occurrenceAudit = auditOccurrences(before, after, '2027-03-11', '2027-03-12');
  const [finding] = report.occurrenceAudit.findings;
  assert.equal(finding.status, 'changed');
  assert.equal(finding.before[0].start, finding.after[0].start);
  const page = html(report);
  assert.ok(page.includes('Originally scheduled for 2027-03-11T09:00:00.000Z'));
  assert.equal(page.match(/Originally scheduled for/g).length, 1);
});

test('raw comparison ignores property name case but preserves value case', () => {
  const source = event('SUMMARY:Workshop');
  const renamed = source.replace('UID:', 'uid:').replace('SUMMARY:', 'summary:');
  assert.equal(compare(source, renamed).findings[0].status, 'preserved');
  assert.deepEqual(compare(source, renamed.replace('Workshop', 'workshop')).findings[0].changedFields, ['SUMMARY']);
  assert.equal(compare(source, renamed.replace('uid:one', 'uid:One')).findings.length, 2);
});

test('raw comparison ignores TZID parameter name case', () => {
  const source = event('DTSTART;TZID=America/New_York:20270315T090000\nDTEND;TZID=America/New_York:20270315T100000');
  assert.equal(compare(source, source.replaceAll('TZID=', 'tzid=')).findings[0].status, 'preserved');
});

test('blank UIDs cannot pair events in either comparison', () => {
  for (const uid of ['', ' \t ', '\r\n  \t']) {
    const source = event('DTSTART:20270310T090000Z\nSUMMARY:Review').replace('UID:one', 'uid:' + uid);
    for (const target of [source, source.replace('Review', 'Updated')]) {
      const raw = compare(source, target);
      const audit = auditOccurrences(source, target, '2027-03-01', '2027-04-01');
      for (const {findings} of [raw, audit]) {
        assert.equal(findings.length, 2);
        for (const finding of findings) {
          assert.equal(finding.status, 'unverifiable');
          assert.match(finding.reason, /UID/);
        }
      }
    }
  }
});

test('nonblank UID values remain literal in both comparisons', () => {
  const source = event('DTSTART:20270310T090000Z').replace('UID:one', 'UID: team:one ');
  for (const check of [compare, auditOccurrences]) {
    const findings = target => check(source, target, '2027-03-01', '2027-04-01').findings;
    assert.equal(findings(source)[0].status, 'preserved');
    assert.deepEqual(findings(source.replace(' team:one ', 'team:one')).map(f => f.status),
                     ['unverifiable', 'unverifiable']);
  }
});
