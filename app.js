import {api, publishable} from './config.js';
import {dailyModel} from './daily.js';
const el = id => document.getElementById(id);
let session = null;
let timer;
let generation = 0;
let keepSession = false;
let rememberUntil = 0;
let refreshPending;
const sessionKey = 'automationcast-monitor-session';
const zoneKey = 'automationcast-monitor-zone';
const observed = ['cycles','chart','metrics','summary','timeline','dailyHours','online','presence','latest','ongoing','dailyRows','dailyTotals','dailySummary'];
let dailySnapshot, receivedAt, selectedWindow, dailyRequest, dailyKey, historyKey;
let readTiming;
const openPanels = document.querySelectorAll('.extra-panel');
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
async function request(path, {method='GET', body, token, signal} = {}) {
  const headers = {apikey:publishable};
  if (token) headers.Authorization = 'Bearer ' + token;
  if (body !== undefined) headers['Content-Type'] = 'application/json';
  const r = await fetch(api + path, {method,headers,body:JSON.stringify(body),cache:'no-store',
    signal:signal?AbortSignal.any([signal,AbortSignal.timeout(8000)]):AbortSignal.timeout(8000)});
  if (!r.ok) {const error = new Error('Serviço indisponível ou acesso recusado.'); error.status = r.status; throw error;}
  return r.status === 204 ? null : r.json();
}
function reset(clearSaved=true) {
  clearObservation();
  dailyRequest?.abort();
  el('dailyDate').value='';
  delete el('dailyDate').dataset.follow;
  el('engineering').hidden=true;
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
const reasons = {first_seen:'Primeira observação',new_boot:'Novo boot',timing:'Horários inconsistentes',same_boot_gap:'Lacuna no mesmo boot'};
function shortTime(ms, withSeconds=false) {
  return new Intl.DateTimeFormat('pt-BR',{timeZone:el('zone').value,hour:'2-digit',minute:'2-digit',
    ...(withSeconds ? {second:'2-digit'} : {})}).format(ms);
}
function plainDuration(seconds) {
  return duration(seconds).split(':').map(Number).flatMap((n,i)=>n||i===2&&seconds<60?[n+[' h',' min',' s'][i]]:[]).join(' ');
}
function timeAt(ms, model) { return ms===model.end?'24:00':shortTime(ms,true); }
function renderDaily() {
  if (!dailySnapshot) return;
  const data=dailySnapshot;
  const now=Date.parse(data.generated_at)+Math.max(0,performance.now()-receivedAt);
  const online=now<Date.parse(data.expires_at);
  const model=dailyModel(data.days[data.selected_day],data,now);
  const today=dailyModel(data.days[data.today],data,now);
  const yesterday=dailyModel(data.days[shiftDay(data.today,-1)],data,now);
  el('equipment').textContent=data.device.label;
  el('presence').textContent=online?'Provavelmente ligada':'Estado desconhecido';
  el('presence').toggleAttribute('data-online',online);
  el('ongoing').textContent=online && data.current_started
    ? 'Desde '+shortTime(Date.parse(data.current_started))+' · '+plainDuration((now-Date.parse(data.current_started))/1000)+' estimados'
    : online ? 'Primeira comunicação recebida · aguardando duração' : 'Sem confirmação recente da placa';
  el('dailyTotals').replaceChildren(metric('Hoje',plainDuration(today.total)),metric('Ontem',plainDuration(yesterday.total)));
  el('dailySummary').textContent=model.windows.length+' '+(model.windows.length===1?'período':'períodos')
    +' · Total de '+plainDuration(model.total)+(model.windows.some(row=>row.active)?' · Em andamento':'');
  el('online').textContent=online?'Comunicação disponível':'Comunicação indisponível';
  el('latest').textContent='Último heartbeat · '+date(data.last_seen) +
    (readTiming ? ' · até consulta '+readTiming.age+' ms · resposta '+readTiming.rtt+' ms' : '');

  const track=el('timeline');
  const ticks=el('dailyHours');
  if(track.dataset.day!==data.selected_day || ticks.dataset.start!==String(model.start)){
    track.replaceChildren();
    track.dataset.day=data.selected_day;
    ticks.dataset.start=String(model.start);
    ticks.replaceChildren(...[0,1,2,3,4].map(i=>{
      const tick=document.createElement('span');
      tick.textContent=i===4?'24h':shortTime(model.start+(model.end-model.start)*i/4).replace(':00','h');
      return tick;
    }));
  }
  const pct=ms=>Math.max(0,Math.min(100,100*(ms-model.start)/(model.end-model.start)));
  const positions=new Set();
  function segment(key,kind,start,end,label) {
    positions.add(key);
    let node=track.querySelector('[data-key="'+key+'"]');
    if(!node){
      node=document.createElement(kind==='seen'?'button':'span');
      node.dataset.key=key; node.className=kind;
      if(kind==='seen') {
        node.type='button';
        node.onclick=()=>{selectedWindow=key;renderDaily();};
      }
      track.append(node);
    }
    node.style.left=pct(start)+'%';
    node.style.width=Math.max(0,pct(end)-pct(start))+'%';
    if(label)node.setAttribute('aria-label',label);
    if(kind==='seen')node.setAttribute('aria-pressed',String(selectedWindow===key));
  }
  if(model.current) {
    segment('future','future',now,model.end,'Horas futuras');
    segment('now','now',now,now,'Agora, '+shortTime(Math.min(now,model.end)));
  }
  for(const [i,gap] of model.gaps.entries())segment('gap-'+i,'gap',gap.start,gap.end,'Falha de comunicação');
  for(const [i,span] of model.reconstructed.entries())segment('recovered-'+i,'reconstructed',span.start,span.end,'Energização reconstruída');
  const rows=el('dailyRows');
  const previous=new Map([...rows.children].map(row=>[row.dataset.key,row]));
  let detail='';
  for(const w of model.windows){
    const key='window-'+w.id;
    const start=timeAt(w.start,model);
    const end=w.active?'Em andamento':timeAt(w.end,model);
    const elapsed=plainDuration(w.seconds);
    const reconstructed=model.reconstructed.some(span=>span.start<w.end && span.end>w.start);
    const label=start+' a '+end+' · '+elapsed+(reconstructed?' · inclui trecho reconstruído':'');
    segment(key,'seen',w.start,w.end,label);
    if(selectedWindow===key)detail=label;
    let row=previous.get(key);
    if(!row){
      row=rows.insertRow();row.dataset.key=key;
      const open=document.createElement('button');
      open.type='button';open.className='window-link';
      open.onclick=()=>{selectedWindow=key;renderDaily();};
      row.insertCell().append(open);
      row.insertCell();row.insertCell();
    }
    previous.delete(key);
    [row.cells[0].firstElementChild,row.cells[1],row.cells[2]].forEach((cell,i)=>{
      const value=[start,end,elapsed][i];
      if(cell.textContent!==value)cell.textContent=value;
    });
  }
  for(const row of previous.values())row.remove();
  for(const child of [...track.children])if(!positions.has(child.dataset.key))child.remove();
  const detailView=el('windowDetail');
  const message=detail||(model.windows.length?'Toque em um trecho verde para ver o horário.':'Nenhum período detectado neste dia.');
  if(detailView.textContent!==message)detailView.textContent=message;
  detailView.setAttribute('aria-live',detail && model.windows.some(w=>selectedWindow==='window-'+w.id && w.active)?'off':'polite');
}
setInterval(renderDaily,1000);
function renderHistory(data,canEngineer) {
  el('metrics').replaceChildren(metric('Semana',plainDuration(data.hours.weekly)),metric('Mês',plainDuration(data.hours.monthly)));
  if (canEngineer) el('summary').replaceChildren(metric('Maior ciclo no período',duration(data.longest_seconds)),
    metric('Sessões observadas',data.sessions),metric('Lacunas no mesmo boot',data.uncertain_gaps));
  el('chart').replaceChildren(...data.days.map(({day,seconds})=>{
    const row = document.createElement('div'); row.className = 'day';
    const bar = document.createElement('progress'); bar.max = 86400; bar.value = seconds;
    bar.setAttribute('aria-label',day + ' · ' + duration(seconds));
    row.append(day.slice(5).split('-').reverse().join('/'),bar,duration(seconds));
    return row;
  }));
  if (canEngineer) el('cycles').replaceChildren(...data.cycles.map(c=>{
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
    await refreshToken();
    if (step !== generation) return;
    const dateValue=el('dailyDate').dataset.follow==='false'?el('dailyDate').value:'';
    dailyRequest?.abort();
    const controller=new AbortController();
    dailyRequest=controller;
    const equipment=el('devices').value;
    const zone=el('zone').value;
    const started=performance.now();
    const presence=await request('/rest/v1/rpc/monitor_presence',{method:'POST',token:session.access_token,
      body:{equipment},signal:controller.signal});
    if(step!==generation)return;
    const gotPresence=performance.now();

    if (!presence) {
      el('devices').selectedOptions[0]?.remove();
      clearObservation();
      if (el('devices').value) await poll();
      else {
        el('monitor').hidden = true;
        el('notice').textContent = 'Nenhum equipamento acessível. Seu acesso pode ter sido revogado.';
      }
      return;
    }
    const today=localDay(new Date(presence.generated_at),zone);
    const key=JSON.stringify([equipment,zone,today,dateValue,presence.last_seen,presence.expires_at,presence.can_engineer]);
    readTiming=presence.last_seen ? {
      age:Math.max(0,Date.parse(presence.generated_at)-Date.parse(presence.last_seen)),
      rtt:Math.round(gotPresence-started)
    } : null;
    if(!dailySnapshot || dailyKey!==key){
      const data=await request('/rest/v1/rpc/monitor_presence_day',{method:'POST',token:session.access_token,
        body:{equipment,zone,selected_day:dateValue||null},signal:controller.signal});
      if(step!==generation)return;
      if(!data){clearObservation();return;}
      dailySnapshot=data;
      dailyKey=key;
      receivedAt=performance.now();
    } else {
      Object.assign(dailySnapshot,presence);
      receivedAt=gotPresence;
    }
    el('dailyDate').max=dailySnapshot.today;
    if(!dateValue)el('dailyDate').value=dailySnapshot.today;
    renderDaily();
    const data=dailySnapshot;
    if(!data.can_engineer){
      el('engineering').open=false;
      el('summary').replaceChildren();
      el('cycles').replaceChildren();
    }
    el('engineering').hidden=!data.can_engineer;
    el('notice').textContent='';
    if([...openPanels].some(panel=>panel.open)){
      const period=filters();
      if(!period){el('notice').textContent='Escolha datas válidas dentro de 366 dias.';return;}
      const periodKey=JSON.stringify([key,period]);
      if(historyKey!==periodKey){
        const history=await request('/rest/v1/rpc/monitor_presence_history',{method:'POST',token:session.access_token,
          body:{equipment,...period},signal:controller.signal});
        if(step===generation && history){renderHistory(history,data.can_engineer);historyKey=periodKey;}
      }
    }
  } catch (error) {
    if (step !== generation) return;
    if(dailySnapshot){
      dailySnapshot.expires_at=dailySnapshot.last_seen;
      renderDaily();
      dailySnapshot=null;
    }
    if (error.status === 401 || error.status === 403) {
      reset();
      el('notice').textContent = 'Sessão encerrada. Entre novamente.';
    } else {
      el('notice').textContent = 'Consulta indisponível. Dados exibidos podem estar desatualizados.';
      el('online').textContent = 'Monitor sem atualização';
      el('online').setAttribute('data-offline','');
      el('presence').textContent = 'Estado desconhecido';
      el('presence').removeAttribute('data-online');
      el('ongoing').textContent = '';
    }
  } finally {
    if (session && el('devices').value && step === generation) timer = setTimeout(poll, document.hidden ? 15000 : 2000);
  }
}
async function showDevices() {
    const devices = await request('/rest/v1/devices?select=id,label,instruments!inner(id)&instruments.id=eq.presence&order=label',{token:session.access_token});
    el('devices').replaceChildren(...devices.map(({id,label})=>new Option(label,id)));
    el('login').hidden = true;
    el('monitor').hidden = !devices.length;
    el('equipmentChoice').hidden=devices.length<2;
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
  dailySnapshot=null;
  dailyKey=historyKey=readTiming=null;
  selectedWindow=null;
  delete el('timeline').dataset.day;
  delete el('dailyHours').dataset.start;
  el('windowDetail').textContent='Aguardando dados do dia.';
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
el('zone').onchange=()=>{
  storageSet(zoneKey,el('zone').value);
  delete el('dailyDate').dataset.follow;
  changePeriod();
};
el('dailyDate').onchange=()=>{
  el('dailyDate').dataset.follow=el('dailyDate').value?'false':'true';
  clearObservation();
  poll();
};
for(const panel of openPanels)panel.ontoggle=()=>{if(panel.open)poll();};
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
document.addEventListener('visibilitychange',()=>{if(!document.hidden && session)poll();});
if ('serviceWorker' in navigator) navigator.serviceWorker.register('./sw.js').catch(()=>{});
