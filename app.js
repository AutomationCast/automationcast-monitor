import {api, publishable} from './config.js';
const el = id => document.getElementById(id);
let session = null;
let timer;
let generation = 0;
let keepSession = false;
let rememberUntil = 0;
let refreshPending;
const sessionKey = 'automationcast-monitor-session';
const zoneKey = 'automationcast-monitor-zone';
const observed = ['cycles','chart','metrics','summary','timeline','timelineDay','online','presence','latest','ongoing'];
function storageGet(key) {
  try { return localStorage.getItem(key); } catch { return null; }
}
function storageSet(key,value) {
  try { if (value === null) localStorage.removeItem(key); else localStorage.setItem(key,value); } catch {}
}
function savedSession() {
  try {
    const saved = JSON.parse(storageGet(sessionKey));
    return typeof saved?.refresh === 'string' && saved.until > Date.now() ? saved : null;
  } catch { return null; }
}
function saveRefresh() {
  if (keepSession && session?.refresh_token)
    storageSet(sessionKey, JSON.stringify({refresh:session.refresh_token,until:rememberUntil}));
}
if ([...el('zone').options].some(option=>option.value===storageGet(zoneKey))) el('zone').value=storageGet(zoneKey);
function localDay(now,zone) {
  const parts = new Intl.DateTimeFormat('en-CA',{timeZone:zone,year:'numeric',month:'2-digit',day:'2-digit'}).formatToParts(now);
  return ['year','month','day'].map(type=>parts.find(p=>p.type===type).value).join('-');
}
function shiftDay(day,amount) {
  return new Date(Date.parse(day+'T00:00:00Z')+amount*86400000).toISOString().slice(0,10);
}
function filters() {
  const zone = el('zone').value;
  const today = localDay(new Date(),zone);
  const preset = el('period').value;
  el('from').max = el('to').max = today;
  if (preset === 'custom') {
    const start = el('from').value;
    const end = el('to').value;
    if (!start || !end || start>end || end>today || Date.parse(end)-Date.parse(start)>365*86400000) return null;
    return {zone,period_start:start,period_end:end};
  }
  const end = preset==='yesterday' ? shiftDay(today,-1) : today;
  return {zone,period_start:shiftDay(end,preset==='week'?-6:preset==='month'?-29:0),period_end:end};
}
const date = value => value ? new Date(value).toLocaleString('pt-BR', {timeZone:el('zone').value,timeZoneName:'short'}) : '—';
function duration(value) {
  const seconds = Math.max(0, Math.floor(Number(value) || 0));
  return [Math.floor(seconds / 3600), Math.floor(seconds / 60) % 60, seconds % 60]
    .map(n => String(n).padStart(2, '0')).join(':');
}
async function request(path, {method='GET', body, token} = {}) {
  const headers = {apikey:publishable};
  if (token) headers.Authorization = 'Bearer ' + token;
  if (body !== undefined) headers['Content-Type'] = 'application/json';
  const r = await fetch(api + path, {method,headers,body:JSON.stringify(body),cache:'no-store',
    signal:AbortSignal.timeout(8000)});
  if (!r.ok) {const error = new Error('Serviço indisponível ou acesso recusado.'); error.status = r.status; throw error;}
  return r.status === 204 ? null : r.json();
}
function reset(clearSaved=true) {
  session = null;
  keepSession = false;
  if (clearSaved) storageSet(sessionKey,null);
  generation++;
  clearTimeout(timer);
  el('monitor').hidden = el('logout').hidden = true;
  el('login').hidden = false;
  el('notice').textContent = '';
  for (const id of [...observed,'devices','equipment']) el(id).replaceChildren();
}
async function exchangeRefresh(refresh) {
  return request('/auth/v1/token?grant_type=refresh_token',{method:'POST',body:{refresh_token:refresh}});
}
async function refreshToken() {
  if (keepSession && Date.now() >= rememberUntil) {keepSession=false; storageSet(sessionKey,null);}
  if (session.expires_at * 1000 >= Date.now()+30000) return;
  if (!refreshPending) {
    const current=session;
    refreshPending=exchangeRefresh(savedSession()?.refresh ?? current.refresh_token).then(renewed=>{
      if(session===current){session=renewed; saveRefresh();}
    }).finally(()=>{refreshPending=null;});
  }
  await refreshPending;
}
function metric(label,value) {
  const box = document.createElement('div');
  const strong = document.createElement('strong');
  strong.textContent = value;
  box.append(label,strong);
  return box;
}
const reasons = {first_seen:'Primeira observação',new_boot:'Novo boot',same_boot_gap:'Lacuna no mesmo boot'};
function renderTimeline(data) {
  const track=el('timeline');
  track.replaceChildren();
  el('timelineDay').textContent='· '+data.period_end.split('-').reverse().join('/');
  const start=Date.parse(data.timeline.start), end=Date.parse(data.timeline.end);
  const pct=value=>Math.max(0,Math.min(100,(Date.parse(value)-start)*100/(end-start)));
  function span(kind,left,right,title) {
    const part=document.createElement('span');
    part.className=kind;
    part.style.left=left+'%';
    part.style.width=Math.max(0,right-left)+'%';
    part.title=title;
    track.append(part);
  }
  span('future',pct(data.timeline.observed_until),100,'Futuro');
  for (const piece of data.timeline.spans)
    span('seen',pct(piece.start),pct(piece.end),'Observado · '+date(piece.start)+' – '+date(piece.end));
  track.setAttribute('aria-label',data.timeline.spans.length+' intervalos de energização observada. Os demais são desconhecidos ou futuros.');
  const hours=el('timeline').nextElementSibling.children;
  for (let i=0;i<hours.length-1;i++)
    hours[i].textContent=new Intl.DateTimeFormat('pt-BR',{timeZone:el('zone').value,hour:'2-digit',minute:'2-digit'}).format(new Date(start+(end-start)*i/4));
}
function render(data) {
  el('equipment').textContent=data.device.label;
  el('online').textContent = data.connected ? 'Comunicação disponível' : 'Comunicação indisponível';
  el('online').toggleAttribute('data-offline', !data.connected);
  el('presence').textContent = data.connected ? 'Energização inferida' : 'Estado da bomba desconhecido';
  const age=data.last_seen ? duration((Date.parse(data.generated_at)-Date.parse(data.last_seen))/1000) : '—';
  el('latest').textContent='Último heartbeat · '+date(data.last_seen)+' · idade '+age;
  el('ongoing').textContent = data.current_started
    ? 'Duração observada no ciclo atual · ' + duration((Date.parse(data.last_seen)-Date.parse(data.current_started))/1000)
    : 'Sem ciclo atual confirmado pela comunicação';
  el('metrics').replaceChildren(
    metric('Hoje',duration(data.hours.daily)),metric('Semana',duration(data.hours.weekly)),
    metric('Mês',duration(data.hours.monthly)));
  el('summary').replaceChildren(metric('Maior ciclo no período',duration(data.longest_seconds)),
    metric('Sessões observadas',data.sessions),metric('Lacunas no mesmo boot',data.uncertain_gaps));
  renderTimeline(data);
  el('chart').replaceChildren(...data.days.map(({day,seconds})=>{
    const row = document.createElement('div'); row.className = 'day';
    const bar = document.createElement('progress'); bar.max = 86400; bar.value = seconds;
    bar.setAttribute('aria-label',day + ' · ' + duration(seconds));
    row.append(day.slice(5).split('-').reverse().join('/'),bar,duration(seconds));
    return row;
  }));
  el('cycles').replaceChildren(...data.cycles.map(c=>{
    const row = document.createElement('tr');
    for (const value of [date(c.start_at),c.active?'Em observação':date(c.last_at),duration(c.seconds),
      reasons[c.reason] + (c.next_reason ? ' · ' + reasons[c.next_reason] : c.active ? '' : ' · Comunicação perdida')])
      row.insertCell().textContent = value;
    return row;
  }));
}
async function poll() {
  const step = ++generation;
  clearTimeout(timer);
  try {
    if (!session || !el('devices').value) return;
    const period=filters();
    if (!period) {clearObservation(); el('notice').textContent='Escolha datas válidas dentro de 366 dias.'; return;}
    await refreshToken();
    if (step !== generation) return;
    const data = await request('/rest/v1/rpc/monitor_dashboard',{
      method:'POST',token:session.access_token,body:{equipment:el('devices').value,...period}});
    if (step !== generation) return;
    if (!data) {
      const selected = el('devices').selectedOptions[0];
      selected?.remove();
      clearObservation();
      if (el('devices').value) await poll();
      else {
        el('monitor').hidden = true;
        el('notice').textContent = 'Nenhum equipamento acessível. Seu acesso pode ter sido revogado.';
      }
      return;
    }
    render(data);
    el('notice').textContent = '';
  } catch (error) {
    if (step !== generation) return;
    if (error.status === 401 || error.status === 403) {
      reset();
      el('notice').textContent = 'Sessão encerrada. Entre novamente.';
    } else {
      el('notice').textContent = 'Consulta indisponível. Dados exibidos podem estar desatualizados.';
      el('online').textContent = 'Monitor sem atualização';
      el('online').setAttribute('data-offline','');
      el('presence').textContent = 'Estado da bomba desconhecido';
      el('ongoing').textContent = '';
    }
  } finally {
    if (session && el('devices').value && step === generation) timer = setTimeout(poll, 5000);
  }
}
async function showDevices() {
    const devices = await request('/rest/v1/devices?select=id,label,instruments!inner(id)&instruments.id=eq.presence&order=label',{token:session.access_token});
    el('devices').replaceChildren(...devices.map(({id,label})=>new Option(label,id)));
    el('login').hidden = true;
    el('monitor').hidden = !devices.length;
    el('logout').hidden = false;
    if (devices.length) poll();
    else el('notice').textContent = 'Nenhum equipamento vinculado a esta conta.';
}
el('login').onsubmit = async event => {
  event.preventDefault();
  const button = event.submitter;
  button.disabled = true;
  try {
    const body = Object.fromEntries(new FormData(el('login')));
    session = await request('/auth/v1/token?grant_type=password',{method:'POST',body});
    keepSession=el('remember').checked;
    rememberUntil=Date.now()+7*86400000;
    if (keepSession) saveRefresh();
    else storageSet(sessionKey,null);
    el('login').reset();
    await showDevices();
  } catch {
    reset();
    el('notice').textContent = 'Não foi possível entrar. Confira a credencial e a conexão.';
  } finally {button.disabled = false;}
};
function clearObservation() {
  for (const id of observed) el(id).replaceChildren();
}
el('devices').onchange = () => {
  clearObservation();
  poll();
};
el('logout').onclick = () => {
  const token = session?.access_token;
  reset();
  if (token) request('/auth/v1/logout?scope=local',{method:'POST',token}).catch(()=>{});
};
function changePeriod() {
  if (el('period').value==='custom') {
    const today=localDay(new Date(),el('zone').value);
    if (!el('from').value) el('from').value=today;
    if (!el('to').value) el('to').value=today;
  }
  for (const label of document.querySelectorAll('[data-custom]')) label.hidden=el('period').value!=='custom';
  clearObservation();
  poll();
}
el('period').onchange=el('from').onchange=el('to').onchange=changePeriod;
el('zone').onchange=()=>{storageSet(zoneKey,el('zone').value); changePeriod();};
const saved=savedSession();
if (saved) {
  el('login').hidden=true;
  exchangeRefresh(saved.refresh).then(async restored=>{
    session=restored; keepSession=true; rememberUntil=saved.until;
    saveRefresh();
    await showDevices();
  }).catch(error=>{
    reset(error.status===400 || error.status===401 || error.status===403);
    el('notice').textContent='A sessão salva não pôde ser retomada. Entre novamente.';
  });
} else storageSet(sessionKey,null);
if ('serviceWorker' in navigator) navigator.serviceWorker.register('./sw.js').catch(()=>{});
