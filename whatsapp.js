/* ================= Conversas do WhatsApp dentro do CRM (piloto) =================
   Só aparece quando há um número ativo em wa_numbers (supabase/whatsapp.sql). Sem isso, nada muda no app.
   Receber: supabase/functions/wa-webhook. Enviar: supabase/functions/wa-send. */
const WA={on:false,numbers:[],chats:[],msgs:[],chat:null,lead:null};
const WA_ERR={janela_fechada:'Passaram 24 horas desde a última mensagem do cliente. Responda pelo celular.',sem_acesso:'Seu acesso não permite enviar.',sem_chave:'Este número ainda não está conectado ao provedor.',
  sem_resposta:'O provedor não respondeu. Confira no celular antes de reenviar.',incerto:'Não deu para confirmar o envio. Confira no celular antes de reenviar.'};
const WA_ST={sending:'enviando…',sent:'✓ enviada',delivered:'✓✓ entregue',read:'✓✓ lida',failed:'⚠ falhou',unknown:'⚠ não confirmada'};
const waKey=p=>{let d=String(p||'').replace(/\D/g,'');if((d.length===12||d.length===13)&&d.startsWith('55'))d=d.slice(2);return d.length===10||d.length===11?d.slice(0,2)+d.slice(-8):d.length>=8?d:''};
const waLeadOf=c=>c.lead_id&&S.leads.find(l=>l.id===c.lead_id);
const waOpenWindow=c=>!!c.last_in_at&&Date.now()-new Date(c.last_in_at)<864e5;
const waName=c=>(waLeadOf(c)||{}).name||c.name||(/^\d+$/.test(c.customer)?'+'+c.customer:'Contato sem telefone visível');

async function waInit(){
  const {data,error}=await sb.from('wa_numbers').select('id,phone,member_id,label').eq('active',true);
  if(error||!data||!data.length)return; // banco sem o piloto: o app segue igual
  WA.on=true;WA.numbers=data;await waLoadChats();
  let first=true;
  sb.channel('mc-wa').on('postgres_changes',{event:'*',schema:'public',table:'wa_chats'},p=>{if(p.eventType!=='DELETE')waPutChat(p.new)})
    .on('postgres_changes',{event:'*',schema:'public',table:'wa_messages'},p=>{if(p.eventType!=='DELETE'&&WA.chat&&p.new.chat_id===WA.chat)waPutMsg(p.new)})
    .subscribe(st=>{if(st==='SUBSCRIBED'){if(!first){waLoadChats();if(WA.chat)waLoadMsgs(WA.chat)}first=false}});
}
async function waLoadChats(){const all=[];
  for(let f=0;;f+=1000){const {data,error}=await sb.from('wa_chats').select('*').order('id').range(f,f+999);if(error){console.error(error);return}all.push(...data);if(data.length<1000)break}
  WA.chats=all;waBadge();waRefresh()}
function waPutChat(c){const i=WA.chats.findIndex(x=>x.id===c.id);if(i>=0)WA.chats[i]=c;else WA.chats.push(c);
  if(c.unread&&c.id===WA.chat&&waBox()&&!document.hidden)sb.rpc('wa_mark_read',{p_chat:c.id}).then(()=>{});
  waBadge();waRefresh()}
function waPutMsg(m){const i=WA.msgs.findIndex(x=>x.id===m.id);if(i>=0)WA.msgs[i]=m;else WA.msgs.push(m);
  WA.msgs.sort((a,b)=>new Date(a.sent_at)-new Date(b.sent_at));waDrawMsgs()}
const waUnread=()=>WA.chats.reduce((n,c)=>n+(c.unread||0),0);
function waBtnHtml(){if(!WA.on)return '';const n=waUnread();return `<button class="btn ghost" id="waBtn" onclick="waList()">💬 Conversas${n?` (${n})`:''}</button>`}
function waBadge(){const b=document.getElementById('waBtn');if(b)b.outerHTML=waBtnHtml();else if(WA.on&&view==='leads')softRender()}
/* o modal aberto pode ser a ficha de um lead ou a lista de conversas */
const waBox=()=>document.getElementById('mbg').classList.contains('on')?document.getElementById('wa_box'):null;
function waRefresh(){const l=document.getElementById('wa_list');if(l&&document.getElementById('mbg').classList.contains('on'))l.innerHTML=waListHtml();
  if(!waBox())return;const c=WA.chats.find(x=>x.id===WA.chat);if(!c){if(WA.lead)waMount(WA.lead);return}waDrawFoot(c)}

/* ---- conversa na ficha do lead ---- */
function waMount(leadId){WA.lead=leadId;const box=document.getElementById('wa_box');if(!WA.on||!box)return;
  const l=S.leads.find(x=>x.id===leadId);if(!l)return;const k=waKey(l.phone);
  const cs=WA.chats.filter(c=>c.lead_id===leadId||(!c.lead_id&&k&&c.phone_key===k)).sort((a,b)=>new Date(b.last_at)-new Date(a.last_at));
  if(!cs.length){WA.chat=null;box.innerHTML='<label>Conversa no WhatsApp</label><div class="empty small" style="padding:10px">Nenhuma mensagem deste telefone ainda.</div>';return}
  const cur=cs.find(c=>c.id===WA.chat)||cs[0];
  box.innerHTML=`<label>Conversa no WhatsApp${cs.length>1?` <select id="wa_pick" style="width:auto;margin-left:6px" onchange="WA.chat=this.value;waMount('${esc(leadId)}')">${cs.map(c=>`<option value="${c.id}" ${c.id===cur.id?'selected':''}>${esc(waNumLabel(c))}</option>`).join('')}</select>`:` <span class="small" style="color:var(--muted);font-weight:400">pelo número ${esc(waNumLabel(cur))}</span>`}</label>
  <div id="wa_msgs" class="wa-msgs"><div class="empty small">Carregando…</div></div><div id="wa_foot"></div>`;
  WA.chat=cur.id;WA.msgs=[];waDrawFoot(cur);waLoadMsgs(cur.id);if(cur.unread)sb.rpc('wa_mark_read',{p_chat:cur.id}).then(()=>{})}
const waNumLabel=c=>{const n=WA.numbers.find(x=>x.id===c.number_id)||{};return n.label||(n.member_id&&member(n.member_id).name)||n.phone||''};
async function waLoadMsgs(id){const {data,error}=await sb.from('wa_messages').select('*').eq('chat_id',id).order('sent_at',{ascending:false}).limit(200);
  if(WA.chat!==id)return;if(error){const e=document.getElementById('wa_msgs');if(e)e.innerHTML='<div class="late small">Não consegui carregar a conversa. Feche e abra a ficha de novo.</div>';return}
  const m=new Map(WA.msgs.filter(x=>x.chat_id===id).map(x=>[x.id,x]));data.forEach(x=>m.set(x.id,x));WA.msgs=[...m.values()].sort((a,b)=>new Date(a.sent_at)-new Date(b.sent_at));waDrawMsgs()}
function waDrawMsgs(){const el=document.getElementById('wa_msgs');if(!el)return;const end=el.scrollHeight-el.scrollTop-el.clientHeight<60||!el.dataset.ok;
  el.innerHTML=WA.msgs.map(m=>`<div class="wa-m ${m.dir}"><div>${m.body?esc(m.body).replace(/\n/g,'<br>'):`<i>${esc(waType(m.type))}: abra no celular</i>`}</div>
    <div class="wa-t">${fmtDT(new Date(m.sent_at))}${m.dir==='out'?` · ${m.src==='phone'?'pelo celular · ':m.by_email?esc((S.members.find(x=>(x.email||'').toLowerCase()===m.by_email.toLowerCase())||{name:m.by_email}).name.split(' ')[0])+' · ':''}${WA_ST[m.status]||''}`:''}</div>
    ${m.error&&/failed|unknown/.test(m.status)?`<div class="wa-e">${esc(m.error)}</div>`:''}${/failed|unknown/.test(m.status)&&!m.wa_id?`<button class="small" style="color:var(--accent);font-weight:700" onclick="waRetry('${m.id}')">Tentar de novo</button>`:''}</div>`).join('')||'<div class="empty small">Nenhuma mensagem ainda.</div>';
  el.dataset.ok='1';if(end)el.scrollTop=el.scrollHeight}
const waType=t=>({image:'Foto',audio:'Áudio',video:'Vídeo',document:'Arquivo',sticker:'Figurinha',location:'Localização',contacts:'Contato'})[t]||'Mensagem';
function waDrawFoot(c){const f=document.getElementById('wa_foot');if(!f)return;const open=waOpenWindow(c);if(f.dataset.k===c.id+open)return;const old=document.getElementById('wa_text'),keep=old&&f.dataset.c===c.id?old.value:localStorage.getItem('mc-wa-'+c.id)||'';
  f.dataset.k=c.id+open;f.dataset.c=c.id;
  f.innerHTML=open?`<div class="ncomp"><textarea id="wa_text" rows="2" maxlength="4096" oninput="localStorage.setItem('mc-wa-${c.id}',this.value)" onkeydown="if((event.ctrlKey||event.metaKey)&&event.key==='Enter'){event.preventDefault();waSend()}" placeholder="Mensagem para o cliente"></textarea>
    <div style="display:flex;justify-content:flex-end;margin-top:6px"><button class="btn sm wa-go" id="wa_go" onclick="waSend()">Enviar no WhatsApp</button></div></div>`
    :'<div class="small" style="color:var(--muted);margin-top:6px">Faz mais de 24 horas que o cliente não escreve. Pelo CRM só dá para responder dentro desse prazo; use o celular para retomar a conversa.</div>';
  const t=document.getElementById('wa_text');if(t)t.value=keep}
async function waSend(){const t=document.getElementById('wa_text'),b=document.getElementById('wa_go'),text=t.value.trim(),chat=WA.chat;if(!text||b.disabled)return;
  b.disabled=true;const ok=await waPost(crypto.randomUUID(),chat,text);b.disabled=false;
  if(ok){localStorage.removeItem('mc-wa-'+chat);if(document.contains(t)&&t.value.trim()===text)t.value=''}}
function waRetry(id){const m=WA.msgs.find(x=>x.id===id);if(!m||/sending/.test(m.status))return;
  if(m.status==='unknown'&&!confirm('Esta mensagem pode já ter chegado ao cliente. Conferiu no celular e quer enviar de novo?'))return;
  m.status='sending';m.error=null;waDrawMsgs();waPost(m.id,m.chat_id,m.body)}
/* true = a mensagem ficou registrada na conversa (enviada ou com aviso de falha e botão de tentar de novo) */
async function waPost(id,chat,text){
  const {error}=await sb.functions.invoke('wa-send',{body:{id,chat_id:chat,text}});let code='';
  if(error){try{code=(await error.context.json()).error||''}catch{}toast(WA_ERR[code]||'A mensagem não foi enviada. O texto continua no campo.')}
  if(WA.chat===chat)await waLoadMsgs(chat);
  return !error||WA.msgs.some(m=>m.id===id)}

/* ---- lista de conversas, com as não identificadas primeiro ---- */
function waList(){WA.chat=null;WA.lead=null;document.getElementById('modal').innerHTML=`<div style="display:flex;align-items:center"><h2 style="margin:0;font-size:18px">💬 Conversas do WhatsApp</h2><div class="sp"></div><button onclick="closeM()" style="font-size:22px">×</button></div><div id="wa_list" style="margin-top:12px">${waListHtml()}</div>`;
  document.getElementById('mbg').classList.add('on')}
function waListHtml(){const by=(a,b)=>new Date(b.last_at)-new Date(a.last_at),no=WA.chats.filter(c=>!waLeadOf(c)).sort(by),yes=WA.chats.filter(waLeadOf).sort(by);
  const row=c=>`<button class="wa-row" onclick="waGo('${c.id}')"><span style="flex:1;min-width:0"><b>${esc(waName(c))}</b><span class="small wa-cut">${esc(c.last_text||'')}</span></span><span class="small" style="color:var(--muted)">${c.last_at?fmtDT(new Date(c.last_at)):''}</span>${c.unread?`<span class="wa-n">${c.unread}</span>`:''}</button>`;
  return (no.length?`<label>Não identificados (${no.length})</label>${no.map(row).join('')}`:'')+(yes.length?`<label>Leads</label>${yes.map(row).join('')}`:'')||'<div class="empty">Nenhuma conversa ainda.</div>'}
function waGo(id){const c=WA.chats.find(x=>x.id===id);if(!c)return;const l=waLeadOf(c);if(l){WA.chat=id;return openLead(l.id)}
  const k=c.phone_key,same=k?S.leads.filter(x=>waKey(x.phone)===k):[];
  document.getElementById('modal').innerHTML=`<div style="display:flex;align-items:center"><h2 style="margin:0;font-size:18px">Quem é este contato?</h2><div class="sp"></div><button onclick="closeM()" style="font-size:22px">×</button></div>
  <p><b>${esc(waName(c))}</b><br><span class="small" style="color:var(--muted)">${esc(c.last_text||'')}</span></p>
  <label>Vincular a um lead</label><input id="wa_q" placeholder="Buscar por oficina, contato ou telefone" oninput="waFind('${id}',this.value)"><div id="wa_found" style="margin-top:8px">${waFoundHtml(id,same)}</div>
  <div style="display:flex;gap:8px;margin-top:16px"><button class="btn ghost" onclick="waList()">Voltar</button><div class="sp"></div><button class="btn" onclick="waNewLead('${id}')">+ Criar lead</button></div>`;
  document.getElementById('mbg').classList.add('on')}
const waFoundHtml=(id,ls)=>ls.map(l=>`<button class="wa-row" onclick="waLink('${id}','${esc(l.id)}')"><span style="flex:1"><b>${esc(l.name)}</b><span class="small wa-cut">${esc(l.contact||'')} ${esc(l.phone||'')}</span></span><span class="small">Vincular</span></button>`).join('');
function waFind(id,q){q=q.trim().toLowerCase();document.getElementById('wa_found').innerHTML=q?waFoundHtml(id,S.leads.filter(l=>(l.name+' '+(l.contact||'')+' '+(l.phone||'')).toLowerCase().includes(q)).slice(0,8))||'<div class="empty small">Nenhum lead encontrado.</div>':''}
async function waLink(id,lead){const {error}=await sb.rpc('wa_link_chat',{p_chat:id,p_lead:lead});if(error)return toast('Não consegui vincular. Tente de novo.');
  const c=WA.chats.find(x=>x.id===id);if(c)c.lead_id=lead;WA.chat=id;openLead(lead);toast('Conversa vinculada')}
async function waNewLead(id){const c=WA.chats.find(x=>x.id===id);if(!c)return;const n=WA.numbers.find(x=>x.id===c.number_id)||{},nm=c.name||waName(c);
  const l={id:uid(),name:nm,contact:c.name||'',phone:/^\d+$/.test(c.customer)?c.customer:'',origin:'WhatsApp',value:0,who:n.member_id||S.me,next:'',nextTime:'',timeline:[],stage:'new',reach:0,attempts:0,created:Date.now(),lastTouch:Date.now()};
  S.leads.push(l);log(`cadastrou o lead “${nm}” pelo WhatsApp`);save();render();await waLink(id,l.id)}
