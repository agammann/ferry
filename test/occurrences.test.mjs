import { test } from 'node:test';
import assert from 'node:assert/strict';
import { auditOccurrences } from '../occurrences.mjs';
const event = x => `BEGIN:VCALENDAR\nBEGIN:VEVENT\nUID:a\n${x}\nEND:VEVENT\nEND:VCALENDAR`;
const audit=(a,b)=>auditOccurrences(a,b,'2027-03-01','2027-04-01').findings[0];
test('daily local series follows DST',()=>{ const x=event('DTSTART;TZID=America/New_York:20270313T090000\nRRULE:FREQ=DAILY;COUNT=3'); const r=audit(x,x); assert.equal(r.status,'preserved'); assert.deepEqual(r.before.map(o=>o.start),['2027-03-13T14:00:00.000Z','2027-03-14T13:00:00.000Z','2027-03-15T13:00:00.000Z']); });
test('timezone representations compare by instant',()=>assert.equal(audit(event('DTSTART;TZID=America/New_York:20270313T090000'),event('DTSTART:20270313T140000Z')).status,'preserved'));
test('exclusion loss changes occurrences',()=>{ const a=event('DTSTART:20270310T090000Z\nRRULE:FREQ=DAILY;COUNT=3\nEXDATE:20270311T090000Z'); const b=a.replace('EXDATE:20270311T090000Z\n',''); assert.equal(audit(a,b).status,'changed'); });
test('cancellation exception changes occurrences',()=>{ const a=event('DTSTART:20270310T090000Z\nRRULE:FREQ=DAILY;COUNT=3').replace('END:VCALENDAR','BEGIN:VEVENT\nUID:a\nRECURRENCE-ID:20270311T090000Z\nSTATUS:CANCELLED\nEND:VEVENT\nEND:VCALENDAR'); const b=event('DTSTART:20270310T090000Z\nRRULE:FREQ=DAILY;COUNT=3'); assert.equal(audit(a,b).status,'changed'); });
test('moved exception is represented',()=>{ const a=event('DTSTART:20270310T090000Z\nRRULE:FREQ=DAILY;COUNT=2').replace('END:VCALENDAR','BEGIN:VEVENT\nUID:a\nRECURRENCE-ID:20270311T090000Z\nDTSTART:20270311T110000Z\nEND:VEVENT\nEND:VCALENDAR'); assert.equal(audit(a,a).before[1].start,'2027-03-11T11:00:00.000Z'); });
test('UID rewrite stays unresolved',()=>assert.equal(audit(event('DTSTART:20270310T090000Z'),event('DTSTART:20270310T090000Z').replace('UID:a','UID:b')).status,'unverifiable'));
test('dropped field changes occurrence',()=>assert.equal(audit(event('DTSTART:20270310T090000Z\nDESCRIPTION:hello'),event('DTSTART:20270310T090000Z')).status,'changed'));
test('unsupported rule is unknown',()=>assert.equal(audit(event('DTSTART:20270310T090000Z\nRRULE:FREQ=MONTHLY;COUNT=2'),event('DTSTART:20270310T090000Z\nRRULE:FREQ=MONTHLY;COUNT=2')).status,'unverifiable'));
test('ambiguous DST time is unknown',()=>{ const x=event('DTSTART;TZID=America/New_York:20271107T013000'); assert.equal(audit(x,x).status,'unverifiable'); });
test('unknown fields block conclusions',()=>{const x=event('DTSTART:20270310T090000Z\nX-WHATEVER:1'); assert.equal(audit(x,x).status,'unverifiable');});
test('invalid window is rejected',()=>assert.throws(()=>auditOccurrences('','','2027-02-30','2027-04-01')));
test('status changes are visible',()=>assert.equal(audit(event('DTSTART:20270310T090000Z\nSTATUS:TENTATIVE'),event('DTSTART:20270310T090000Z\nSTATUS:CONFIRMED')).status,'changed'));
test('embedded timezone blocks interpretation',()=>{const x=event('DTSTART:20270310T090000Z').replace('END:VCALENDAR','BEGIN:VTIMEZONE\nEND:VTIMEZONE\nEND:VCALENDAR'); assert.equal(audit(x,x).status,'unverifiable');});

test('mixed-case components keep occurrence and timezone handling', () => {
  const source = event('DTSTART:20270310T090000Z');
  const mixed = source.replace(/^(BEGIN|END):.*/gm, line => line.toLowerCase());
  assert.equal(audit(source, mixed).status, 'preserved');
  const embedded = mixed.replace('end:vcalendar', 'begin:vtimezone\nend:vtimezone\nend:vcalendar');
  assert.match(audit(source, embedded).reason, /Embedded VTIMEZONE/);
});
test('missing override status with explicit master status is unverifiable',()=>{const a=event('DTSTART:20270310T090000Z\nRRULE:FREQ=DAILY;COUNT=2\nSTATUS:TENTATIVE').replace('END:VCALENDAR','BEGIN:VEVENT\nUID:a\nRECURRENCE-ID:20270311T090000Z\nDTSTART:20270311T110000Z\nEND:VEVENT\nEND:VCALENDAR'); const b=a.replace('STATUS:TENTATIVE','STATUS:CONFIRMED'); const result=auditOccurrences(a,b,'2027-03-11','2027-03-12').findings[0]; assert.equal(result.status,'unverifiable'); assert.match(result.reason,/status/i);});
test('explicit exception statuses are compared',()=>{const a=event('DTSTART:20270310T090000Z\nRRULE:FREQ=DAILY;COUNT=2\nSTATUS:TENTATIVE').replace('END:VCALENDAR','BEGIN:VEVENT\nUID:a\nRECURRENCE-ID:20270311T090000Z\nDTSTART:20270311T110000Z\nSTATUS:TENTATIVE\nEND:VEVENT\nEND:VCALENDAR'); const b=a.replace(/STATUS:TENTATIVE/g,'STATUS:CONFIRMED'); assert.equal(auditOccurrences(a,b,'2027-03-11','2027-03-12').findings[0].status,'changed');});

test('TZID parameter name case does not change a local occurrence', () => {
  const source = event('DTSTART;TZID=America/New_York:20270315T090000\nDTEND;TZID=America/New_York:20270315T100000');
  const result = audit(source, source.replaceAll('TZID=', 'tzid='));
  assert.equal(result.status, 'preserved');
  assert.equal(result.after[0].start, '2027-03-15T13:00:00.000Z');
  assert.equal(result.after[0].end, '2027-03-15T14:00:00.000Z');
});

test('recurring DTEND preserves exact elapsed duration over DST', () => {
  const source = event('DTSTART;TZID=America/New_York:20270313T010000\nDTEND;TZID=America/New_York:20270313T040000\nRRULE:FREQ=DAILY;COUNT=3');
  const result = audit(source, source);
  assert.equal(result.status, 'preserved');
  assert.deepEqual(result.before.map(({ start, end }) => [start, end]), [
    ['2027-03-13T06:00:00.000Z', '2027-03-13T09:00:00.000Z'],
    ['2027-03-14T06:00:00.000Z', '2027-03-14T09:00:00.000Z'],
    ['2027-03-15T05:00:00.000Z', '2027-03-15T08:00:00.000Z'],
  ]);
});

test('explicit override DTEND takes precedence over the master duration', () => {
  const source = event('DTSTART;TZID=America/New_York:20270313T010000\nDTEND;TZID=America/New_York:20270313T040000\nRRULE:FREQ=DAILY;COUNT=3');
  const alternate = source.replace('END:VCALENDAR',
    'BEGIN:VEVENT\nUID:a\nRECURRENCE-ID;TZID=America/New_York:20270314T010000\nDTSTART;TZID=America/New_York:20270314T010000\nDTEND;TZID=America/New_York:20270314T040000\nEND:VEVENT\nEND:VCALENDAR');
  const result = audit(source, alternate);
  assert.equal(result.status, 'changed');
  assert.equal(result.before[1].end, '2027-03-14T09:00:00.000Z');
  assert.equal(result.after[1].end, '2027-03-14T08:00:00.000Z');
});

test('supported RRULE tokens and statuses ignore case and numeric padding', () => {
  const source = event('DTSTART:20270310T090000Z\nRRULE:FREQ=DAILY;COUNT=2\nSTATUS:CONFIRMED\nSUMMARY:Workshop');
  const variant = source.replace('FREQ=DAILY;COUNT=2', 'fReQ=daily;count=002;interval=01')
    .replace('STATUS:CONFIRMED', 'STATUS:confirmed');
  assert.equal(audit(source, variant).status, 'preserved');
  assert.equal(audit(source, variant.replace('Workshop', 'workshop')).status, 'changed');
  const withOverride = input => input.replace('END:VCALENDAR',
    'BEGIN:VEVENT\nUID:a\nRECURRENCE-ID:20270311T090000Z\nSTATUS:CANCELLED\nEND:VEVENT\nEND:VCALENDAR');
  const overridden = audit(withOverride(source), withOverride(variant).replace('STATUS:CANCELLED', 'STATUS:cancelled'));
  assert.equal(overridden.status, 'preserved');
  assert.equal(overridden.after.length, 1);
});

test('normalizing RRULE keeps duplicate and invalid bounds guards', () => {
  const source = event('DTSTART:20270310T090000Z\nRRULE:FREQ=WEEKLY;COUNT=2');
  for (const rule of ['FREQ=WEEKLY;freq=weekly;COUNT=2', 'FREQ=WEEKLY;COUNT=00',
    'FREQ=WEEKLY;COUNT=10001', 'FREQ=WEEKLY;COUNT=2;INTERVAL=',
    'FREQ=WEEKLY;COUNT=2;INTERVAL=00', 'FREQ=WEEKLY;COUNT=2;INTERVAL=9999999999999999999999']) {
    assert.equal(audit(source, source.replace('FREQ=WEEKLY;COUNT=2', rule)).status, 'unverifiable', rule);
  }
  assert.equal(audit(source, source.replace('FREQ=WEEKLY;COUNT=2', 'freq=weekly;count=02;interval=0001')).status, 'preserved');
});

test('iCalendar TEXT escapes are decoded once during occurrence comparison', () => {
  const fields = String.raw`SUMMARY:Planning\\review
DESCRIPTION:First line\nSecond line
LOCATION:Main hall\, east\; level 2`;
  const source = event('DTSTART:20270310T090000Z\n' + fields);
  const same = source.replace(String.raw`\nSecond`, String.raw`\NSecond`);
  const result = audit(source, same);
  assert.equal(result.status, 'preserved');
  assert.deepEqual(result.after[0].fields, {
    SUMMARY: 'Planning\\review',
    DESCRIPTION: 'First line\nSecond line',
    LOCATION: 'Main hall, east; level 2',
  });
  assert.equal(audit(source, source.replace(String.raw`\nSecond`, String.raw`\\nSecond`)).status, 'changed');
  assert.equal(audit(source, source.replace('Second line', 'second line')).status, 'changed');
  assert.equal(audit(source, source.replace(String.raw`\nSecond`, String.raw`\qSecond`)).status, 'unverifiable');
});

test('recurrence override TEXT decodes independently of inherited fields', () => {
  const master = event('DTSTART:20270310T090000Z\nRRULE:FREQ=DAILY;COUNT=2\nDESCRIPTION:Original');
  const source = master.replace('END:VCALENDAR',
    'BEGIN:VEVENT\nUID:a\nRECURRENCE-ID:20270311T090000Z\nDTSTART:20270311T090000Z\nDESCRIPTION:New\\NLine\nEND:VEVENT\nEND:VCALENDAR');
  const result = audit(source, source.replace('New\\NLine', 'New\\nLine'));
  assert.equal(result.status, 'preserved');
  assert.deepEqual(result.after.map(occurrence => occurrence.fields.DESCRIPTION), ['Original', 'New\nLine']);
});

test('explicit DATE-TIME preserves UTC and IANA TZID instants', () => {
  for (const [parameter, suffix] of [['', 'Z'], [';TZID=America/New_York', '']]) {
    const source = event('DTSTART' + parameter + ':20270310T090000' + suffix +
      '\nDTEND' + parameter + ':20270310T093000' + suffix);
    const explicit = source.replace('DTSTART', 'DTSTART;VALUE=DATE-TIME')
      .replace('20270310T090000' + suffix + '\nDTEND' + parameter + ':',
        '20270310T090000' + suffix + '\nDTEND' + parameter + ';value=date-time:');
    assert.equal(audit(source, explicit).status, 'preserved');
  }
});

test('DATE-TIME does not relax UTC, duplicate or other parameter guards', () => {
  const source = event('DTSTART:20270310T090000Z');
  for (const suffix of [';VALUE=DATE', ';VALUE=DATE-TIME;value=date-time',
    ';VALUE=DATE-TIME;TZID=America/New_York', ';VALUE=DATE-TIME;X-OTHER=1']) {
    assert.equal(audit(source, source.replace('DTSTART:', 'DTSTART' + suffix + ':')).status, 'unverifiable');
  }
});

test('quoted IANA TZID preserves occurrence start and end', () => {
  const source = event('DTSTART;TZID=America/New_York:20270310T090000\nDTEND;TZID=America/New_York:20270310T093000');
  const quoted = source.replaceAll('TZID=America/New_York', 'TZID="America/New_York"');
  assert.equal(audit(source, quoted).status, 'preserved');
  for (const bad of ['"America/New_York', 'America/New_York"', '""America/New_York""',
    '"America/New_York";TZID=America/New_York', '"Not/A_Zone"', '""']) {
    assert.equal(audit(source, source.replaceAll('TZID=America/New_York', 'TZID=' + bad)).status, 'unverifiable');
  }
  const utc = event('DTSTART:20270310T090000Z');
  assert.equal(audit(utc, utc.replace('DTSTART:', 'DTSTART;TZID="America/New_York":')).status, 'unverifiable');
});

test('an impossible start without DTEND cannot roll into March', () => {
  for (const rule of ['', '\nRRULE:FREQ=DAILY;COUNT=2']) {
    const invalid = event('DTSTART:20270230T120000Z' + rule);
    const result = audit(invalid, invalid.replace('20270230', '20270302'));
    assert.equal(result.status, 'unverifiable');
    assert.match(result.reason, /Invalid date-time/);
  }
});

test('all-day dates direct reviewers to the raw comparison', () => {
  const source = event('DTSTART;VALUE=DATE:20270302');
  const result = audit(source, source);
  assert.equal(result.status, 'unverifiable');
  assert.match(result.reason, /All-day DATE.*raw comparison.*Event fields/);
});

test('an alarm UID does not compete with the event UID', () => {
  const source = event('DTSTART:20270310T090000Z\nBEGIN:VALARM\nUID:reminder\nACTION:DISPLAY\nTRIGGER:-PT5M\nDESCRIPTION:Reminder\nEND:VALARM');
  const result = audit(source, source);
  assert.equal(result.uid, 'a');
  assert.equal(result.status, 'unverifiable');
  assert.match(result.reason, /component/);
});
