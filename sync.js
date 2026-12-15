/* MotorClick • banco compartilhado (Supabase)
   Login da equipe + sincronização em tempo real dos dados do app.
   Cada item (lead, venda, tarefa…) vira uma linha em public.mc_registros (tipo, id, dados).
   Dados pessoais (quem sou eu, XP, sequência, rotina marcada) continuam só neste navegador. */
(function(){
const CFG={url:'__SUPABASE_URL__',key:'__SUPABASE_ANON_KEY__'};
const COLS={lead:'leads',venda:'sales',trafego:'traffic',tarefa:'tasks',aprovacao:'approvals',meta:'goals',motivo:'lossReasons',membro:'members',atividade:'activity'};
const NEWEST_FIRST=new Set(['approvals','activity']);
const SNAP_KEY='mc-sync-snap',SEEN_KEY='mc-sync-ok';
const sb=window.supabase.createClient(CFG.url,CFG.key,{auth:{persistSession:true,storageKey:'mc-auth'}});
let snap={},ready=false,busy=false,again=false,admin=false,me=null,pendingRender=false;

const actId=a=>a.id||(a.id='a'+a.t.toString(36)+Math.random().toString(36).slice(2,6));
function current(){const out={};
  for(const[tipo,col]of Object.entries(COLS))(S[col]||[]).forEach(x=>{if(col==='activity')actId(x);if(x&&x.id!=null)out[tipo+':'+x.id]=JSON.stringify(x)});
  out['config:geral']=JSON.stringify({salesGoal:S.salesGoal,routineItems:(S.routine||{}).items||[]});
  return out}

/* ---------- envio (diferença entre o estado atual e o último sincronizado) ---------- */
async function push(){
  if(!ready)return;if(busy){again=true;return}busy=true;
  try{
    const cur=current(),up=[],del=[];
    for(const k in cur)if(cur[k]!==snap[k]){const i=k.indexOf(':');up.push({tipo:k.slice(0,i),id:k.slice(i+1),dados:JSON.parse(cur[k]),apagado:false})}
    for(const k in snap)if(!(k in cur)){const i=k.indexOf(':');del.push({tipo:k.slice(0,i),id:k.slice(i+1),dados:{},apagado:true})}
    const rows=up.concat(del);
    for(let i=0;i<rows.length;i+=500){const{error}=await sb.from('mc_registros').upsert(rows.slice(i,i+500),{onConflict:'tipo,id'});if(error)throw error}
    rows.forEach(r=>{const k=r.tipo+':'+r.id;if(r.apagado)delete snap[k];else snap[k]=cur[k]});
    localStorage.setItem(SNAP_KEY,JSON.stringify(snap));status(true);
  }catch(e){console.error('[sync]',e);status(false)}
  finally{busy=false;if(again){again=false;setTimeout(push,50)}}
}
let tmr=null;function schedule(){clearTimeout(tmr);tmr=setTimeout(push,250)}

/* ---------- recebimento ---------- */
function applyRow(r,isInsert){
  const k=r.tipo+':'+r.id;
  if(r.tipo==='config'){if(r.apagado)return;S.salesGoal=r.dados.salesGoal||10;S.routine=S.routine||{items:[],done:{}};S.routine.items=r.dados.routineItems||[];snap[k]=JSON.stringify(r.dados);return}
  const col=COLS[r.tipo];if(!col)return;const arr=S[col]=S[col]||[];const i=arr.findIndex(x=>String(x.id)===r.id);
  if(r.apagado){if(i>=0)arr.splice(i,1);delete snap[k];return}
  if(i>=0)arr[i]=r.dados;else if(isInsert&&NEWEST_FIRST.has(col))arr.unshift(r.dados);else arr.push(r.dados);
  snap[k]=JSON.stringify(r.dados);
}
async function pullAll(){
  let rows=[],from=0;
  for(;;){const{data,error}=await sb.from('mc_registros').select('tipo,id,dados,apagado').eq('apagado',false).order('criado_em').range(from,from+999);if(error)throw error;rows=rows.concat(data);if(data.length<1000)break;from+=1000}
  return rows}
function rerender(){const a=document.activeElement;
  if(a&&document.getElementById('app').contains(a)&&/INPUT|TEXTAREA|SELECT/.test(a.tagName)){pendingRender=true;return}
  render()}
document.addEventListener('focusout',()=>{if(pendingRender)setTimeout(()=>{const a=document.activeElement;if(!(a&&/INPUT|TEXTAREA|SELECT/.test(a.tagName))){pendingRender=false;render()}},0)});

async function start(){
  const rows=await pullAll(),firstHere=!localStorage.getItem(SEEN_KEY);
  if(rows.length===0){ // banco vazio: este navegador inaugura o banco com o que já tem
    snap={};
  }else{
    const remoteLeads=new Set(rows.filter(r=>r.tipo==='lead').map(r=>r.id));
    if(firstHere&&S.leads.some(l=>!l.demo&&!remoteLeads.has(String(l.id)))){backupNow('navegador-antes-do-banco');toast('Backup dos dados deste navegador baixado')}
    const keep={members:S.members,lossReasons:S.lossReasons};Object.values(COLS).forEach(c=>S[c]=[]);snap={};
    rows.forEach(r=>applyRow(r,false));NEWEST_FIRST.forEach(c=>S[c].reverse());
    if(!S.members.length)S.members=keep.members;if(!S.lossReasons.length)S.lossReasons=keep.lossReasons;
  }
  localStorage.setItem(SEEN_KEY,'1');ready=true;
  localStorage.setItem(KEY,JSON.stringify(S));render();await push();
  sb.channel('mc').on('postgres_changes',{event:'*',schema:'public',table:'mc_registros'},p=>{
    const r=p.new;if(!r||!r.tipo)return;const k=r.tipo+':'+r.id,j=JSON.stringify(r.dados);
    if(!r.apagado&&snap[k]===j)return; // eco do meu próprio envio
    applyRow(r,p.eventType==='INSERT');localStorage.setItem(KEY,JSON.stringify(S));localStorage.setItem(SNAP_KEY,JSON.stringify(snap));rerender();
  }).subscribe();
  setInterval(()=>{if(ready)push()},30000);
}

/* ---------- tela de login ---------- */
const css=document.createElement('style');css.textContent=`#mcLogin{position:fixed;inset:0;background:#171717;z-index:100;display:grid;place-items:center;padding:16px}
#mcLogin .box{background:#fff;border-radius:18px;padding:26px;width:min(380px,100%);display:grid;gap:10px}
#mcLogin h2{font-size:20px;margin-bottom:4px}#mcLogin input{width:100%}#mcLogin .msg{font-size:12.5px;color:#737373;min-height:16px}#mcLogin .msg.err{color:#ef4444}
#mcSt{position:fixed;right:12px;top:10px;z-index:45;font-size:11px;background:#fff;border:1px solid #e5e5e5;border-radius:99px;padding:3px 10px;color:#525252}
@media(max-width:820px){#mcSt{top:auto;bottom:80px}}`;document.head.appendChild(css);
function status(ok){let el=document.getElementById('mcSt');if(!el){el=document.createElement('div');el.id='mcSt';document.body.appendChild(el)}
  el.textContent=ok?'● Sincronizado':'● Sem conexão, tentando de novo';el.style.color=ok?'#16a34a':'#ef4444'}
function loginScreen(msg,err){
  let d=document.getElementById('mcLogin');if(!d){d=document.createElement('div');d.id='mcLogin';document.body.appendChild(d)}
  d.innerHTML=`<div class="box"><h2>⚙ MOTORCLICK</h2><div class="small" style="color:#737373">Entre com seu e-mail da equipe.</div>
  <input id="mcE" type="email" placeholder="seu@email.com" autocomplete="username"><input id="mcP" type="password" placeholder="Senha (mín. 6 caracteres)" autocomplete="current-password">
  <button class="btn" id="mcIn">Entrar</button><button class="btn ghost" id="mcUp">Criar minha conta</button><div class="msg ${err?'err':''}">${msg||''}</div></div>`;
  const go=async up=>{const email=mcE.value.trim(),password=mcP.value;if(!email||password.length<6){loginScreen('Preencha e-mail e senha (mín. 6 caracteres).',true);return}
    const r=up?await sb.auth.signUp({email,password}):await sb.auth.signInWithPassword({email,password});
    if(r.error){loginScreen(r.error.message.includes('Invalid login')?'E-mail ou senha incorretos.':r.error.message,true);return}
    if(up&&!r.data.session){loginScreen('Conta criada. Confirme pelo link enviado ao seu e-mail e depois entre.');return}
    boot()};
  mcIn.onclick=()=>go(false);mcUp.onclick=()=>go(true);mcP.onkeydown=e=>{if(e.key==='Enter')go(false)};
}
async function boot(){
  const{data:{session}}=await sb.auth.getSession();if(!session){loginScreen();return}
  me=session.user;const{data:ok,error}=await sb.rpc('mc_sou_membro');
  if(error){loginScreen('Não consegui falar com o banco: '+error.message,true);return}
  if(!ok){loginScreen(`O e-mail ${me.email} ainda não foi liberado. Peça para a administradora liberar seu acesso.`,true);await sb.auth.signOut();return}
  const{data:adm}=await sb.rpc('mc_sou_admin');admin=!!adm;
  document.getElementById('mcLogin')?.remove();
  try{snap=JSON.parse(localStorage.getItem(SNAP_KEY)||'{}')}catch{snap={}}
  sideButtons();
  try{await start()}catch(e){console.error(e);status(false);toast('Erro ao carregar o banco. Recarregue a página.')}
}

/* ---------- acessos (admin) ---------- */
function sideButtons(){const box=document.querySelector('aside .me');if(!box||document.getElementById('mcOut'))return;
  const w=document.createElement('div');w.style.cssText='display:flex;gap:6px;margin-top:6px';
  w.innerHTML=(admin?'<button class="btn sm ghost" style="flex:1" id="mcAcc">👤 Acessos</button>':'')+'<button class="btn sm ghost" style="flex:1" id="mcOut">Sair</button>';
  box.appendChild(w);document.getElementById('mcOut').onclick=async()=>{await sb.auth.signOut();location.reload()};
  if(admin)document.getElementById('mcAcc').onclick=accessModal;
  const s=document.createElement('div');s.className='small';s.style.marginTop='6px';s.textContent=me.email;box.appendChild(s)}
async function accessModal(){
  const{data,error}=await sb.from('mc_membros').select('email,nome,admin').order('email');if(error){toast(error.message);return}
  document.getElementById('modal').innerHTML=`<div style="display:flex;align-items:center"><h2 style="margin:0;font-size:18px">Acessos da equipe</h2><div class="sp"></div><button onclick="closeM()" style="font-size:22px">×</button></div>
  <div class="small" style="color:var(--muted);margin-top:6px">Só os e-mails desta lista conseguem entrar. A pessoa cria a própria senha em “Criar minha conta”.</div>
  <div style="margin-top:12px">${data.map(m=>`<div class="rsrow"><span style="flex:1">${esc(m.email)}${m.admin?' <span class="tag">admin</span>':''}</span>${m.email===me.email?'':`<button class="btn sm ghost" style="color:var(--bad)" onclick="mcSync.removeMember('${esc(m.email)}')">Remover</button>`}</div>`).join('')}</div>
  <div class="rsrow" style="margin-top:14px"><input type="text" id="mcNew" placeholder="email@da.pessoa"><button class="btn sm" onclick="mcSync.addMember()">Liberar</button></div>`;
  document.getElementById('mbg').classList.add('on')}
async function addMember(){const e=document.getElementById('mcNew').value.trim().toLowerCase();if(!/^\S+@\S+\.\S+$/.test(e)){toast('E-mail inválido');return}
  const{error}=await sb.from('mc_membros').insert({email:e});if(error){toast(error.message);return}toast('Acesso liberado');accessModal()}
async function removeMember(e){if(!confirm('Remover o acesso de '+e+'?'))return;const{error}=await sb.from('mc_membros').delete().eq('email',e);if(error){toast(error.message);return}accessModal()}

window.mcSync={push:schedule,addMember,removeMember};
loginScreen('Carregando…');boot();
})();
