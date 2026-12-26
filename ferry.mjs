#!/usr/bin/env node
// Compare local calendar exports within the documented evidence scope.
import { readSync, writeFileSync, openSync, closeSync, fstatSync, lstatSync, unlinkSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { pathToFileURL } from 'node:url';
import { auditOccurrences, calendarLines, checkCalendarSizes, MAX_INPUT_BYTES } from './occurrences.mjs';

function readCalendar(path, remaining) {
  const fd=openSync(path,'r');
  try {
    const bytes=Buffer.alloc(remaining+1); let used=0, n;
    while(used<bytes.length && (n=readSync(fd,bytes,used,bytes.length-used,null))>0) used+=n;
    if(used>remaining) throw Error('Calendar input budget exceeded');
    return bytes.subarray(0,used);
  } finally { closeSync(fd); }
}

const supported = new Set(['UID','SUMMARY','DESCRIPTION','LOCATION','DTSTART','DTEND','STATUS']);
const ignored = new Set(['DTSTAMP','LAST-MODIFIED','CREATED','SEQUENCE']);
export function parse(text) {
  const events = []; let event = null, depth = 0;
  for (const line of calendarLines(text)) {
    if (line === 'BEGIN:VEVENT') { if (event) throw Error('Nested VEVENT'); event = { fields: {}, unknown: [] }; depth = 0; continue; }
    if (!event) continue;
    if (line.startsWith('BEGIN:')) { depth++; event.unknown.push(line); continue; }
    if (line.startsWith('END:') && depth) { depth--; continue; }
    if (line === 'END:VEVENT') { events.push(event); event = null; continue; }
    const colon = line.indexOf(':'); if (colon < 1) { if (line) event.unknown.push(line); continue; }
    const name = line.slice(0, colon).split(';')[0];
    const key = name.toUpperCase();
    if (depth || !supported.has(key)) { if (!ignored.has(key)) event.unknown.push(line); continue; }
    const rest = line.slice(name.length);
    (event.fields[key] ??= []).push(key + (key === 'DTSTART' || key === 'DTEND'
      ? rest.replace(/^;TZID=/i, ';TZID=') : rest));
  }
  if (event) throw Error('Unterminated VEVENT');
  return events;
}
// Keep original values available for HTML without changing the JSON schema.
const rawValues = new WeakMap();
export function compare(before, after) {
  checkCalendarSizes(before, after);
  const left = parse(before), right = parse(after), findings = [];
  const index = events => {
    const m = new Map();
    for (const event of events) {
      const uid = event.fields.UID?.[0];
      // Raw fields include the property name. Check the value but keep the literal key.
      if (!uid || !uid.slice(uid.indexOf(':') + 1).trim()) {
        findings.push({status:'unverifiable', reason:'Event without UID'});
        continue;
      }
      m.set(uid, [...(m.get(uid) || []), event]);
    }
    return m;
  };
  const a = index(left), b = index(right);
  for (const uid of new Set([...a.keys(), ...b.keys()])) {
    const x = a.get(uid) || [], y = b.get(uid) || [];
    if (x.length > 1 || y.length > 1) { findings.push({status:'unverifiable', uid, reason:'Duplicate UID or recurrence exceptions require manual review'}); continue; }
    if (!x.length || !y.length) { findings.push({status:'unverifiable', uid, reason: x.length ? 'Only in before; UID may have changed' : 'Only in after; UID may have changed'}); continue; }
    const unknown = [...x[0].unknown, ...y[0].unknown];
    const changes = [...supported].filter(k => JSON.stringify(x[0].fields[k] || []) !== JSON.stringify(y[0].fields[k] || []));
    const finding = {status: changes.length ? 'changed' : unknown.length ? 'unverifiable' : 'preserved', uid, changedFields: changes, unknownProperties: unknown};
    if (changes.length) rawValues.set(finding, [x[0].fields, y[0].fields]);
    findings.push(finding);
  }
  // Fingerprint the decoded input with its original line folds.
  const inputSha256 = [before,after].map(s => createHash('sha256').update(s.toString('utf8')).digest('hex'));
  return {version:1, inputSha256, counts:{before:left.length,after:right.length}, findings, limitations:['Raw field comparison only; timezone representations are not normalized.', 'Recurrences, exceptions, alarms and unknown properties are not interpreted.', 'Two exports cannot prove source completeness.']};
}
const escape = value => String(value).replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;');

function comparison(label, before, after) {
  const show = value => value == null ? '<em>Missing</em>' : value === '' ? '<em>Empty</em>' : escape(value);
  return `<h4>${escape(label)}</h4><div class="pair"><div><b>Before</b>${show(before)}</div><div><b>After</b>${show(after)}</div></div>`;
}

function renderFinding(finding) {
  const {uid, status, reason, changedFields, unknownProperties} = finding;
  let body = reason ? `<p>${escape(reason)}</p>` : '';
  if (unknownProperties?.length) body += '<p>Additional unsupported properties require review.</p>';
  const values = rawValues.get(finding);
  for (const key of changedFields ?? []) {
    if (!values) body += `<p>${escape(key)} changed</p>`;
    else {
      // Retain parameters such as TZID, which may be the only change.
      const sides = values.map(fields => fields[key]?.map(line =>
        line.startsWith(key + ':') ? line.slice(key.length + 1) : line).join('\n'));
      body += comparison(key, ...sides);
    }
  }
  if (finding.before && status === 'changed') {
    const describe = list => list.map(item => [
      item.start, item.original && item.original !== item.start && 'Originally scheduled for ' + item.original,
      item.end && 'Ends ' + item.end, item.status,
      ...Object.entries(item.fields).map(([key,value]) => key + ': ' + value)
    ].filter(Boolean).join('\n')).join('\n\n') || 'No occurrences in this window';
    body += `<details><summary>Compare occurrences</summary>${comparison('Times in UTC',describe(finding.before),describe(finding.after))}</details>`;
  }
  return `<article><h3>${escape(uid || 'Unknown event')} · ${escape(status)}</h3>${body}</article>`;
}

export function html(report) {
  const section = (title, findings) => `<h2>${escape(title)}</h2><p>${summarize(findings)}</p>${findings.map(renderFinding).join('')}`;
  const audit = report.occurrenceAudit;
  return `<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>Ferry calendar migration report</title>
<style>
body{font:1rem/1.5 system-ui;max-width:58rem;padding:1rem;margin:auto;color:#183733;overflow-wrap:anywhere}
article{border-top:1px solid #bcd4d0;padding-bottom:1rem}h4{margin:0 0 .5rem}
.pair{display:grid;grid-template-columns:1fr 1fr;gap:.75rem}
.pair div{background:#edf5f3;padding:1rem;white-space:pre-wrap}b{display:block}summary{cursor:pointer}
@media(max-width:36rem){.pair{grid-template-columns:1fr}}
</style>
<h1>Ferry calendar migration report</h1>
<p>Events: ${escape(report.counts.before)} before, ${escape(report.counts.after)} after.</p>
<p>Review unverifiable findings. Coverage is limited to the supplied exports, supported fields and selected occurrence window. Keep your originals.</p>
${section('Event fields', report.findings)}
${audit ? section(`Occurrences · ${audit.window.start} to ${audit.window.endExclusive} (exclusive, UTC)`, audit.findings) : ''}
<h2>Limitations</h2><ul>${report.limitations.map(note => `<li>${escape(note)}</li>`).join('')}</ul></html>`;
}
// Reserve both names exclusively before writing. Existing files, symlinks, hard links,
// and case-insensitive aliases all fail at the filesystem boundary without truncation.
export function writeReports(output, report) {
  const reserved=[];
  try {
    for (const path of [output, output + '.html']) {
      const fd=openSync(path,'wx');
      reserved.push({path,fd,identity:fstatSync(fd)});
    }
    writeFileSync(reserved[0].fd,JSON.stringify(report,null,2)+'\n');
    writeFileSync(reserved[1].fd,html(report));
  } catch (error) {
    for (const item of reserved) { closeSync(item.fd); item.fd=null; }
    for (const item of reserved) {
      // Do not unlink a path replaced by another process after our reservation.
      try { const current=lstatSync(item.path); if(current.isFile() && current.dev===item.identity.dev && current.ino===item.identity.ino) unlinkSync(item.path); } catch { /* best effort if concurrently removed */ }
    }
    throw error;
  } finally { for (const item of reserved) if(item.fd!==null) closeSync(item.fd); }
}
function summarize(findings) {
  const counts = {changed: 0, preserved: 0, unverifiable: 0};
  for (const finding of findings) counts[finding.status]++;
  return Object.entries(counts).map(([status, count]) => `${count} ${status}`).join(', ');
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const [before, after, output, start, end] = process.argv.slice(2);
  if (!before || !after || !output || !start || !end) { console.error('Usage: node ferry.mjs BEFORE.ics AFTER.ics REPORT.json START_DATE END_EXCLUSIVE'); process.exitCode = 2; }
  else try {
    const left = readCalendar(before, MAX_INPUT_BYTES);
    const right = readCalendar(after, MAX_INPUT_BYTES - left.length);
    const report = compare(left, right);
    report.occurrenceAudit = auditOccurrences(left, right, start, end);
    writeReports(output, report);
    const fields = new Set(report.findings.flatMap(f => f.changedFields ?? []));
    console.log(`Events: ${report.counts.before} before, ${report.counts.after} after`);
    console.log(`Raw findings: ${summarize(report.findings)}`);
    if (fields.size) console.log(`Changed fields: ${[...fields].join(', ')}`);
    console.log(`Occurrence findings (selected window): ${summarize(report.occurrenceAudit.findings)}`);
    console.log(`Wrote ${output} and ${output}.html`);
    console.error(`Open HTML report: ${pathToFileURL(output + '.html').href}`);
  } catch (e) { console.error(e.message); process.exitCode = 1; }
}
