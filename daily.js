export function dailyModel(day, snapshot, now) {
  const start = Date.parse(day.start), end = Date.parse(day.end);
  const current = day.day === snapshot.today;
  const lastSeen = Date.parse(snapshot.last_seen), expires = Date.parse(snapshot.expires_at);
  const online = now < expires;
  const second = ms => Math.floor(ms / 1000);
  const windows = [];
  for (const row of day.windows) {
    const left = Date.parse(row.start);
    const active = row.active && online && current && now < end;
    const confirmed = Date.parse(row.last);
    const right = row.active && online ? Math.min(end,Math.max(confirmed,now)) : confirmed;
    if (right < left) continue;
    windows.push({id:row.id,start:left,end:right,active,seconds:Math.max(0,second(right)-second(left))});
  }
  const reconstructed = (day.reconstructed ?? []).map(span=>({start:Date.parse(span.start),end:Date.parse(span.end)}));
  const gaps = day.gaps.map(gap=>({start:Date.parse(gap.start),end:Date.parse(gap.end)}));
  if (current && Number.isFinite(lastSeen) && !online && now>Math.max(start,lastSeen)) {
    const left=Math.max(start,lastSeen), right=Math.min(end,now);
    const lastGap=gaps.at(-1);
    if(lastGap && lastGap.end>=left)lastGap.end=Math.max(lastGap.end,right);
    else gaps.push({start:left,end:right});
  }
  return {start,end,current,windows,gaps,reconstructed,total:windows.reduce((sum,row)=>sum+row.seconds,0),now};
}
