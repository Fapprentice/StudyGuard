// Civil-time recurrence, without changing the process time zone. Gaps advance by the
// transition gap; overlaps choose their earlier occurrence (Temporal-compatible).
function bad(code) { throw Object.assign(new Error(code), {code}); }
const day = 86400000;
export function validateRecurrence(value) {
  if (value === null) return null;
  if (!value || typeof value !== 'object' || Array.isArray(value) ||
      Object.keys(value).sort().join(',') !== 'frequency,timeZone' ||
      !['daily','weekdays','weekly'].includes(value.frequency) ||
      typeof value.timeZone !== 'string' || !/^[A-Za-z0-9_+\-/]{1,80}$/.test(value.timeZone)) bad('invalid_recurrence');
  try { new Intl.DateTimeFormat('en-GB',{timeZone:value.timeZone}); }
  catch(e) { if (e instanceof RangeError) bad('invalid_timezone'); throw e; }
  return {frequency:value.frequency,timeZone:value.timeZone};
}
export function nextDue(anchor, current, now, rule) {
  validateRecurrence(rule);
  if (![anchor,current,now].every(x=>Number.isSafeInteger(x) && x>=0)) bad('invalid_due');
  const fmt=new Intl.DateTimeFormat('en-GB',{timeZone:rule.timeZone,calendar:'iso8601',numberingSystem:'latn',hourCycle:'h23',
    year:'numeric',month:'2-digit',day:'2-digit',hour:'2-digit',minute:'2-digit',second:'2-digit'});
  const civil=ms=>{
    const p=Object.fromEntries(fmt.formatToParts(new Date(ms)).filter(x=>x.type!=='literal').map(x=>[x.type,Number(x.value)]));
    return Date.UTC(p.year,p.month-1,p.day,p.hour,p.minute,p.second,((ms%1000)+1000)%1000);
  };
  const instant=wall=>{
    const offsets=new Set([-2,-1,0,1,2].map(n=>{const t=wall+n*day;return civil(t)-t;}));
    const candidates=[...offsets].map(offset=>wall-offset).sort((a,b)=>a-b);
    const exact=candidates.find(ms=>civil(ms)===wall);
    if(exact!==undefined) return exact;
    const later=candidates.filter(ms=>civil(ms)>wall).sort((a,b)=>civil(a)-civil(b)||a-b);
    if(!later.length) bad('invalid_civil_time');
    return later[0];
  };
  const start=civil(anchor), pivot=Math.max(current,now), currentDay=Math.floor(civil(current)/day);
  // Always move out of the current scheduled local date. Late completion jumps near
  // the current day rather than iterating over a backlog of missed instances.
  const startDay=Math.floor(start/day), candidateDay=Math.max(currentDay+1,Math.floor(civil(pivot)/day));
  for(let i=0;i<15;i++){
    const d=candidateDay+i, dow=new Date(d*day).getUTCDay();
    if(rule.frequency==='weekly' && (d-startDay)%7!==0) continue;
    if(rule.frequency==='weekdays' && (dow===0||dow===6)) continue;
    const ms=instant(d*day + start-startDay*day);
    if(ms>4102444799999) bad('future_due_out_of_range');
    if(ms>pivot) return ms;
  }
  bad('invalid_civil_time');
}
