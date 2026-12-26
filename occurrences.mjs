// Bounded, deliberately small RFC 5545 subset. All unsupported semantics block conclusions.
import { isDeepStrictEqual } from 'node:util';
const known = new Set(['UID','DTSTART','DTEND','SUMMARY','DESCRIPTION','LOCATION','STATUS','RRULE','EXDATE','RECURRENCE-ID','DTSTAMP','LAST-MODIFIED','CREATED','SEQUENCE']);
export const MAX_INPUT_BYTES = 1024 * 1024;
const MAX_OCCURRENCE_BYTES = 1024 * 1024;
export function checkCalendarSizes(before, after) {
  if (Buffer.byteLength(before, 'utf8') + Buffer.byteLength(after, 'utf8') > MAX_INPUT_BYTES) throw Error('Calendar input budget exceeded');
}

export function calendarLines(text) {
  // Latin-1 maps each byte one-to-one so a fold can split a UTF-8 sequence.
  const unfold = value => value.replace(/\r?\n[ \t]/g, '');
  const decoded = Buffer.isBuffer(text)
    ? Buffer.from(unfold(text.toString('latin1')), 'latin1').toString('utf8')
    : unfold(text);
  const lines = decoded.replace(/^\uFEFF/, '').split(/\r?\n/);
  const components = [];
  let completeCalendar = false;
  for (let index = 0; index < lines.length; index++) {
    const line = lines[index];
    const marker = /^(BEGIN|END):([a-z0-9-]+)$/i.exec(line);
    if (!marker) {
      if (/^(BEGIN|END)(?:[:;]|$)/i.test(line)) throw Error('Invalid calendar component delimiter');
      if (!components.length && line.trim()) throw Error('Input must contain a complete VCALENDAR export');
      continue;
    }
    const action = marker[1].toUpperCase(), component = marker[2].toUpperCase();
    lines[index] = `${action}:${component}`;
    if (action === 'BEGIN') {
      if (component === 'VCALENDAR' ? components.length : !components.length) throw Error('Invalid VCALENDAR nesting');
      if (component === 'VEVENT' && components.length !== 1) throw Error('VEVENT must be directly inside VCALENDAR');
      components.push(component);
    } else {
      if (components.pop() !== component) throw Error('Mismatched calendar component delimiters');
      if (component === 'VCALENDAR') completeCalendar = true;
    }
  }
  if (!completeCalendar || components.length) throw Error('Input must contain a complete VCALENDAR export');
  return lines;
}

class BudgetExceeded extends Error {}
const parts = (line) => { const i=line.indexOf(':'); if(i<0) throw Error('Malformed property'); const [name,...parameters]=line.slice(0,i).split(';'); return {name:name.toUpperCase(),parameters,value:line.slice(i+1)}; };
function instant(value, parameters, formatters) {
  if (/^\d{8}$/.test(value)) throw Error('All-day DATE values are unsupported in occurrence audits. See the raw comparison under Event fields.');
  const n = value.match(/^(\d{4})(\d\d)(\d\d)T(\d\d)(\d\d)(\d\d)Z?$/);
  if (!n) throw Error('Only second-resolution date-times are supported');
  const target = Date.UTC(+n[1], +n[2]-1, +n[3], +n[4], +n[5], +n[6]);
  if(new Date(target).toISOString().slice(0,19).replace(/[-:]/g,'') !== value.slice(0,15)) throw Error('Invalid date-time');
  const dateTimeParameters = parameters.filter(parameter => !/^VALUE=DATE-TIME$/i.test(parameter));
  if (parameters.length - dateTimeParameters.length > 1) throw Error('Duplicate date-time value parameter');
  if(value.endsWith('Z')) { if(dateTimeParameters.length) throw Error('UTC date-time has parameters'); return target; }
  if(dateTimeParameters.length !== 1 || !/^TZID=/i.test(dateTimeParameters[0])) throw Error('Floating or unsupported date-time');
  const tzid=dateTimeParameters[0].slice(5);
  const zone=tzid.replace(/^"([^"]+)"$/, '$1');
  let fmt = formatters.get(zone);
  if (!fmt) {
    try { fmt=new Intl.DateTimeFormat('en-CA',{timeZone:zone,year:'numeric',month:'2-digit',day:'2-digit',hour:'2-digit',minute:'2-digit',second:'2-digit',hourCycle:'h23'}); } catch { throw Error('Unknown time zone: '+zone); }
    formatters.set(zone, fmt);
  }
  const local = t => { const p=Object.fromEntries(fmt.formatToParts(new Date(t)).map(x=>[x.type,x.value])); return Date.UTC(+p.year,+p.month-1,+p.day,+p.hour,+p.minute,+p.second); };
  const offsets=new Set(); for(let h=-36;h<=36;h+=6) { const t=target+h*3600000; offsets.add(local(t)-t); }
  const matches=[...offsets].map(o=>target-o).filter(t=>local(t)===target);
  if(matches.length!==1) throw Error('Ambiguous or nonexistent local time');
  return matches[0];
}
function parse(lines) {
  const events=[]; let e=null, depth=0;
  for(const line of lines) {
    if(line==='BEGIN:VEVENT') { if(e) throw Error('Nested event'); e=[]; continue; }
    if(!e) continue;
    if(line.startsWith('BEGIN:')) { depth++; e.push({name:'UNSUPPORTED-COMPONENT',value:line,parameters:[]}); continue; }
    if(line.startsWith('END:') && depth) { depth--; continue; }
    if(line==='END:VEVENT') { events.push(e); e=null; continue; }
    if(!depth && line) e.push(parts(line));
  }
  if(e) throw Error('Unterminated event'); return events;
}
const one=(e,name,required=false)=> { const p=e.filter(x=>x.name===name); if(p.length>1 || (required && p.length!==1)) throw Error('Invalid or repeated '+name); return p[0]; };
function shifted(p,days) { const match=p.value.match(/^(\d{8})T(\d{6})(Z?)$/); if(!match) throw Error('Unsupported date-time'); const d=new Date(Date.UTC(+match[1].slice(0,4),+match[1].slice(4,6)-1,+match[1].slice(6,8)+days)); return {...p,value:d.toISOString().slice(0,10).replace(/-/g,'')+'T'+match[2]+match[3]}; }
const upperToken = value => value.replace(/[a-z]/g, c => c.toUpperCase());
function statusValue(property, reason) {
  if (!property) return undefined;
  const value = upperToken(property.value);
  if (property.parameters.length || !['CONFIRMED', 'TENTATIVE', 'CANCELLED'].includes(value)) throw Error(reason);
  return value;
}
function textValue(value) {
  return value.replace(/\\([\s\S])?/g, (_, escaped) => {
    if (escaped === 'n' || escaped === 'N') return '\n';
    if (escaped === '\\' || escaped === ',' || escaped === ';') return escaped;
    throw Error('Unsupported TEXT escape');
  });
}
function expand(group, start, end, budget, time) {
  if(group.some(e=>e.some(p=>!known.has(p.name)))) throw Error('Unsupported event property or component');
  const masters=group.filter(e=>!one(e,'RECURRENCE-ID')); if(masters.length!==1) throw Error('Missing or duplicate master');
  const master=masters[0], dt=one(master,'DTSTART',true), finish=one(master,'DTEND');
  // Validate the original wall time before shifting can normalize an invalid date.
  const first=time(dt), duration=finish ? time(finish)-first : null;
  if(duration!==null && duration<0) throw Error('Negative duration');
  const fields={}; for(const k of ['SUMMARY','DESCRIPTION','LOCATION']) { const p=one(master,k); if(p) { if(p.parameters.length) throw Error('Unsupported property parameters'); fields[k]=textValue(p.value); } }
  const status=statusValue(one(master,'STATUS'), 'Unsupported status');
  const rr=one(master,'RRULE'); let count=1, step=1;
  if (rr) {
    if (rr.parameters.length) throw Error('Unsupported RRULE parameters');
    const entries = rr.value.split(';').map(part => part.split('='));
    if (entries.some(entry => entry.length !== 2)) throw Error('Malformed RRULE');
    const rule = Object.fromEntries(entries.map(([name, value]) => [upperToken(name), value]));
    const frequency = upperToken(rule.FREQ ?? '');
    if (entries.length !== Object.keys(rule).length ||
        Object.keys(rule).some(name => !['FREQ', 'COUNT', 'INTERVAL'].includes(name)) ||
        !['DAILY', 'WEEKLY'].includes(frequency) || !/^\d+$/.test(rule.COUNT ?? '')) {
      throw Error('Only DAILY/WEEKLY COUNT rules are supported');
    }
    count = Number(rule.COUNT);
    const interval = rule.INTERVAL ?? '1';
    step = (frequency === 'WEEKLY' ? 7 : 1) * Number(interval);
    if (!/^\d+$/.test(interval) || step < 1 || !Number.isSafeInteger(step) ||
        count < 1 || count > 10000 || !Number.isSafeInteger((count - 1) * step)) {
      throw Error('Invalid recurrence bounds');
    }
  }
  const excluded=new Set(); for(const p of master.filter(x=>x.name==='EXDATE')) for(const v of p.value.split(',')) excluded.add(time({...p,value:v}));
  const overrides=new Map(); for(const e of group.filter(x=>x!==master)) { if(e.some(p=>['RRULE','EXDATE'].includes(p.name))) throw Error('Unsupported recurrence on override'); const id=time(one(e,'RECURRENCE-ID',true)); if(overrides.has(id)) throw Error('Duplicate recurrence override'); overrides.set(id,e); }
  const found=new Set(), occurrences=[];
  for(let i=0;i<count;i++) { const original=i===0 ? first : time(shifted(dt,i*step)); const over=overrides.get(original); if(over) found.add(original); if(excluded.has(original) && over) throw Error('Conflicting exclusion and override'); if(excluded.has(original)) continue;
    let actual=original, f=fields, dur=duration, state=status;
    if(over) { const st=statusValue(one(over,'STATUS'), 'Unsupported override status'); if(!st && status) throw Error('Override omits status while master specifies status; effective status is uncertain'); state=st; if(state!=='CANCELLED') { actual=time(one(over,'DTSTART',true)); const finish=one(over,'DTEND'); dur=finish ? time(finish)-actual : duration; f={...fields}; for(const k of ['SUMMARY','DESCRIPTION','LOCATION']) { const p=one(over,k); if(p) { if(p.parameters.length) throw Error('Unsupported property parameters'); f[k]=textValue(p.value); } } } }
    if(state==='CANCELLED') continue; if(dur!==null && dur<0) throw Error('Negative duration'); if(actual>=start && actual<end) { const occurrence={original:new Date(original).toISOString(),start:new Date(actual).toISOString(),end:dur===null?null:new Date(actual+dur).toISOString(),status:state||null,fields:f}; budget.remaining-=Buffer.byteLength(JSON.stringify(occurrence),'utf8')+1; if(budget.remaining<0) throw new BudgetExceeded('Occurrence output budget exceeded'); occurrences.push(occurrence); }
  }
  if([...overrides.keys()].some(k=>!found.has(k))) throw Error('Orphan recurrence override');
  return occurrences.sort((a,b)=>a.original.localeCompare(b.original));
}
export function auditOccurrences(before,after,startDate,endDate) {
  checkCalendarSizes(before,after);
  if(!/^\d{4}-\d\d-\d\d$/.test(startDate)||!/^\d{4}-\d\d-\d\d$/.test(endDate)) throw Error('Window must use YYYY-MM-DD');
  const start=Date.parse(startDate+'T00:00:00Z'), end=Date.parse(endDate+'T00:00:00Z'); if(!Number.isFinite(start)||!Number.isFinite(end)||start>=end||new Date(start).toISOString().slice(0,10)!==startDate||new Date(end).toISOString().slice(0,10)!==endDate) throw Error('Invalid window');
  const leftLines = calendarLines(before), rightLines = calendarLines(after);
  if(leftLines.includes('BEGIN:VTIMEZONE') || rightLines.includes('BEGIN:VTIMEZONE')) return {window:{start:startDate,endExclusive:endDate,timezone:'UTC'},findings:[{status:'unverifiable',reason:'Embedded VTIMEZONE definitions are not interpreted'}]};
  const group=lines=> { const m=new Map(); for(const e of parse(lines)) { const uid=one(e,'UID'); if(!uid || uid.parameters.length || !uid.value.trim()) { m.set(Symbol(),[e]); continue; } m.set(uid.value,[...(m.get(uid.value)||[]),e]); } return m; }; const a=group(leftLines),b=group(rightLines), findings=[], budget={remaining:MAX_OCCURRENCE_BYTES};
  // Reuse formatters only within this audit. Offsets still depend on each date.
  const formatters = new Map();
  function time(p) {
    if (!p) throw Error('Missing date-time');
    return instant(p.value, p.parameters, formatters);
  }
  for(const uid of new Set([...a.keys(),...b.keys()])) { if(typeof uid!=='string'||!a.has(uid)||!b.has(uid)) { findings.push({uid:typeof uid==='string'?uid:null,status:'unverifiable',reason:'Unmatched or missing UID; rewritten identities require review'}); continue; }
    const previous=budget.remaining;
    try { const left=expand(a.get(uid),start,end,budget,time),right=expand(b.get(uid),start,end,budget,time); findings.push({uid,status:isDeepStrictEqual(left,right)?'preserved':'changed',before:left,after:right}); } catch(e) { if(e instanceof BudgetExceeded) throw e; budget.remaining=previous; findings.push({uid,status:'unverifiable',reason:e.message}); }
  }
  return {window:{start:startDate,endExclusive:endDate,timezone:'UTC'},findings};
}
