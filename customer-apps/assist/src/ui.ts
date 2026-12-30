/* eslint-disable @typescript-eslint/no-explicit-any */
import { moveRouteTarget } from "./route-order";

export function renderCustomerPortal(input: {
  customerName: string;
  hostname: string;
  email: string;
  role: string;
  brandColor?: string | null;
  logoUrl?: string | null;
}) {
  const initial = JSON.stringify(input).replace(/</g, "\\u003c");
  return `<!doctype html>
<html>
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>${escapeHtml(input.customerName)} AI</title>
<style>
:root{color-scheme:dark;--bg:#090a0f;--panel:#12141c;--panel2:#171a24;--line:#292d3c;--text:#f6f7fb;--muted:#969bad;--brand:#7c5cff;--danger:#ff6577;--ok:#65d6a6}
*{box-sizing:border-box}body{margin:0;font:14px/1.45 Inter,ui-sans-serif,system-ui,-apple-system,BlinkMacSystemFont,"Segoe UI",sans-serif;background:var(--bg);color:var(--text)}
button,input,textarea,select{font:inherit}button{cursor:pointer}.shell{min-height:100vh;display:grid;grid-template-columns:230px 1fr}.side{border-right:1px solid var(--line);background:#0d0f16;padding:20px 14px;position:sticky;top:0;height:100vh}.brand{font-weight:800;font-size:17px;padding:5px 10px 22px}.brand small{display:block;color:var(--muted);font-size:11px;font-weight:500;margin-top:4px}.nav button{width:100%;text-align:left;padding:10px 11px;border:0;border-radius:9px;background:transparent;color:#c8ccda;margin:2px 0}.nav button.active,.nav button:hover{background:#1a1d29;color:white}.foot{position:absolute;bottom:18px;left:14px;right:14px;color:var(--muted);font-size:12px}.main{min-width:0}.top{height:62px;border-bottom:1px solid var(--line);display:flex;align-items:center;justify-content:space-between;padding:0 28px;position:sticky;top:0;background:rgba(9,10,15,.9);backdrop-filter:blur(14px);z-index:3}.content{padding:28px;max-width:1250px;margin:auto}.title{font-size:24px;margin:0 0 5px}.sub{color:var(--muted);margin:0 0 24px}.grid{display:grid;grid-template-columns:repeat(4,minmax(0,1fr));gap:14px}.card{background:var(--panel);border:1px solid var(--line);border-radius:14px;padding:18px}.metric{font-size:25px;font-weight:800;margin-top:8px}.muted{color:var(--muted)}.row{display:flex;gap:10px;align-items:center;flex-wrap:wrap}.spread{display:flex;align-items:center;justify-content:space-between;gap:12px}.btn{border:1px solid var(--line);background:#1a1d28;color:white;border-radius:9px;padding:9px 12px}.btn.primary{background:var(--brand);border-color:transparent}.btn.danger{color:#ff96a3}.btn:disabled{opacity:.45;cursor:not-allowed}.field{display:grid;gap:6px;margin:12px 0}.field label{font-size:12px;color:#b8bdcc}.input{width:100%;border:1px solid #34394b;background:#0d0f16;color:white;border-radius:9px;padding:10px 11px}.textarea{min-height:170px;resize:vertical}.table{width:100%;border-collapse:collapse}.table th,.table td{text-align:left;padding:11px 10px;border-bottom:1px solid var(--line);vertical-align:top}.table th{font-size:11px;text-transform:uppercase;color:#858b9f;letter-spacing:.05em}.pill{display:inline-flex;border:1px solid var(--line);border-radius:99px;padding:3px 8px;font-size:11px}.pill.ok{color:var(--ok)}.pill.warn{color:#ffc66f}.pill.danger{color:var(--danger)}.empty{padding:38px;text-align:center;color:var(--muted)}.two{display:grid;grid-template-columns:1fr 1fr;gap:16px}.three{display:grid;grid-template-columns:repeat(3,1fr);gap:14px}.modal{position:fixed;inset:0;background:#0009;display:none;place-items:center;z-index:10}.modal.open{display:grid}.dialog{width:min(680px,92vw);max-height:88vh;overflow:auto;background:#12141c;border:1px solid var(--line);border-radius:16px;padding:22px}.section{display:none}.section.active{display:block}.assistant-list{display:grid;gap:10px}.assistant-item{border:1px solid var(--line);background:var(--panel);padding:15px;border-radius:12px}.chat{display:grid;grid-template-columns:330px 1fr;gap:14px;min-height:520px}.conversation-list{border:1px solid var(--line);border-radius:12px;overflow:auto}.conversation{padding:12px;border-bottom:1px solid var(--line);cursor:pointer}.conversation:hover{background:#161924}.messages{border:1px solid var(--line);border-radius:12px;padding:15px;overflow:auto}.bubble{max-width:75%;padding:10px 12px;border-radius:12px;margin:8px 0;background:#1b1e2a}.bubble.assistant{margin-left:auto;background:#2b2358}.bubble.human{margin-left:auto;background:#1d493d}.toast{position:fixed;right:20px;bottom:20px;padding:12px 14px;border-radius:10px;background:#202432;border:1px solid var(--line);display:none;z-index:20}.toast.show{display:block}
@media(max-width:900px){.shell{grid-template-columns:1fr}.side{position:static;height:auto;border-right:0;border-bottom:1px solid var(--line)}.nav{display:flex;overflow:auto}.nav button{width:auto;white-space:nowrap}.foot{display:none}.grid,.three,.two{grid-template-columns:1fr 1fr}.chat{grid-template-columns:1fr}.top{position:static}}
@media(max-width:560px){.grid,.three,.two{grid-template-columns:1fr}.content{padding:18px}.top{padding:0 18px}}
</style>
<script src="https://checkout.flutterwave.com/v3.js"></script>
</head>
<body>
<div class="shell">
<aside class="side"><div class="brand" id="brand"></div><nav class="nav" id="nav"></nav><div class="foot"><div id="who"></div><button class="btn" id="logout" style="margin-top:8px;width:100%">Sign out</button></div></aside>
<main class="main"><header class="top"><div><strong id="topTitle">Dashboard</strong></div><div class="muted" id="host"></div></header><div class="content" id="content"></div></main>
</div>
<div class="modal" id="modal"><div class="dialog" id="dialog"></div></div><div class="toast" id="toast"></div>
<script>
const bindIds=root=>root.querySelectorAll('[id]').forEach(el=>{try{globalThis[el.id]=el}catch{}});
bindIds(document);
const byId=id=>document.getElementById(id);
const brand=document.getElementById('brand'),who=document.getElementById('who'),host=document.getElementById('host'),
  nav=document.getElementById('nav'),logout=document.getElementById('logout'),modal=document.getElementById('modal'),
  dialog=document.getElementById('dialog'),toast=document.getElementById('toast'),content=document.getElementById('content'),
  topTitle=document.getElementById('topTitle');
const APP=${initial};
const state={section:'dashboard',assistants:[],knowledge:[],usage:null,conversations:[],handoffs:[],reminders:[],followUps:[],followUpAnalyses:[],followUpPolicies:{},growthPolicies:[],growthQuota:{entitled:0,maximum:1,used:0},growthCampaigns:[],humanApprovals:[],humanOperations:[],humanOpsDestinations:[],humanOpsMembers:[],humanOpsPermissions:{},automation:{paused:false},features:{},account:{status:'active',billingStatus:'pending',userControl:{state:'active'}}};
let paymentWatchTimer=null,paymentWatchGeneration=0;
const sections=['dashboard','assistants','knowledge','conversations','handoffs','human-operations','reminders','follow-ups','growth','usage','api','team','settings'];
const titles={dashboard:'Dashboard',assistants:'Assistants',knowledge:'Knowledge',conversations:'Conversations',handoffs:'Human Handoff','human-operations':'Human Operations',reminders:'Reminders','follow-ups':'Follow-ups',growth:'Growth & Campaigns',usage:'Usage & MKredit',api:'API Access',team:'Team',settings:'Settings'};
if(APP.brandColor&&/^#[0-9a-fA-F]{6}$/.test(APP.brandColor))document.documentElement.style.setProperty('--brand',APP.brandColor);
brand.innerHTML=(APP.logoUrl?'<img src="'+esc(APP.logoUrl)+'" alt="" style="width:28px;height:28px;object-fit:contain;vertical-align:middle;margin-right:8px">':'')+esc(APP.customerName)+' AI<small>Assistant Console</small>';
who.textContent=APP.email+' · '+APP.role;host.textContent=APP.hostname;
nav.innerHTML=sections.filter(s=>s!=='growth'||APP.role==='owner'||APP.role==='admin').map(s=>'<button data-s="'+s+'">'+titles[s]+'</button>').join('');
nav.onclick=e=>{const b=e.target.closest('button[data-s]');if(b)go(b.dataset.s)};
logout.onclick=async()=>{await fetch('/api/auth/logout',{method:'POST'});location.reload()};
function esc(s){return String(s??'').replace(/[&<>"']/g,m=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#039;'}[m]))}
function toastMsg(s){toast.textContent=s;toast.classList.add('show');setTimeout(()=>toast.classList.remove('show'),2400)}
async function api(path,opt){const r=await fetch(path,opt);let j={};try{j=await r.json()}catch{}if(!r.ok)throw new Error(j.error||('HTTP '+r.status));return j}
function openModal(html){dialog.innerHTML=html;bindIds(dialog);modal.classList.add('open')}
function closeModal(){modal.classList.remove('open');dialog.innerHTML=''}
modal.onclick=e=>{if(e.target===modal)closeModal()}
// Load only data used by the visible section. Direct action endpoints and
// backend authorization remain unchanged; navigation always fetches fresh data.
const portalSectionReads={
 dashboard:['assistants','usage','conversations','handoffs','me'],
 assistants:['assistants','knowledge','me'],
 knowledge:['knowledge'],
 conversations:['conversations'],
 handoffs:['handoffs','automation'],
 'human-operations':['assistants','conversations','human-approvals','human-operations','human-ops-destinations'],
 reminders:['reminders','conversations'],
 'follow-ups':['assistants'],
 growth:['growth-policy','growth/campaigns'],
 usage:['usage'],
 api:['assistants'],
 team:[],
 settings:[]
};
let portalLoadGeneration=0;
function applyPortalRead(key,data){
 switch(key){
  case 'assistants':state.assistants=data.assistants||[];break;
  case 'knowledge':state.knowledge=data.collections||[];break;
  case 'usage':state.usage=data;break;
  case 'conversations':state.conversations=data.conversations||[];break;
  case 'handoffs':state.handoffs=data.handoffs||[];break;
  case 'reminders':state.reminders=data.reminders||[];break;
  case 'growth-policy':state.growthPolicies=data.policies||[];state.growthQuota=data.quota||{entitled:0,maximum:1,used:0};break;
  case 'growth/campaigns':state.growthCampaigns=data.campaigns||[];break;
  case 'automation':state.automation=data||{paused:false};break;
  case 'me':state.features=data.features||{};state.account={status:data.accountStatus||'active',billingStatus:data.billingStatus||'pending',graceUntil:data.graceUntil||null,userControl:data.userControl||{state:'active'}};break;
  case 'human-approvals':state.humanApprovals=data.approvals||[];break;
  case 'human-operations':state.humanOperations=data.settings||[];break;
  case 'human-ops-destinations':state.humanOpsDestinations=data.destinations||[];state.humanOpsMembers=data.members||[];state.humanOpsPermissions=data.permissions||{};break;
 }
}
async function refresh(){
 const section=state.section,generation=++portalLoadGeneration;
 const keys=portalSectionReads[section]||[];
 const results=await Promise.all(keys.map(key=>api('/api/'+key)));
 if(generation!==portalLoadGeneration||section!==state.section)return false;
 keys.forEach((key,i)=>applyPortalRead(key,results[i]));
 render();
 return true;
}
async function go(s){
 if(!sections.includes(s))return false;
 state.section=s;topTitle.textContent=titles[s];
 content.innerHTML='<div class="empty">Loading…</div>';
 [...nav.querySelectorAll('button')].forEach(b=>b.classList.toggle('active',b.dataset.s===s));
 try{
  if(!await refresh())return false;
  if(s==='follow-ups')await loadFollowUps();
  return state.section===s;
 }catch(e){
  if(state.section===s){content.innerHTML='<div class="empty">'+esc(e.message)+'</div>';toastMsg(e.message)}
  return false;
 }
}
function render(){
 [...nav.querySelectorAll('button')].forEach(b=>b.classList.toggle('active',b.dataset.s===state.section));
 const renderers={dashboard:render_dashboard,assistants:render_assistants,knowledge:render_knowledge,conversations:render_conversations,handoffs:render_handoffs,'human-operations':render_human_operations,reminders:render_reminders,'follow-ups':render_follow_ups,growth:render_growth,usage:render_usage,api:render_api,team:render_team,settings:render_settings};
 const fn=renderers[state.section];content.innerHTML=fn?fn():'';
 bindSection();
}
function render_dashboard(){
 const open=state.handoffs.filter(h=>h.status==='open').length,active=state.assistants.filter(a=>a.status==='active').length;
 const platform=String(state.account?.status||'active');
 const billing=String(state.account?.billingStatus||'pending');
 const control=String(state.account?.userControl?.state||'active');
 let accountLabel='Active',accountClass='ok',accountNote='Your Mkety Assist account is active.';
 if(control!=='active'){accountLabel=control[0].toUpperCase()+control.slice(1);accountClass=control==='banned'||control==='suspended'?'danger':'warn';accountNote='Your portal access is '+control+'.';}
 else if(platform!=='active'){accountLabel=platform==='paused'?'Paused':'Suspended';accountClass='warn';accountNote='Your Mkety Assist account is '+platform+'.';}
 else if(billing!=='current'){accountLabel='Payment pending';accountClass='warn';accountNote='Fund your credits to activate billing.';}
 return '<div class="spread"><div><h1 class="title">Dashboard</h1><p class="sub">Your assistants, conversations and usage in one place.</p></div><span class="pill '+accountClass+'">'+esc(accountLabel)+'</span></div>'+
 '<div class="card" style="margin-bottom:16px"><strong>Account status: '+esc(accountLabel)+'</strong><div class="muted">'+esc(accountNote)+'</div></div>'+
 '<div class="grid">'+metric('Assistants',active+'/'+state.assistants.length)+metric('MKredit',state.usage?.creditsAvailable??0)+metric('Open handoffs',open)+metric('Conversations',state.conversations.length)+
 '</div><div class="two" style="margin-top:16px"><div class="card"><div class="spread"><h3>Assistants</h3><button class="btn primary" data-action="new-assistant">New assistant</button></div>'+assistantRows(state.assistants.slice(0,5))+'</div>'+
 '<div class="card"><h3>Recent conversations</h3>'+conversationRows(state.conversations.slice(0,6))+'</div></div>';
}
function metric(label,value){return '<div class="card"><div class="muted">'+esc(label)+'</div><div class="metric">'+esc(value)+'</div></div>'}
function render_assistants(){return '<div class="spread"><div><h1 class="title">Assistants</h1><p class="sub">Each assistant has its own instructions, Telegram bot, model, knowledge, memory, tools and limits.</p></div><button class="btn primary" data-action="new-assistant">New assistant</button></div>'+assistantRows(state.assistants)}
function assistantRows(rows){return rows.length?'<div class="assistant-list">'+rows.map(a=>'<div class="assistant-item spread"><div><strong>'+esc(a.name)+'</strong><div class="muted">'+esc(a.model_alias)+' · '+esc(a.status)+'</div></div><button class="btn" data-edit-assistant="'+a.id+'">Manage</button></div>').join('')+'</div>':'<div class="empty">No assistants yet.</div>'}
function render_knowledge(){return '<div class="spread"><div><h1 class="title">Knowledge</h1><p class="sub">Reusable business knowledge that can be attached to assistants.</p></div><button class="btn primary" data-action="new-knowledge">New collection</button></div><div class="card">'+(state.knowledge.length?'<table class="table"><thead><tr><th>Collection</th><th>Items</th><th></th></tr></thead><tbody>'+state.knowledge.map(k=>'<tr><td>'+esc(k.name)+'</td><td>'+esc(k.items)+'</td><td><button class="btn" data-manage-knowledge="'+k.id+'">Manage</button> <button class="btn" data-add-knowledge="'+k.id+'">Add content</button></td></tr>').join('')+'</tbody></table>':'<div class="empty">Create a collection to start adding knowledge.</div>')+'</div>'}
function render_conversations(){return '<h1 class="title">Conversations</h1><p class="sub">Live Telegram conversation history across assistants.</p><div class="chat"><div class="conversation-list">'+conversationRows(state.conversations)+'</div><div class="messages" id="messages"><div class="empty">Select a conversation</div></div></div>'}
function conversationRows(rows){return rows.length?rows.map(c=>'<div class="conversation" data-conversation="'+c.id+'"><div class="spread"><strong>'+esc(c.assistant_name||'Assistant')+'</strong><span><button class="btn" data-takeover="'+c.id+'">Take over</button> <button class="btn" data-return-ai="'+c.id+'">AI on</button> <button class="btn" data-clear-memory="'+c.id+'">Clear AI memory</button> '+((APP.role==='owner'||APP.role==='admin')?'<button class="btn" data-review-follow-up="'+esc(c.id)+'">Review for follow-up</button> ':'')+(c.sender_control_state&&c.sender_control_state!=='active'?'<button class="btn" data-sender-control="'+c.id+'" data-state="active">Restore sender</button>':'<button class="btn" data-sender-control="'+c.id+'" data-state="paused">Pause sender</button> <button class="btn danger" data-sender-control="'+c.id+'" data-state="banned">Ban sender</button>')+'</span></div><div class="muted">'+esc(c.channel)+' · '+new Date((c.updated_at||0)*1000).toLocaleString()+(c.sender_control_state&&c.sender_control_state!=='active'?' · sender '+esc(c.sender_control_state):'')+'</div><div>'+esc((c.last_message||'').slice(0,100))+'</div></div>').join(''):'<div class="empty">No conversations yet.</div>'}
function render_handoffs(){return '<div class="spread"><div><h1 class="title">Human Handoff</h1><p class="sub">Pause all automation, pause one assistant, or take over one conversation.</p></div><button class="btn '+(state.automation?.paused?'primary':'')+'" data-action="toggle-global-automation">'+(state.automation?.paused?'Resume all AI':'Pause all AI')+'</button></div><div class="card">'+(state.handoffs.length?'<table class="table"><thead><tr><th>Assistant</th><th>Status</th><th>Reason</th><th>Action</th></tr></thead><tbody>'+state.handoffs.map(h=>'<tr><td>'+esc(h.assistant_name)+'</td><td><span class="pill '+(h.status==='open'?'warn':'ok')+'">'+esc(h.status)+'</span></td><td>'+esc((h.reason||'').slice(0,120))+'</td><td>'+(h.status==='open'?'<button class="btn" data-reply-handoff="'+h.id+'">Reply</button> <button class="btn" data-resolve-handoff="'+h.id+'">Resolve</button>':'')+'</td></tr>').join('')+'</tbody></table>':'<div class="empty">No active handoffs.</div>')+'</div>'}
function render_human_operations(){
 const enabled=new Map(state.humanOperations.map(x=>[x.assistant_id,x]));
 const kinds=['verify_payment','verify_partner_signup','approve_action','human_answer','custom'];
 const permissionCards=state.humanOpsDestinations.map(d=>{
  const configured=state.humanOpsPermissions[d.id]||[];
  const byUser=new Map(configured.map(p=>[p.user_id,p]));
  const actors=state.humanOpsMembers.filter(m=>m.role!=='owner').map(m=>{
   const p=byUser.get(m.id)||{};let current=[];try{current=JSON.parse(p.allowed_kinds_json||'[]')}catch{}
   const controls=kinds.map(kind=>'<label class="row"><input type="checkbox" data-human-ops-kind data-destination="'+esc(d.id)+'" data-user="'+esc(m.id)+'" data-kind="'+kind+'" '+(current.includes(kind)?'checked':'')+'> '+kind.replaceAll('_',' ')+'</label>').join('');
   return '<div class="assistant-item"><strong>'+esc(m.display_name||m.email)+'</strong><div class="muted">'+esc(m.role)+' · '+(m.telegram_linked?'Telegram linked':'Telegram not linked')+'</div>'+controls+'<label class="row"><input type="checkbox" data-human-ops-reply data-destination="'+esc(d.id)+'" data-user="'+esc(m.id)+'" '+(Number(p.can_reply)===1?'checked':'')+'> Can send customer-bound replies</label>'+(APP.role==='owner'&&m.telegram_linked?'<button class="btn" data-save-human-ops-permission data-destination="'+esc(d.id)+'" data-user="'+esc(m.id)+'">Save access</button>':'')+'</div>';
  }).join('');
  return '<div class="card" style="margin-top:12px"><h4>Group access · '+esc(d.name)+'</h4><p class="muted">Owners always have full authority. Other linked team members start with no group authority; choose allowed request types and reply access.</p>'+ (actors||'<div class="empty">No non-owner team members.</div>')+'</div>';
 }).join('');
 return '<div class="spread"><div><h1 class="title">Human Operations</h1><p class="sub">Review records are off until enabled per assistant. Operations groups are separate internal destinations.</p></div><button class="btn primary" data-action="new-human-approval">Create review request</button></div>'+ 
 '<div class="card"><h3>Assistant settings</h3>'+state.assistants.map(a=>{const s=enabled.get(a.id)||{};return '<div class="assistant-item"><div class="spread"><div><strong>'+esc(a.name)+'</strong><div class="muted">Approvals '+(Number(s.approvals_enabled)===1?'enabled':'disabled')+'</div></div><label><input type="checkbox" data-approval-setting="'+esc(a.id)+'" '+(Number(s.approvals_enabled)===1?'checked':'')+'> Enable approvals</label></div><label><input type="checkbox" data-pause-conversation="'+esc(a.id)+'" '+(Number(s.pause_conversation)===1?'checked':'')+'> Pause assistant replies while a human review is pending</label><div class="field"><label>Neutral acknowledgement while review is pending</label><input class="input" data-human-ack="'+esc(a.id)+'" maxlength="600" value="'+esc(s.human_acknowledgement||'Thanks, I have that. I’ll continue from here.')+'"></div></div>'}).join('')+'</div>'+ 
 '<div class="card" style="margin-top:16px"><h3>Connect a Telegram operations group</h3><p class="muted">Choose a delivery bot and the assistants allowed to route reviews and follow-up alerts to this private group. Copy the one-time link command into that group from an owner/admin Telegram account already linked to Assist.</p><div class="two"><div class="field"><label>Delivery bot</label><select class="input" id="opsDeliveryAssistant">'+state.assistants.map(a=>'<option value="'+esc(a.id)+'">'+esc(a.name)+'</option>').join('')+'</select></div><div><label class="muted">Assistant scope</label>'+state.assistants.map(a=>'<label class="row"><input type="checkbox" data-ops-assistant="'+esc(a.id)+'"> '+esc(a.name)+'</label>').join('')+'</div></div><button class="btn primary" data-action="link-human-ops-group">Create one-time group link</button><div class="muted" style="margin-top:8px">Follow-up group alerts contain no customer text or draft. Only owners and team members with customer-reply permission can use a group Send action. Ordinary group messages stay internal.</div></div>'+ 
 '<div class="card" style="margin-top:16px"><h3>Connected operations groups</h3>'+(state.humanOpsDestinations.length?'<table class="table"><thead><tr><th>Group</th><th>Delivery bot</th><th>Assistant scope</th><th>Status</th><th></th></tr></thead><tbody>'+state.humanOpsDestinations.map(d=>'<tr><td>'+esc(d.name)+'<div class="muted">'+esc(d.destination_type)+' · '+esc(d.chat_id)+'</div></td><td>'+esc(d.delivery_assistant_name)+'</td><td>'+esc((()=>{try{return JSON.parse(d.assistant_scope_json||'[]').map(id=>state.assistants.find(a=>a.id===id)?.name||id).join(', ')}catch{return ''}})())+'</td><td>'+esc(d.status)+'</td><td><button class="btn" data-human-ops-destination="'+esc(d.id)+'" data-next-status="'+(d.status==='active'?'paused':'active')+'">'+(d.status==='active'?'Pause':'Resume')+'</button> <button class="btn danger" data-human-ops-destination="'+esc(d.id)+'" data-next-status="revoked">Revoke</button></td></tr>').join('')+'</tbody></table>':'<div class="empty">No operations groups connected.</div>')+'</div>'+permissionCards+
 '<div class="card" style="margin-top:16px"><h3>Review history</h3>'+(state.humanApprovals.length?'<table class="table"><thead><tr><th>Assistant</th><th>Request</th><th>Status</th><th>Action</th></tr></thead><tbody>'+state.humanApprovals.map(a=>'<tr><td>'+esc(a.assistant_name)+'</td><td><strong>'+esc(a.kind)+'</strong><div class="muted">'+esc(a.question)+'</div></td><td>'+esc(a.status)+'</td><td>'+(a.status==='pending'?'<button class="btn" data-approval-decision="approved" data-approval-id="'+esc(a.id)+'">Approve</button> <button class="btn danger" data-approval-decision="rejected" data-approval-id="'+esc(a.id)+'">Reject</button>':'')+'</td></tr>').join('')+'</tbody></table>':'<div class="empty">No review requests.</div>')+'</div>';
}
function render_reminders(){return '<div class="spread"><div><h1 class="title">Reminders</h1><p class="sub">Scheduled messages are delivered by the connected Telegram assistant.</p></div><button class="btn primary" data-action="new-reminder">New reminder</button></div><div class="card">'+(state.reminders.length?'<table class="table"><thead><tr><th>Assistant</th><th>Due</th><th>Status</th><th></th></tr></thead><tbody>'+state.reminders.map(r=>'<tr><td>'+esc(r.assistant_name)+'</td><td>'+new Date(r.due_at*1000).toLocaleString()+'</td><td>'+esc(r.last_error==='delivery_outcome_unknown'?'Delivery uncertain — review before retrying':r.status==='sending'?'Sending':r.status)+'</td><td>'+(r.status==='scheduled'?'<button class="btn danger" data-cancel-reminder="'+r.id+'">Cancel</button>':'')+'</td></tr>').join('')+'</tbody></table>':'<div class="empty">No reminders.</div>')+'</div>'}
function render_growth(){
 const owner=APP.role==='owner',quota=state.growthQuota,full=Number(quota.used)>=Number(quota.maximum);
 const rows=state.growthPolicies.map(p=>{const entitled=Number(p.entitled)===1,connected=Number(p.telegram_connected)===1&&Number(p.telegram_enabled)===1&&p.status==='active';return '<div class="assistant-item spread"><div><strong>'+esc(p.name)+'</strong><div class="muted">'+(entitled?(connected?'Telegram connected':'Connect an active Telegram assistant first'):'Not enabled by Mkety Operator')+'</div></div><label><input type="checkbox" data-growth-enabled="'+esc(p.assistant_id)+'" '+(Number(p.enabled)===1?'checked':'')+' '+(!owner||(!entitled||!connected||full)&&Number(p.enabled)!==1?'disabled':'')+'> Enable Growth</label></div>'}).join('');
 return '<h1 class="title">Growth &amp; Campaigns</h1><p class="sub">Operator entitlement and owner opt-in are required for each assistant. Enabling a policy does not send messages or activate a campaign.</p><div class="card"><h3>Assistant policies</h3><p class="muted">Growth slots: '+esc(quota.used)+' / '+esc(quota.maximum)+' enabled. '+(full?'Disable one assistant before enabling another, or ask Operator for more slots.':'Only Growth-enabled assistants use slots.')+'</p>'+ (rows||'<div class="empty">No assistants yet.</div>')+'</div><div class="card" style="margin-top:16px"><div class="spread"><h3>Campaigns</h3>'+(state.growthPolicies.some(p=>Number(p.entitled)===1&&Number(p.enabled)===1)?'<button class="btn primary" data-growth-new>New campaign</button>':'')+'</div>'+ (state.growthCampaigns.map(g=>'<div class="assistant-item"><div class="spread"><strong>'+esc(g.name)+'</strong><span class="pill">'+esc(g.status)+'</span></div><p class="muted">General '+esc(g.general_chat_id)+' · VIP '+esc(g.vip_chat_id)+' · '+(g.verified_at?'Channels last verified':'Verification required')+'</p><button class="btn" data-growth-open="'+esc(g.id)+'">'+(g.status==='active'?'Manage template &amp; actions':'Manage draft &amp; actions')+'</button> <button class="btn" data-growth-schedule="'+esc(g.id)+'">Schedules</button> <button class="btn" data-growth-contacts="'+esc(g.id)+'">Contacts</button> '+(Number(state.features.growth_analytics_enabled)===1?'<button class="btn" data-growth-analytics="'+esc(g.id)+'">Analytics</button>':'')+' <button class="btn" data-growth-vip="'+esc(g.id)+'">VIP verification</button> '+(g.status==='active'?'<button class="btn danger" data-growth-pause="'+esc(g.id)+'">Pause</button>':(['draft','paused'].includes(g.status)?'<button class="btn" data-growth-verify="'+esc(g.id)+'">Verify channels</button> '+(owner?'<button class="btn" data-growth-edit="'+esc(g.id)+'">Edit settings</button> ':'')+(owner?'<button class="btn primary" data-growth-activate="'+esc(g.id)+'">'+(g.status==='paused'?'Resume':'Activate')+'</button>':''):''))+(owner&&['draft','paused'].includes(g.status)?' <button class="btn" data-growth-archive="'+esc(g.id)+'">Archive</button>':owner&&g.status==='archived'?' <button class="btn" data-growth-restore="'+esc(g.id)+'">Restore</button>':'')+(owner&&['draft','paused','archived'].includes(g.status)?' <button class="btn danger" data-growth-delete="'+esc(g.id)+'">Delete campaign</button>':'')+'</div>').join('')||'<div class="empty">No campaigns yet.</div>')+'</div><p class="muted">Only an owner can activate a campaign. Pausing stops new automation, not requests already sent to Telegram. Ordinary assistant messages are unaffected.</p>';
}
function growthError(error){
 const key=String(error?.message||error||'Unknown error');
 const messages={growth_bot_unavailable:'The selected assistant bot is unavailable. Check its Telegram connection.',growth_bot_identity_changed:'The connected bot identity changed. Reconnect the correct bot and verify again.',growth_webhook_registration_failed:'Telegram webhook registration failed. Verify the bot connection and try again.',growth_bot_or_webhook_changed:'Bot identity or webhook changed. Verify the channels again.',growth_studio_post_permission_required:'Give the bot Post Messages administrator permission in the private Content Studio.',growth_channel_verification_failed:'Channel verification failed. Check channel IDs and bot administrator permissions.',growth_activation_configuration_incomplete:'Complete the activation checklist first.',growth_human_approvals_required:'Enable Human Operations and the required verification approval types on this assistant.',growth_invite_creation_failed:'Telegram did not create the invitation. Check the bot can invite users.',growth_not_enabled:'Enable Growth for this campaign’s assistant first.',growth_channels_locked_after_activation:'Channels cannot be changed after first activation. Create a new campaign to use different channels.',growth_configuration_changed_reload:'Configuration changed elsewhere. Reload it before saving again.',growth_item_in_use_or_changed:'This item is referenced by another configuration or has already changed. Remove its references or create a new revision.',growth_use_new_revision:'This campaign has already published content. Create a replacement revision instead.',growth_menu_cycle:'This menu would link back to itself. Choose different menu actions.',growth_action_dependency_changed:'A referenced action, content item, qualification method or sequence changed. Reload and choose an existing item.',growth_broadcast_started_or_changed:'The broadcast has started or its configuration changed. Reload before editing; a started broadcast can only be cancelled.',growth_sequence_no_pending_work_or_campaign_not_paused:'Pause the campaign first and allow in-flight deliveries to finish. Only pending enrollments can be cancelled.',growth_archive_requires_pause_and_no_pending_review:'Pause the campaign and finish open VIP reviews or in-flight deliveries before archiving.',growth_confirmation_required:'Confirm the operation before continuing.',growth_delete_name_confirmation_required:'Type the exact campaign name to confirm permanent deletion.',growth_contact_delete_blocked:'Pause the campaign and clear pending work or stored evidence. Blocked and withdrawn contacts cannot be reset individually.',growth_contact_or_channel_unverified:'Contact or channel is not verified with the currently connected bot.',growth_contact_not_qualifiable:'Contact is no longer eligible for website qualification or has withdrawn.',vip_membership_unconfirmed:'Telegram did not confirm VIP membership. Try again shortly.',vip_membership_rate_limited:'Telegram rate-limited the membership check. Try again later.',vip_membership_bot_or_channel_unavailable:'Telegram rejected the VIP lookup. Verify that the connected bot is still an administrator of the exact VIP channel.',vip_membership_invalid_user:'Invalid Telegram contact ID.',growth_delete_requires_no_pending_work_or_stored_evidence:'Finish open reviews, remove stored screenshots, release evidence holds and allow in-flight work to settle before deleting.',growth_sequence_edit_requires_pause_or_reset:'Pause the campaign, reload the sequence, and confirm a reset if it has enrollments.',growth_sequence_key_exists_edit_existing:'This sequence key already exists. Pause and edit the existing sequence, or choose a different key for a separate sequence.',growth_website_acquisition_link_required:'Use a verified bot-generated General request link for website-only acquisition.',campaign_must_be_paused:'Pause the campaign before changing its configuration.',owner_required:'Only the workspace owner can perform this action.',invalid_growth_draft:'Enter a campaign name, distinct valid channel IDs and valid Telegram invitation links.',invalid_growth_action:'Enter a unique key and button label, and choose an action type.',invalid_growth_action_label:'Enter a non-empty button label of up to 120 characters. Commands and reserved labels are not allowed.',growth_label_conflict_or_changed:'This label is already used in the campaign or the action changed. Reload and choose a distinct label.',growth_action_key_conflict:'This action key is already used by this assistant. Choose a unique key.',growth_content_not_found:'Save or select valid content first.',growth_vip_method_not_found:'Create and select a VIP qualification method first.',growth_sequence_not_found:'Create and select a sequence version first.',invalid_growth_menu:'Enter a menu message and select 1–8 existing actions.',growth_menu_actions_invalid:'Menu buttons must exist and have distinct labels.',invalid_growth_welcome:'Select saved content and valid welcome buttons. Reply keyboards do not support URL buttons.',invalid_growth_vip_messages:'Enter non-empty message text and button labels within their length limits, or use the defaults.',invalid_growth_vip_method:'Enter a method name and instructions, require evidence, and confirm independent purchase when applicable.',invalid_growth_sequence:'Enter a sequence key, name and at least one valid step.',invalid_growth_broadcast:'Select content and a valid future broadcast time.',growth_upload_invalid_media:'Choose a supported photo or MP4 video and a caption of at most 1,024 characters.',growth_upload_form_required:'Choose a file or enter text before uploading.',growth_upload_too_large:'The selected file exceeds the upload limit.',growth_activation_conflict:'Another active campaign may already use one of these channels. Check existing campaigns.',growth_activation_attestation_required:'Confirm all three activation statements.'};
 const parts=key.split(':'),channel=({general:'General channel',vip:'VIP channel',studio:'Content Studio'})[parts[1]]||'Channel';
 if(parts[0]==='growth_channel_unavailable')return channel+': Telegram cannot find the channel or the ID is incorrect.';
 if(parts[0]==='growth_private_channel_required')return channel+' must be private (no public username).';
 if(parts[0]==='growth_admin_invite_permission_required')return channel+': add the connected bot as administrator with the required invite permission (General/VIP).';
 return messages[key]||key.replaceAll('_',' ');
}
function growthReadiness(g){
 return [
  ['Channel verification',Boolean(g.verified_at),'Verify the configured General, VIP and optional Studio channels.'],
  ['General join-request link',Boolean(g.general_invite_url),'Enter a General link or generate one in VIP verification.'],
  ['Protected VIP invitation',Boolean(g.vip_invite_url&&g.vip_link_verified_at&&g.vip_link_bot_id===g.verified_bot_id),'Generate a protected VIP link using the connected bot in VIP verification.'],
  ['General link identity',Boolean((g.general_link_verified_at==null&&g.general_link_bot_id==null)||(g.general_link_verified_at&&g.general_link_bot_id===g.verified_bot_id)),'Regenerate the General link if the bot changed.'],
  ['Welcome content',Boolean(g.welcome_content_id),'Save content, select it in Welcome, then click Save welcome.'],
  ['Automatic General approval',Number(g.auto_approve)===1,'Enable automatic approval in Edit campaign settings.']
 ];
}
function growthReadinessHtml(g){return '<div class="card"><h3>Activation checklist</h3>'+growthReadiness(g).map(x=>'<div class="assistant-item"><strong>'+(x[1]?'✓ Ready':'○ Required')+' · '+esc(x[0])+'</strong>'+(!x[1]?'<p class="muted">'+esc(x[2])+'</p>':'')+'</div>').join('')+'</div>'}
async function openGrowthActivation(id){
 const path='/api/growth/campaigns/'+encodeURIComponent(id),d=await api(path),g=d.campaign;
 const ready=growthReadiness(g).every(x=>x[1]);
 openModal('<h2>'+esc(g.status==='paused'?'Resume campaign':'Activate campaign')+'</h2><p>'+esc(g.name)+'</p>'+growthReadinessHtml(g)+'<p class="muted">The server rechecks current permissions and Human Operations at activation.</p><p><button class="btn" id="growthActivationEdit">Edit settings</button> <button class="btn" id="growthActivationWelcome">Welcome &amp; content</button> <button class="btn" id="growthActivationVip">VIP verification</button></p><label><input type="checkbox" id="growthProtectedConfirm"> I confirm the general and VIP links require join requests, VIP is private, and no other invite bypasses VIP approval.</label><br><label><input type="checkbox" id="growthGeneralConfirm"> I authorize automatic approval of general-channel requests and the configured welcome.</label><br><label><input type="checkbox" id="growthScheduleConfirm"> I understand due or overdue messages and approvals can resume for eligible contacts.</label><p><label><input type="checkbox" id="growthWebsiteOnly" '+(Number(g.external_consent_enabled)===1?'checked':'')+'> Campaign entry links are distributed through my website/ad funnel to people who already accepted promotions.</label></p><p class="muted">No additional Telegram subscription is needed for this campaign.</p><p><button class="btn primary" id="growthActivateSubmit" disabled>Confirm activation</button></p><p role="alert" id="growthActivationError"></p>');
 byId('growthActivationEdit').onclick=()=>openGrowthSettings(id).catch(e=>toastMsg(growthError(e)));
 byId('growthActivationWelcome').onclick=()=>openGrowthDraft(id).catch(e=>toastMsg(growthError(e)));
 byId('growthActivationVip').onclick=()=>openGrowthVip(id).catch(e=>toastMsg(growthError(e)));
 const checks=['growthProtectedConfirm','growthGeneralConfirm','growthScheduleConfirm'],button=byId('growthActivateSubmit');
 const enable=()=>button.disabled=!ready||!checks.every(key=>byId(key).checked);checks.forEach(key=>byId(key).onchange=enable);
 button.onclick=async()=>{button.disabled=true;try{await api(path+'/activate',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({protectedLinksConfirmed:byId('growthProtectedConfirm').checked,generalRequestsConfirmed:byId('growthGeneralConfirm').checked,resumeScheduledConfirmed:byId('growthScheduleConfirm').checked,websiteOnlyAcquisition:byId('growthWebsiteOnly').checked})});closeModal();await refresh();toastMsg('Campaign active')}catch(e){byId('growthActivationError').textContent=growthError(e);enable()}};
}
async function openGrowthSettings(id){
 const g=id?(await api('/api/growth/campaigns/'+encodeURIComponent(id))).campaign:null;
 const locked=!!g&&(g.status!=='draft'||!!g.activated_at),options=state.growthPolicies.filter(p=>g?p.assistant_id===g.assistant_id:Number(p.entitled)===1&&Number(p.enabled)===1).map(p=>'<option value="'+esc(p.assistant_id)+'">'+esc(p.name)+'</option>').join('');
 const field=(label,key,value,placeholder='',disabled=false)=>'<div class="field"><label for="'+key+'">'+esc(label)+'</label><input class="input" id="'+key+'" value="'+esc(value||'')+'" placeholder="'+esc(placeholder)+'" '+(disabled?'disabled':'')+'></div>';
 openModal('<h2>'+(g?'Edit campaign settings':'New growth campaign')+'</h2>'+field('Name','growthName',g?.name)+'<div class="field"><label>Assistant</label><select class="input" id="growthAssistant" '+(g?'disabled':'')+'>'+options+'</select></div><div class="field"><label>Acquisition mode</label><select class="input" id="growthMode"><option value="channel_first">Channel first</option><option value="bot_first">Bot first</option></select></div>'+field('General channel ID','growthGeneral',g?.general_chat_id,'-100...',locked)+field('VIP channel ID','growthVip',g?.vip_chat_id,'-100...',locked)+field('Private Content Studio channel ID (optional)','growthStudio',g?.studio_chat_id,'-100...',locked)+field('General join-request link','growthGeneralLink',g?.general_invite_url,'https://t.me/+...')+field('VIP join-request link','growthVipLink',g?.vip_invite_url,'https://t.me/+...')+field('Admin or Business chat link (optional)','growthAdminLink',g?.admin_chat_url,'https://t.me/m/...')+'<p class="muted">'+(locked?'Channel identities are locked after first activation. Use a new campaign for different channels.':'Changing channel IDs requires verification again.')+' Generate a protected VIP invitation in VIP verification.</p><label><input type="checkbox" id="growthAuto" '+(!g||Number(g.auto_approve)===1?'checked':'')+'> Auto-approve general requests when activated</label><div class="row"><button class="btn primary" id="saveGrowthDraft">'+(g?'Save settings':'Save draft')+'</button></div><p role="alert" id="growthSettingsError"></p>');
 byId('growthMode').value=g?.acquisition_mode||'channel_first';
 byId('saveGrowthDraft').onclick=async()=>{const btn=byId('saveGrowthDraft');btn.disabled=true;try{
 const body={expected:g||null,name:byId('growthName').value,assistantId:g?.assistant_id||byId('growthAssistant').value,acquisitionMode:byId('growthMode').value,generalChatId:byId('growthGeneral').value,vipChatId:byId('growthVip').value,studioChatId:byId('growthStudio').value,generalInviteUrl:byId('growthGeneralLink').value,vipInviteUrl:byId('growthVipLink').value,adminChatUrl:byId('growthAdminLink').value,autoApprove:byId('growthAuto').checked};
 await api('/api/growth/campaigns'+(g?'/'+encodeURIComponent(id):''),{method:g?'PATCH':'POST',headers:{'content-type':'application/json'},body:JSON.stringify(body)});closeModal();await refresh();toastMsg(g?'Campaign settings saved':'Campaign draft saved')}catch(e){btn.disabled=false;byId('growthSettingsError').textContent=growthError(e)}};
}
function newGrowthCampaign(){return openGrowthSettings().catch(e=>toastMsg(growthError(e)))}
async function openGrowthVerify(id){
 const path='/api/growth/campaigns/'+encodeURIComponent(id),g=(await api(path)).campaign;
 openModal('<h2>Verify channels · '+esc(g.name)+'</h2><p class="muted">The connected bot must be an administrator with Invite Users permission in General/VIP and Post Messages permission in the optional private Content Studio. VIP and Studio must be private.</p><div id="growthVerifyStatus"><p>Checking General '+esc(g.general_chat_id)+', VIP '+esc(g.vip_chat_id)+(g.studio_chat_id?', Studio '+esc(g.studio_chat_id):'')+'…</p></div><p><button class="btn" id="growthVerifyEdit">Edit settings</button> <button class="btn" id="growthVerifyRetry" disabled>Verify again</button></p>');
 byId('growthVerifyEdit').onclick=()=>openGrowthSettings(id).catch(e=>toastMsg(growthError(e)));
 const run=async()=>{const out=byId('growthVerifyStatus'),btn=byId('growthVerifyRetry');btn.disabled=true;out.textContent='Checking live Telegram permissions…';try{const result=await api(path+'/verify',{method:'POST'});out.textContent='Verified General and VIP'+(g.studio_chat_id?' and Content Studio':'')+' with @'+result.botUsername+'. Protected VIP invitation verification is separate.';await refresh()}catch(e){out.textContent=growthError(e);try{await refresh()}catch{}}finally{btn.disabled=false}};byId('growthVerifyRetry').onclick=run;await run();
}
async function openGrowthVipTemplate(id){
 const path='/api/growth/campaigns/'+encodeURIComponent(id),[d,v]=await Promise.all([api(path),api(path+'/vip-methods')]),g=d.campaign;
 if((d.actions||[]).some(a=>['tplvip_','tplinfo_','tplreviews_','tplyes_','tplno_'].some(prefix=>a.action_key.startsWith(prefix))))return openGrowthDraft(id);
 const content='<option value="">Use text below</option>'+(d.content||[]).map(c=>'<option value="'+esc(c.id)+'">'+esc(c.kind+' · '+(c.source_message_id?'#'+c.source_message_id+' · ':'')+(c.text||'Telegram media').slice(0,80))+'</option>').join('');
 const methods='<option value="">Create screenshot-only verification method</option>'+(v.methods||[]).filter(m=>Number(m.require_photo)===1&&Number(m.require_reference)===0).map(m=>'<option value="'+esc(m.id)+'">'+esc(m.name)+'</option>').join('');
 const field=(label,id,value)=>'<div class="field"><label for="'+id+'">'+esc(label)+'</label><input class="input" id="'+id+'" value="'+esc(value)+'"></div>';
 const area=(label,id,value)=>'<div class="field"><label for="'+id+'">'+esc(label)+'</label><textarea class="input" id="'+id+'">'+esc(value)+'</textarea></div>';
 const select=(label,id,options)=>'<div class="field"><label for="'+id+'">'+esc(label)+'</label><select class="input" id="'+id+'">'+options+'</select></div>';
 const labels=['I want to join VIP','What are Deriv Indices?','Testimonials / Reviews','Yes, I have a Deriv account','No, I do not have'];
 const onboarding=prefix=>select('Onboarding content (optional)',prefix+'Content',content)+area('Onboarding instructions (if not selecting content)',prefix+'Text','')+field('External link URL (optional)',prefix+'Url','')+field('Link button label (optional)',prefix+'Label','')+field('Application validity in days',prefix+'Days','30');
 openModal('<h2>VIP conversion template · '+esc(g.name)+'</h2><p>Use {{first_name}} in text or media captions to greet each recipient by their Telegram first name. Channel-first template. Creates five editable actions and connects existing or new content and verification methods. Preserves channels, links, schedules and contacts. No messages are sent when applied.</p>'+labels.map((x,i)=>field('Button '+(i+1),'tplLabel'+i,x)).join('')+area('VIP question','tplQuestion','Do you already have a Deriv account?')+select('Welcome content','tplWelcomeId',content)+area('Welcome text (only required if no saved content selected)','tplWelcome','Welcome!')+select('Educational content','tplInfoId',content)+area('Educational text (if no content selected)','tplInfo','')+field('Educational link URL (optional)','tplInfoUrl','')+field('Educational link button label (defaults to Open link)','tplInfoLinkLabel','')+select('Testimonials content','tplReviewsId',content)+area('Testimonials text (if no content selected)','tplReviews','')+field('Testimonials link URL (optional)','tplReviewsUrl','')+field('Testimonials link button label (defaults to Open link)','tplReviewsLinkLabel','')+select('Existing account verification','tplYesMethod',methods)+field('Existing account method name','tplYesName','Existing Deriv account')+onboarding('tplYes')+area('Verification instructions (optional)','tplYesInstructions','')+select('New account verification','tplNoMethod',methods)+field('New account method name','tplNoName','New Deriv account')+onboarding('tplNo')+area('Verification instructions (optional)','tplNoInstructions','')+'<p class="muted">Use studio content, text or an HTTPS link for either path. Educational and testimonials buttons with only a link open it directly. The screenshot is the only required evidence. The bot automatically prompts for proof. Default validity is 30 days (1–3650 days). Only screenshot-only existing methods are listed. Supply your real onboarding instructions before resuming.</p><button class="btn primary" id="tplApply">Apply template</button> <button class="btn" id="tplBack">Back</button><p role="alert" id="tplError"></p>');
 byId('tplBack').onclick=()=>openGrowthDraft(id).catch(e=>toastMsg(growthError(e)));
 byId('tplApply').onclick=async()=>{const button=byId('tplApply');if(!confirm('Apply the template to this draft or paused campaign? This replaces the welcome action selection without deleting existing content or actions.'))return;button.disabled=true;const val=k=>byId(k).value;try{await api(path+'/vip-template',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({confirmed:true,labels:labels.map((_,i)=>val('tplLabel'+i)),question:val('tplQuestion'),welcome:val('tplWelcome'),welcomeContentId:val('tplWelcomeId'),infoContentId:val('tplInfoId'),infoText:val('tplInfo'),infoUrl:val('tplInfoUrl'),infoLinkLabel:val('tplInfoLinkLabel'),reviewsContentId:val('tplReviewsId'),reviewsText:val('tplReviews'),reviewsUrl:val('tplReviewsUrl'),reviewsLinkLabel:val('tplReviewsLinkLabel'),methodIds:[val('tplYesMethod'),val('tplNoMethod')],methodNames:[val('tplYesName'),val('tplNoName')],instructions:[val('tplYesInstructions'),val('tplNoInstructions')],onboarding:['tplYes','tplNo'].map(p=>({onboardingContentId:val(p+'Content'),text:val(p+'Text'),resourceUrl:val(p+'Url'),resourceLabel:val(p+'Label'),validityDays:val(p+'Days')}))})});await openGrowthDraft(id);await refresh();toastMsg('VIP template applied')}catch(e){byId('tplError').textContent=growthError(e);button.disabled=false}};
}
function openGrowthActionLabel(id,a){
 const path='/api/growth/campaigns/'+encodeURIComponent(id);
 openModal('<h2>Edit button label</h2><p class="muted">Change the visible text (including emojis) without changing the action, its link, content, VIP method or campaign status. Existing inline buttons keep their action links; previously displayed reply keyboards may still show the old label until refreshed by the bot.</p><div class="field"><label for="growthNewLabel">Button label</label><input id="growthNewLabel" class="input" maxlength="120" value="'+esc(a.label)+'"></div><button class="btn primary" id="growthLabelSave">Save label</button> <button class="btn" id="growthLabelBack">Back</button><p role="alert" id="growthLabelError"></p>');
 byId('growthLabelBack').onclick=()=>openGrowthDraft(id).catch(e=>toastMsg(growthError(e)));
 byId('growthLabelSave').onclick=async()=>{const button=byId('growthLabelSave');button.disabled=true;try{await api(path+'/actions/'+encodeURIComponent(a.action_key)+'/label',{method:'PATCH',headers:{'content-type':'application/json'},body:JSON.stringify({label:byId('growthNewLabel').value,expectedLabel:a.label})});await openGrowthDraft(id);toastMsg('Button label saved')}catch(e){byId('growthLabelError').textContent=growthError(e);button.disabled=false}};
 byId('growthNewLabel').focus();
}
async function openGrowthDraft(id){
 const path='/api/growth/campaigns/'+encodeURIComponent(id),[d,v,s]=await Promise.all([api(path),api(path+'/vip-methods'),api(path+'/sequences')]),g=d.campaign;
 const currentContentId=id=>{const match=(d.content||[]).find(c=>c.id===id||JSON.parse(c.alias_ids||'[]').includes(id));return match?.id||''};
 const content='<option value="">Select saved content</option>'+(d.content||[]).map(c=>'<option value="'+esc(c.id)+'" '+(currentContentId(g.welcome_content_id)===c.id?'selected':'')+'>'+esc(c.kind+' · '+(c.source_message_id?'#'+c.source_message_id+' · ':'')+(c.text||'Telegram media').slice(0,80))+'</option>').join('');
 const methods='<option value="">Select qualification method</option>'+(v.methods||[]).map(m=>'<option value="'+esc(m.id)+'">'+esc(m.name)+'</option>').join('');
 const sequences='<option value="">Select sequence version</option>'+(s.sequences||[]).map(q=>'<option value="'+esc(q.sequence_key)+'|'+esc(q.version)+'">'+esc(q.name)+' v'+esc(q.version)+'</option>').join('');
 const owner=APP.role==='owner',unpublished=g.status==='draft'&&!g.activated_at,editable=['draft','paused'].includes(g.status);
 const applied=(d.actions||[]).some(a=>['tplvip_','tplinfo_','tplreviews_','tplyes_','tplno_'].some(prefix=>a.action_key.startsWith(prefix)));
 const labelEditable=owner&&['draft','paused','active'].includes(g.status);
 const messageEditable=['owner','admin'].includes(APP.role)&&['draft','paused','active'].includes(g.status);
 const vipMethodId=a=>{try{return a.kind==='vip'?JSON.parse(a.config_json||'{}').methodId||'':''}catch{return ''}};
 const savedActions='<h3 id="growthSavedActions">Existing template &amp; actions</h3><p class="muted">'+(applied?'VIP template already applied. Edit its existing buttons below; there is no need to apply it again.':'Manage saved buttons and actions below.')+' '+(g.status==='active'?'Button labels can be changed while active. Pause only for action type, links, menu structure or removal.':'Edit labels, destinations and menu membership without changing action keys.')+'</p>'+((d.actions||[]).map(a=>'<div class="assistant-item"><strong>'+esc(a.label)+'</strong> <span class="muted">'+esc(a.kind)+'</span><div class="row">'+(labelEditable?'<button class="btn" data-growth-rename-action="'+esc(a.action_key)+'">Edit button label</button>':'')+(owner&&editable?' <button class="btn" data-growth-manage-action="'+esc(a.action_key)+'">Edit action / remove</button>':'')+(messageEditable&&vipMethodId(a)?' <button class="btn" data-growth-vip-messages="'+esc(vipMethodId(a))+'">Edit verification messages</button>':'')+'</div></div>').join('')||'<p class="muted">No existing actions.</p>')+(owner&&g.status==='active'?'<button class="btn" id="growthPauseToEdit">Pause to edit full configuration</button>':'')+(owner&&editable?'<button class="btn" id="growthNewAction">Add action</button>':'');

 const library='<h3>Saved content</h3><p class="muted">Studio posts sync from Telegram. Edit or delete them in the source channel. Manually saved content can be edited while paused. Source checks run automatically in small batches; unavailable posts are archived after repeated confirmed checks.</p>'+((d.content||[]).map(c=>'<div class="assistant-item"><strong>'+esc(c.kind)+'</strong> · '+esc((c.text||'Telegram media').slice(0,100))+' <span class="muted">'+esc(c.source_message_id?'Studio message #'+c.source_message_id+' · '+(c.studio_missing_count?'Recheck pending':c.studio_checked_at?'Source checked':'Awaiting source check'):'Portal content')+'</span>'+(owner&&editable&&!c.source_message_id?' <button class="btn" data-growth-remove-content="'+esc(c.id)+'">Remove</button>':'')+(owner&&editable&&!c.source_message_id?' <button class="btn" data-growth-edit-content="'+esc(c.id)+'">'+(c.kind==='text'?'Edit text':'Edit caption')+'</button>':'')+'</div>').join('')||'<p class="muted">No saved content.</p>')+((d.archivedContent||[]).length?'<details><summary>Unavailable Studio posts (archived)</summary>'+(d.archivedContent||[]).map(c=>'<div class="assistant-item"><strong>Studio message #'+esc(c.source_message_id)+'</strong> · '+esc((c.text||'Telegram media').slice(0,100))+' <span class="muted">Source unavailable · excluded from future delivery</span></div>').join('')+'</details>':'');
 const parseKeys=value=>{try{const keys=Array.isArray(value)?value:JSON.parse(value||'[]');return Array.isArray(keys)?keys:[]}catch{return []}};
 const orderChoices=(keys=[])=>{const all=d.actions||[];return [...keys.map(k=>all.find(a=>a.action_key===k)).filter(Boolean),...all.filter(a=>!keys.includes(a.action_key))]};
 const choiceRows=(kind,keys=[])=>orderChoices(keys).map(a=>'<div class="assistant-item spread" data-growth-choice-row="'+esc(a.action_key)+'"><label><input type="checkbox" data-growth-'+kind+'-choice="'+esc(a.action_key)+'" '+(keys.includes(a.action_key)?'checked':'')+' '+(!editable?'disabled':'')+'> '+esc(a.label)+'</label>'+(editable?'<div><button type="button" class="btn" data-growth-move-choice="up" aria-label="Move '+esc(a.label)+' up">↑</button> <button type="button" class="btn" data-growth-move-choice="down" aria-label="Move '+esc(a.label)+' down">↓</button></div>':'')+'</div>').join('');
 const menuChoices='<div id="growthMenuChoices">'+choiceRows('menu')+'</div>';
 const actions='<div id="growthWelcomeChoices">'+choiceRows('action',parseKeys(g.welcome_action_keys_json))+'</div>';
 const actionLinks=g.verified_at&&g.verified_bot_username?'<h3>Share action links</h3><p class="muted">Paste a link into a Telegram channel post or button. It opens the bot and runs the selected action after Start. Links work only while this campaign and action are active; channel membership and verification rules still apply.</p>'+((d.actions||[]).map(a=>'<div class="assistant-item"><strong>'+esc(a.label)+'</strong><input class="input" readonly aria-label="'+esc(a.label+' direct Telegram link')+'" value="'+esc('https://t.me/'+g.verified_bot_username+'?start=g_'+a.action_key)+'" data-growth-action-link><button class="btn" data-growth-copy-action="'+esc(a.action_key)+'">Copy link</button></div>').join('')||'<p class="muted">No saved actions.</p>'):'<p class="muted">Verify the Telegram bot to generate direct action links.</p>';
 openModal('<h2>'+esc(g.name)+'</h2>'+(g.acquisition_mode==='channel_first'?'<p><button class="btn '+(owner&&editable&&!applied?'primary':'')+'" id="growthUseVipTemplate">'+(applied?'VIP conversion template · Applied':owner&&editable?'Apply VIP conversion template':'VIP conversion template · Available')+'</button></p>':'')+savedActions+'<p class="muted">Post text, photos or video in your verified private Content Studio, or upload here. Telegram file IDs are stored, not the media files.</p>'+ (g.studio_chat_id&&g.verified_at?'<h3>Upload to private Content Studio</h3><div class="field"><label>Photo (up to 8 MB) or MP4 video (up to 20 MB)</label><input type="file" id="growthStudioFile" accept="image/jpeg,image/png,image/webp,video/mp4" class="input"></div><div class="field"><label>Caption or text</label><textarea id="growthStudioCaption" class="input"></textarea></div><button class="btn" id="growthUploadStudio">Upload to Content Studio</button><p class="muted">Posts only to the private studio, not to customers. For larger videos use Telegram directly.</p>':'<p class="muted">Configure and verify a private Content Studio to upload media here.</p>')+library+'<div class="field"><label>Add text content</label><textarea id="growthText" class="input"></textarea><button class="btn" id="growthSaveText">Save content</button></div><h3>Welcome</h3><div class="field"><label>Content</label><select class="input" id="growthWelcomeContent">'+content+'</select></div><div class="field"><label>Interaction mode</label><p class="muted">New channel contacts receive bot Start links first; this preference applies once private access is established.</p><select class="input" id="growthWelcomeMode"><option value="deep_link">Bot deep link</option><option value="reply">Reply keyboard</option><option value="callback">Inline callback</option></select></div><div class="field"><label>Welcome keyboard buttons (select and arrange)</label><p class="muted">Uncheck to remove a button from the welcome; move selected buttons up or down to set their order, then save welcome.</p>'+actions+'</div><div class="field"><label>Fallback text</label><textarea class="input" id="growthFallback">'+esc(g.fallback_text||'')+'</textarea></div><button class="btn" id="growthSaveWelcome">Save welcome</button> '+(owner&&editable?'<button class="btn danger" id="growthClearWelcome">Clear welcome</button>':'')+actionLinks+'<h3>Actions</h3><div class="field"><label>Existing action</label><select class="input" id="growthEditAction"><option value="">Create new action</option>'+(owner&&editable?(d.actions||[]).map(a=>'<option value="'+esc(a.action_key)+'">'+esc(a.label)+'</option>').join(''):'')+'</select></div><div class="field"><label>Unique key</label><input class="input" id="growthActionKey"></div><div class="field"><label>Button label</label><input class="input" id="growthActionLabel"></div><div class="field"><label>Action type</label><select class="input" id="growthActionType"><option value="content">Send content</option><option value="vip">Join VIP</option><option value="menu">Open menu</option><option value="sequence">Start sequence</option><option value="ai">Ask assistant</option><option value="human">Speak to human</option><option value="url">Admin / Business chat link</option></select></div><div class="field"><label>Content (optional when opening a resource directly)</label><select class="input" id="growthActionContent">'+content+'</select></div><div class="field"><label>Optional resource URL (HTTPS)</label><input class="input" id="growthResourceUrl"></div><div class="field"><label>Resource button label</label><input class="input" id="growthResourceLabel"></div><div class="field"><label><input type="checkbox" id="growthOpenResourceDirectly"> Open resource directly from the menu (no intermediate bot message)</label><p class="muted">Uses an inline URL button. No content is required or sent in this mode; an existing content selection can be retained.</p></div><div class="field"><label>Repeat clicks</label><select class="input" id="growthRepeatBehavior"><option value="reuse">Reuse previously sent content (recommended)</option><option value="resend">Send content every time</option></select><p class="muted">Reuse sends a quiet reply pointing to the original message instead of copying the content. New or edited content can be sent again.</p></div><div class="field"><label>Optional menu reminder text</label><textarea class="input" id="growthMenuPrompt" maxlength="4096" placeholder="Leave blank to send no extra menu message"></textarea><p class="muted">Only sent when this action runs, not when a link opens directly.</p></div><div class="field"><label>Admin / Business link (for URL action)</label><input class="input" id="growthActionUrl" value="'+esc(g.admin_chat_url||'')+'"></div><div class="field"><label>VIP qualification method (for VIP action)</label><select class="input" id="growthActionMethod">'+methods+'</select></div><div class="field"><label>VIP onboarding content (optional)</label><select class="input" id="growthVipOnboardingContent">'+content+'</select></div><div class="field"><label>VIP application validity in days</label><input class="input" type="number" min="1" max="3650" id="growthVipValidity" placeholder="Default: 30 for templates, 7 otherwise"></div><div class="field"><label>Sequence version (for sequence action)</label><select class="input" id="growthActionSequence">'+sequences+'</select></div><div class="field"><label>Menu message (for menu action)</label><textarea class="input" id="growthMenuText" placeholder="Choose a verification method"></textarea></div><div class="field"><label><input type="checkbox" id="growthHideForVipMembers"> Hide VIP joining action for existing VIP members</label><p class="muted">Applies to the VIP template joining menu and its direct links.</p></div><div class="field"><label>Menu buttons (select and arrange)</label><p class="muted">Uncheck to remove a button from this menu. Use the arrows to set the order, then save changes.</p>'+menuChoices+'</div><button class="btn" id="growthSaveAction">Save action</button> <button class="btn danger" id="growthRemoveAction" disabled>Remove selected action</button><p class="muted">To delete an action, first uncheck it from Welcome, menus and schedules that reference it and save those changes. Historical or in-flight references may prevent permanent removal. Existing Telegram buttons with this key will execute the updated action.</p>');
 dialog.querySelectorAll('[data-growth-copy-action]').forEach(el=>el.onclick=async()=>{const link=el.parentElement.querySelector('[data-growth-action-link]').value;try{await navigator.clipboard.writeText(link);toastMsg('Action link copied')}catch{prompt('Copy direct Telegram action link:',link)}});
 if(byId('growthUseVipTemplate'))byId('growthUseVipTemplate').onclick=()=>{if(applied){byId('growthSavedActions').scrollIntoView({block:'start'});return}if(!owner||!editable){toastMsg('An owner can apply the template to a draft or paused channel-first campaign.');return}openGrowthVipTemplate(id).catch(e=>toastMsg(growthError(e)))};
 byId('growthWelcomeMode').value=g.welcome_mode||'deep_link';
 const actionFields={content:['growthActionContent','growthResourceUrl','growthResourceLabel','growthOpenResourceDirectly','growthRepeatBehavior','growthMenuPrompt'],vip:['growthActionMethod','growthVipOnboardingContent','growthVipValidity','growthResourceUrl','growthResourceLabel'],sequence:['growthActionSequence'],url:['growthActionUrl'],menu:['growthMenuText','growthHideForVipMembers','growthMenuPrompt']};
 const dynamicIds=['growthActionContent','growthActionMethod','growthActionSequence','growthActionUrl','growthMenuText','growthResourceUrl','growthResourceLabel','growthVipOnboardingContent','growthVipValidity','growthOpenResourceDirectly','growthHideForVipMembers','growthRepeatBehavior','growthMenuPrompt'];
 const showActionFields=()=>{const kind=byId('growthActionType').value;for(const field of dynamicIds){const element=byId(field);element.closest('.field').hidden=!(actionFields[kind]||[]).includes(field)}const choice=dialog.querySelector('[data-growth-menu-choice]');if(choice)choice.closest('.field').hidden=kind!=='menu'};
 byId('growthActionType').onchange=showActionFields;byId('growthActionContent').value='';showActionFields();
 const wireChoiceOrder=container=>container.querySelectorAll('[data-growth-move-choice]').forEach(btn=>btn.onclick=()=>{const row=btn.closest('[data-growth-choice-row]');if(btn.dataset.growthMoveChoice==='up'&&row.previousElementSibling)row.parentElement.insertBefore(row,row.previousElementSibling);else if(btn.dataset.growthMoveChoice==='down'&&row.nextElementSibling)row.parentElement.insertBefore(row.nextElementSibling,row)});
 wireChoiceOrder(byId('growthWelcomeChoices'));wireChoiceOrder(byId('growthMenuChoices'));
 let editingAction=false,selectedAction=null;
 byId('growthEditAction').onchange=()=>{const a=(d.actions||[]).find(x=>x.action_key===byId('growthEditAction').value);selectedAction=a||null;editingAction=Boolean(a)&&editable;let cfg={};try{cfg=JSON.parse(a?.config_json||'{}')}catch{}
 byId('growthActionKey').value=editingAction?a.action_key:'';byId('growthActionKey').disabled=editingAction;
 byId('growthActionLabel').value=a?.label||'';byId('growthActionType').value=a?.kind||'content';
 byId('growthActionContent').value=currentContentId(cfg.contentId);byId('growthResourceUrl').value=cfg.resourceLink?.url||'';byId('growthResourceLabel').value=cfg.resourceLink?.label||'';byId('growthOpenResourceDirectly').checked=cfg.openResourceDirectly===true;byId('growthRepeatBehavior').value=cfg.repeatBehavior==='resend'?'resend':'reuse';byId('growthMenuPrompt').value=cfg.menuPrompt||'';byId('growthActionUrl').value=cfg.url||g.admin_chat_url||'';byId('growthActionMethod').value=cfg.methodId||'';byId('growthVipOnboardingContent').value=currentContentId(cfg.onboardingContentId);byId('growthVipValidity').value=cfg.validityDays||'';
 byId('growthActionSequence').value=cfg.sequenceKey?cfg.sequenceKey+'|'+cfg.sequenceVersion:'';byId('growthMenuText').value=cfg.message||'';byId('growthHideForVipMembers').checked=cfg.hideForVipMembers===true;
 const menuKeys=parseKeys(cfg.actionKeys),menuRows=byId('growthMenuChoices');
 menuRows.innerHTML=choiceRows('menu',menuKeys);wireChoiceOrder(menuRows);
 byId('growthSaveAction').textContent=editingAction?'Save changes':a?'Save replacement action':'Save action';byId('growthRemoveAction').disabled=!editingAction||!owner||!editable;showActionFields()};
 const focusAction=key=>{byId('growthEditAction').value=key;byId('growthEditAction').onchange();byId('growthActionLabel').focus();byId('growthActionLabel').scrollIntoView({block:'center'})};
 dialog.querySelectorAll('[data-growth-manage-action]').forEach(el=>el.onclick=()=>focusAction(el.dataset.growthManageAction));
 if(byId('growthNewAction'))byId('growthNewAction').onclick=()=>focusAction('');
 dialog.querySelectorAll('[data-growth-vip-messages]').forEach(el=>el.onclick=()=>openGrowthVipMessages(id,el.dataset.growthVipMessages,'draft').catch(e=>toastMsg(growthError(e))));
 dialog.querySelectorAll('[data-growth-rename-action]').forEach(el=>el.onclick=()=>{const a=(d.actions||[]).find(x=>x.action_key===el.dataset.growthRenameAction);if(a)openGrowthActionLabel(id,a)});
 if(byId('growthPauseToEdit'))byId('growthPauseToEdit').onclick=async()=>{if(!confirm('Pause this campaign to edit its action structure? New campaign automation will stop until you explicitly resume.'))return;try{await api(path+'/pause',{method:'POST'});await openGrowthDraft(id);await refresh();toastMsg('Campaign paused for editing')}catch(e){toastMsg(growthError(e))}};
 if(!editable){['growthSaveWelcome','growthSaveAction','growthSaveText'].forEach(key=>byId(key).disabled=true);const note=document.createElement('p');note.className='muted';note.textContent='Existing button labels can be edited above. Pause before changing welcome, action structure or text content.';dialog.prepend(note)}

 const upload=byId('growthUploadStudio');if(upload)upload.onclick=async()=>{upload.disabled=true;try{const form=new FormData(),file=byId('growthStudioFile').files[0];if(file)form.set('file',file);form.set('caption',byId('growthStudioCaption').value);await api(path+'/studio-upload',{method:'POST',body:form});await openGrowthDraft(id);toastMsg('Content uploaded to private studio')}catch(e){upload.disabled=false;toastMsg(growthError(e))}};
 const write=async(suffix,method,body)=>{await api(path+suffix,{method,headers:{'content-type':'application/json'},body:JSON.stringify(body)});await openGrowthDraft(id);await refresh();toastMsg('Draft saved')};
 let editingContent=null;
 dialog.querySelectorAll('[data-growth-edit-content]').forEach(el=>el.onclick=()=>{const c=(d.content||[]).find(c=>c.id===el.dataset.growthEditContent);if(!c)return;editingContent=c;byId('growthText').value=c.text;byId('growthSaveText').textContent=editingContent?'Save text changes':'Save new text revision';byId('growthText').focus()});
 dialog.querySelectorAll('[data-growth-remove-content]').forEach(el=>el.onclick=async()=>{if(!confirm('Remove this unreferenced content? Studio posts are not deleted from Telegram.'))return;try{await write('/content/'+encodeURIComponent(el.dataset.growthRemoveContent),'DELETE',{confirmed:true})}catch(e){toastMsg(growthError(e))}});
 byId('growthRemoveAction').onclick=async()=>{if(!editingAction||!confirm('Remove this unreferenced action? Old Telegram buttons may stop working.'))return;try{await write('/actions/'+encodeURIComponent(byId('growthActionKey').value),'DELETE',{confirmed:true})}catch(e){toastMsg(growthError(e))}};
 byId('growthSaveText').onclick=()=>editingContent?write('/content/'+encodeURIComponent(editingContent.id),'PATCH',{confirmed:true,kind:editingContent.kind,expectedText:editingContent.text,text:byId('growthText').value}).catch(e=>toastMsg(growthError(e))):write('/content','POST',{text:byId('growthText').value}).catch(e=>toastMsg(growthError(e)));
 if(byId('growthClearWelcome'))byId('growthClearWelcome').onclick=()=>{if(confirm('Clear welcome content and all welcome buttons? Configure a new welcome before activating.'))write('/welcome','DELETE',{confirmed:true}).catch(e=>toastMsg(growthError(e)))};
 byId('growthSaveWelcome').onclick=()=>write('/welcome','PATCH',{expected:{welcome_content_id:g.welcome_content_id,welcome_mode:g.welcome_mode,welcome_action_keys_json:g.welcome_action_keys_json,fallback_text:g.fallback_text},contentId:byId('growthWelcomeContent').value,mode:byId('growthWelcomeMode').value,actionKeys:[...dialog.querySelectorAll('[data-growth-action-choice]:checked')].map(el=>el.dataset.growthActionChoice),fallbackText:byId('growthFallback').value}).catch(e=>toastMsg(growthError(e)));
 byId('growthSaveAction').onclick=()=>write('/actions',editingAction?'PATCH':'POST',{expected:editingAction?selectedAction:null,key:byId('growthActionKey').value,label:byId('growthActionLabel').value,kind:byId('growthActionType').value,contentId:byId('growthActionContent').value,repeatBehavior:byId('growthRepeatBehavior').value,menuPrompt:byId('growthMenuPrompt').value,openResourceDirectly:byId('growthActionType').value==='content'&&byId('growthOpenResourceDirectly').checked,resourceUrl:['content','vip'].includes(byId('growthActionType').value)?byId('growthResourceUrl').value:'',resourceLabel:['content','vip'].includes(byId('growthActionType').value)?byId('growthResourceLabel').value:'',url:byId('growthActionUrl').value,methodId:byId('growthActionMethod').value,onboardingContentId:byId('growthVipOnboardingContent').value,validityDays:byId('growthVipValidity').value,sequenceKey:byId('growthActionSequence').value.split('|')[0],sequenceVersion:Number(byId('growthActionSequence').value.split('|')[1]),message:byId('growthMenuText').value,hideForVipMembers:byId('growthActionType').value==='menu'&&byId('growthHideForVipMembers').checked,actionKeys:[...dialog.querySelectorAll('[data-growth-menu-choice]:checked')].map(el=>el.dataset.growthMenuChoice)}).catch(e=>toastMsg(growthError(e)));
}
async function openGrowthVipMessages(id,methodId,back='vip'){
 const path='/api/growth/campaigns/'+encodeURIComponent(id),d=await api(path+'/vip-methods'),m=(d.methods||[]).find(x=>x.id===methodId);
 if(!m)throw Error('growth_vip_method_not_found');
 const fields=d.messageFields||[],defaults=m.messageDefaults||{},overrides=m.messageOverrides||{};
 const field=(entry,i)=>{const [key,label,max]=entry,value=overrides[key]??defaults[key]??'',inputId='growthVipCopy'+i;return '<div class="field"><label for="'+inputId+'">'+esc(label)+'</label>'+(max<=120?'<input class="input" id="'+inputId+'" maxlength="'+max+'" value="'+esc(value)+'">':'<textarea class="input" id="'+inputId+'" maxlength="'+max+'" rows="'+(key==='instructions'?8:3)+'">'+esc(value)+'</textarea>')+'<button type="button" class="btn" data-growth-copy-default="'+i+'">Use default</button></div>'};
 const goBack=()=>back==='draft'?openGrowthDraft(id):openGrowthVip(id);
 openModal('<h2>Verification messages · '+esc(m.name)+'</h2><p class="muted">Edit the complete text sent when this qualification method is selected, including the /cancelvip footer, proof button and later replies. The same method may be shared by multiple actions. Changes apply to future responses, including open applications; they do not change proof requirements, commands, approvals or invitation destinations. Use {{first_name}} in message text to personalize it.</p>'+fields.map(field).join('')+'<p class="muted">Keep evidence instructions consistent with the required screenshot/reference settings. Never request passwords, PINs or card details.</p><button class="btn primary" id="growthVipCopySave">Save messages</button> <button class="btn" id="growthVipCopyReset">Restore defaults</button> <button class="btn" id="growthVipCopyBack">Back</button><p role="alert" id="growthVipCopyError"></p>');
 dialog.querySelectorAll('[data-growth-copy-default]').forEach(el=>el.onclick=()=>{const i=Number(el.dataset.growthCopyDefault);byId('growthVipCopy'+i).value=defaults[fields[i][0]]||''});
 byId('growthVipCopyReset').onclick=()=>{if(confirm('Restore the default text for all verification messages? Save to apply.'))fields.forEach(([key],i)=>byId('growthVipCopy'+i).value=defaults[key]||'')};
 byId('growthVipCopyBack').onclick=()=>goBack().catch(e=>toastMsg(growthError(e)));
 byId('growthVipCopySave').onclick=async()=>{const button=byId('growthVipCopySave');button.disabled=true;try{const messages={};fields.forEach(([key],i)=>{const value=byId('growthVipCopy'+i).value.trim();if(value!==String(defaults[key]||'').trim())messages[key]=value});await api(path+'/vip-methods/'+encodeURIComponent(methodId)+'/messages',{method:'PATCH',headers:{'content-type':'application/json'},body:JSON.stringify({messages,expectedMessages:m.customer_messages_json??null,expectedInstructions:m.instructions})});await goBack();toastMsg('Verification messages saved')}catch(e){byId('growthVipCopyError').textContent=growthError(e);button.disabled=false}};
}
async function openGrowthVip(id){
 const path='/api/growth/campaigns/'+encodeURIComponent(id),[d,m,a,ret]=await Promise.all([api(path),api(path+'/vip-methods'),api(path+'/vip-applications'),api(path+'/evidence-retention')]),g=d.campaign;
 const owner=APP.role==='owner',editable=['draft','paused'].includes(g.status),unpublished=g.status==='draft'&&!g.activated_at;
 const retentionUi='<h3>Evidence retention</h3><p class="muted">'+(ret.policy?'Current policy: '+esc(ret.policy.days)+' days after review.':'Automatic deletion off.')+' Applies only to future reviewed applications. Changing the policy cancels earlier automatic schedules. Existing evidence requires manual removal. Decisions and entitlements remain.</p>'+(owner?'<button class="btn" id="growthRetentionPolicy">Configure retention</button>':'');
 const methods=(m.methods||[]).map(x=>'<div class="assistant-item"><strong>'+esc(x.name)+'</strong><div class="muted">'+esc(x.kind.replaceAll('_',' '))+' · '+(Number(x.require_photo)?'Screenshot required':'No screenshot')+' · '+(Number(x.require_reference)?'Reference required':'No reference')+'</div><p>'+esc(x.instructions)+'</p>'+(['owner','admin'].includes(APP.role)&&['draft','paused','active'].includes(g.status)?' <button class="btn" data-growth-vip-messages="'+esc(x.id)+'">Edit verification messages</button>':'')+(owner&&editable?' <button class="btn" data-growth-edit-method="'+esc(x.id)+'">'+'Edit'+'</button>':'')+(owner&&editable?' <button class="btn" data-growth-remove-method="'+esc(x.id)+'">Remove</button>':'')+'</div>').join('');
 const apps=(a.applications||[]).map(x=>'<div class="assistant-item"><div class="spread"><strong>'+esc(x.first_name||x.telegram_user_id)+'</strong><span class="pill">'+esc(x.status)+'</span></div><p class="muted">'+esc(x.method_name)+' · Telegram '+esc(x.telegram_user_id)+' · Entitlement '+esc(x.entitlement_status||'none')+' · Invite '+esc(x.invite_status)+'</p>'+(x.evidence_text?'<p><strong>Reference:</strong> '+esc(x.evidence_text)+'</p>':'')+(Number(x.has_photo)?'<p><a class="btn" target="_blank" rel="noopener noreferrer" href="'+esc(path+'/vip-applications/'+encodeURIComponent(x.id)+'/evidence')+'">View verification screenshot</a></p>':'')+(owner&&!x.evidence_purge_requested_at&&!x.evidence_purged_at?'<p><button class="btn" data-growth-evidence-hold="'+esc(x.id)+'" data-hold="'+(Number(x.evidence_hold)===1?'0':'1')+'">'+(Number(x.evidence_hold)===1?'Release evidence hold':'Hold evidence')+'</button></p>':'')+(x.evidence_purged_at?'<p class="muted">Sensitive evidence removed; decision retained.</p>':(owner&&Number(x.evidence_hold)!==1&&['approved','rejected','expired','cancelled'].includes(x.status)&&(x.evidence_text||Number(x.has_photo)||x.evidence_purge_requested_at)?'<p><button class="btn danger" data-growth-purge-evidence="'+esc(x.id)+'">'+(x.evidence_purge_requested_at?'Retry evidence removal':'Remove sensitive evidence')+'</button></p>':''))+(x.status==='review'&&x.approval_id?'<p><button class="btn primary" data-growth-review="'+esc(x.approval_id)+'" data-decision="approved">Approve verified applicant</button> <button class="btn danger" data-growth-review="'+esc(x.approval_id)+'" data-decision="rejected">Reject</button></p>':'')+'</div>').join('');
 openModal('<h2>VIP verification · '+esc(g.name)+'</h2><p class="muted">Enable Human Operations for the selected assistant. Verify the real broker or payment record before approving. A screenshot is not proof by itself.</p><h3>Protected invitations</h3><p class="muted">General: '+esc(g.general_invite_url||'Not configured')+'</p><p class="muted">VIP: '+esc(g.vip_invite_url||'Not configured')+' · '+(g.vip_link_verified_at?'Bot-managed request link':'Not verified for automated delivery')+'</p>'+(owner&&editable?'<button class="btn" data-growth-invite-kind="general">Generate general request link</button> <button class="btn" data-growth-invite-kind="vip">Generate protected VIP link</button>':'')+'<h3>Acquisition links</h3><p class="muted">Channel-first ad link: '+esc(g.general_invite_url||'Generate a general request link')+'</p><p class="muted">Bot-first or pinned onboarding link: '+esc(g.verified_bot_username?'https://t.me/'+g.verified_bot_username+'?start=gc_'+g.id:'Verify channels first')+'</p><p class="muted">Joining a channel alone does not establish lasting private messaging access. For new channel contacts, welcome buttons open the bot first and then execute the selected action. Join Free Channel returns the General channel link. Website-qualified contacts become eligible on their first private bot interaction without any extra customer onboarding step.</p>'+'<h3>Qualification methods</h3>'+(methods||'<p class="muted">No methods configured.</p>')+(editable?'<div class="field"><label>Method type</label><select class="input" id="growthVipKind"><option value="partner_signup">Broker registration and funding</option><option value="retag">Retag existing broker account</option><option value="verified_purchase">Verify independently completed purchase</option><option value="custom">Custom verification</option></select></div><div class="field"><label>Method name</label><input class="input" id="growthVipName" placeholder="Deriv funding"></div><div class="field"><label>Instructions</label><textarea class="input" id="growthVipInstructions"></textarea></div><label><input type="checkbox" id="growthVipPhoto" checked> Screenshot required</label><br><label><input type="checkbox" id="growthVipReference" checked> Account or transaction reference required</label><br><label><input type="checkbox" id="growthVipExternal"> For verified purchases: independently completed purchase, not an in-bot external digital checkout</label><p><button class="btn" id="growthSaveVipMethod">Save method</button></p>':'')+''+retentionUi+'<h3>Recent applications</h3>'+(apps||'<p class="muted">No applications yet.</p>'));
 const write=async(suffix,method,body)=>{await api(path+suffix,{method,headers:{'content-type':'application/json'},body:JSON.stringify(body)});await openGrowthVip(id);await refresh();toastMsg('Saved')};
 if(byId('growthRetentionPolicy'))byId('growthRetentionPolicy').onclick=async()=>{const input=prompt('Retention days after review (30–365), or 0 to disable. Applies to future reviewed applications only.',String(ret.policy?.days||0));if(input===null)return;const days=Number(input);if(!Number.isInteger(days)||days!==0&&(days<30||days>365))return toastMsg('Enter 0 or 30–365 days');if(!confirm('Confirm this retention policy. Earlier automatic schedules will be cancelled.'))return;try{await write('/evidence-retention','PATCH',{days:days||null,confirmed:true})}catch(e){toastMsg(growthError(e))}};
 dialog.querySelectorAll('[data-growth-evidence-hold]').forEach(el=>el.onclick=async()=>{const hold=el.dataset.hold==='1';if(!confirm(hold?'Preserve this evidence against automatic and manual removal?':'Release hold? If retention is already due, evidence may be deleted.'))return;try{await write('/vip-applications/'+encodeURIComponent(el.dataset.growthEvidenceHold)+'/evidence-hold','PATCH',{hold,confirmed:true})}catch(e){toastMsg(growthError(e))}});

 dialog.querySelectorAll('[data-growth-invite-kind]').forEach(el=>el.onclick=()=>write('/invites','POST',{kind:el.dataset.growthInviteKind}).catch(e=>toastMsg(growthError(e))));
 dialog.querySelectorAll('[data-growth-vip-messages]').forEach(el=>el.onclick=()=>openGrowthVipMessages(id,el.dataset.growthVipMessages).catch(e=>toastMsg(growthError(e))));
 let editingMethod=null;
 dialog.querySelectorAll('[data-growth-edit-method]').forEach(el=>el.onclick=()=>{const x=(m.methods||[]).find(x=>x.id===el.dataset.growthEditMethod);if(!x)return;editingMethod=x;byId('growthVipKind').value=x.kind;byId('growthVipName').value=x.name;byId('growthVipInstructions').value=x.instructions;byId('growthVipPhoto').checked=Number(x.require_photo)===1;byId('growthVipReference').checked=Number(x.require_reference)===1;byId('growthVipExternal').checked=false;byId('growthSaveVipMethod').textContent=editingMethod?'Save method changes':'Save replacement method';byId('growthVipName').focus()});
 dialog.querySelectorAll('[data-growth-remove-method]').forEach(el=>el.onclick=async()=>{if(!confirm('Remove this qualification method and its terminal Growth application history? Existing Telegram membership is unchanged. Stored screenshots or open reviews must be cleared first.'))return;try{await write('/vip-methods/'+encodeURIComponent(el.dataset.growthRemoveMethod),'DELETE',{confirmed:true,deleteHistory:true})}catch(e){toastMsg(growthError(e))}});
 if(byId('growthSaveVipMethod'))byId('growthSaveVipMethod').onclick=()=>write(editingMethod?'/vip-methods/'+encodeURIComponent(editingMethod.id):'/vip-methods',editingMethod?'PATCH':'POST',{confirmed:true,expected:editingMethod,kind:byId('growthVipKind').value,name:byId('growthVipName').value,instructions:byId('growthVipInstructions').value,requirePhoto:byId('growthVipPhoto').checked,requireReference:byId('growthVipReference').checked,externalPurchaseAttested:byId('growthVipExternal').checked}).catch(e=>toastMsg(growthError(e)));
 dialog.querySelectorAll('[data-growth-purge-evidence]').forEach(el=>el.onclick=async()=>{if(!confirm('Permanently remove the stored screenshot and reference? The approval decision and VIP entitlement will remain.'))return;const reason=prompt('Reason for removal (do not include sensitive details):');if(!reason)return;el.disabled=true;try{await write('/vip-applications/'+encodeURIComponent(el.dataset.growthPurgeEvidence)+'/evidence','DELETE',{confirmed:true,reason})}catch(e){toastMsg(growthError(e));await openGrowthVip(id)}});
 dialog.querySelectorAll('[data-growth-review]').forEach(el=>el.onclick=async()=>{const decision=el.dataset.decision;if(decision==='approved'&&!confirm('Confirm you independently verified the account, funding or purchase in the authoritative external record.'))return;try{await api('/api/human-approvals/'+encodeURIComponent(el.dataset.growthReview),{method:'PATCH',headers:{'content-type':'application/json'},body:JSON.stringify({decision})});await openGrowthVip(id);toastMsg('Decision recorded')}catch(e){toastMsg(growthError(e))}});
}
async function openGrowthSchedule(id){
 const path='/api/growth/campaigns/'+encodeURIComponent(id),[d,s,b,h]=await Promise.all([api(path),api(path+'/sequences'),api(path+'/broadcasts'),api(path+'/delivery-summary')]);
 const currentContentId=id=>{const match=(d.content||[]).find(c=>c.id===id||JSON.parse(c.alias_ids||'[]').includes(id));return match?.id||''};
 const content=(d.content||[]).map(c=>'<option value="'+esc(c.id)+'">'+esc(c.kind+' · '+(c.text||'Telegram media').slice(0,70))+'</option>').join('');
 const audience='<option value="non_vip">Not in VIP</option><option value="all">All eligible contacts</option><option value="vip">VIP members</option>';
 const actionChoices=(d.actions||[]).map(a=>'<option value="'+esc(a.action_key)+'">'+esc(a.label)+'</option>').join('');
 const actionFields=prefix=>'<div class="field"><label>Optional action buttons (select up to 8)</label><select multiple class="input" id="'+prefix+'Actions">'+actionChoices+'</select></div><div class="field"><label>Button mode</label><select class="input" id="'+prefix+'ActionMode"><option value="callback">Inline actions</option><option value="deep_link">Bot start links</option></select></div>';
 const readActions=prefix=>({actionMode:byId(prefix+'ActionMode').value,actionKeys:[...byId(prefix+'Actions').selectedOptions].map(o=>o.value)});
 const steps=[];let editingBroadcast=null,editingStep=-1,editingSequence=null,versionSource=null;
 const owner=APP.role==='owner',editable=['active','draft','paused'].includes(d.campaign.status),unpublished=d.campaign.status==='draft'&&!d.campaign.activated_at,paused=['draft','paused'].includes(d.campaign.status);
 const counts=h.audience||{},auto=h.settings||{};
 const summary='<div class="card"><h3>Delivery readiness</h3><p>Known contacts: '+esc(counts.captured||0)+' · Private bot access: '+esc(counts.reachable||0)+' · Eligible and reachable: '+esc(counts.eligible||0)+'</p><p class="muted">Not eligible for promotional updates: '+esc(counts.updates_not_enabled||0)+' · Stopped: '+esc(counts.stopped||0)+' · Blocked: '+esc(counts.blocked||0)+'</p><p>Eligible with VIP unknown: '+esc(counts.eligible_vip_unknown||0)+' · Confirmed non-VIP: '+esc(counts.eligible_non_vip||0)+'</p><p class="muted">'+(auto.auto_sequence_key?'Automatic sequence: '+esc(auto.auto_sequence_key)+' v'+esc(auto.auto_sequence_version)+(owner&&editable?' <button class="btn" id="growthDisableAuto">Disable automatic enrollment</button>':''):'No automatic sequence selected. Existing eligible contacts can be enrolled from Contacts.')+'</p>'+(!Number(counts.eligible)?'<p class="muted">No reachable promotional recipients currently. Check Contacts and campaign acquisition settings.</p>':'')+'<p class="muted">Eligibility is checked again at delivery; VIP status, review, sender controls and paused automation may exclude recipients. Completed broadcasts can have zero recipients.</p></div>';
 const enrollmentDetails=q=>{const entries=(h.enrollments||[]).filter(e=>e.sequence_key===q.sequence_key&&Number(e.version)===Number(q.version));return entries.length?entries.map(e=>esc(e.count)+' '+esc(e.status)+(e.next_due_at?' (next due '+esc(new Date(e.next_due_at*1000).toLocaleString())+')':'')).join(' · '):'No enrollments yet'};
 const sequenceHasHistory=q=>(h.enrollments||[]).some(e=>e.sequence_key===q.sequence_key&&Number(e.version)===Number(q.version));
 const isAuto=q=>auto.auto_sequence_key===q.sequence_key&&Number(auto.auto_sequence_version)===Number(q.version);
 const broadcastUnstarted=q=>['draft','scheduled','paused'].includes(q.status)&&q.expanded_at==null&&q.recipient_cursor==null&&q.audience_cutoff_at==null;
 const broadcastDetails=q=>{const x=(h.broadcasts||[]).find(b=>b.id===q.id);return x?esc(x.recipients)+' selected · '+esc(x.sent)+' sent · '+esc(x.pending||0)+' pending · '+esc(x.unsuccessful)+' unsuccessful'+(x.expanded_at&&!Number(x.recipients)?' · No eligible recipients at expansion':''):'No delivery records yet'};
 const deliveryReasons={vip_membership_unconfirmed:'Telegram could not confirm VIP membership',vip_membership_rate_limited:'Telegram rate-limited the VIP lookup',vip_membership_bot_or_channel_unavailable:'Telegram rejected the VIP lookup; check channel access and bot permissions',vip_membership_invalid_user:'Invalid Telegram user ID',vip_verification_pending:'VIP verification awaiting completion',recipient_opted_out:'Stopped updates',recipient_not_qualified:'Upstream acquisition not enabled',recipient_private_access_unavailable:'Private bot access unavailable',recipient_automation_restricted:'Sender control, conversation pause, handoff or messaging restriction',vip_member_excluded:'Already VIP',non_vip_member_excluded:'Not a VIP member',recipient_or_automation_ineligible:'Audience eligibility check failed',recipient_not_eligible:'Recipient was ineligible when checked',vip_converted:'Converted to VIP',growth_rate_budget:'Queued by bot send limit',telegram_rate_limited:'Telegram send rate limit',telegram_delivery_failed:'Telegram rejected the send',media_bot_changed:'Media belongs to another bot',invalid_content:'Invalid scheduled content',bot_token_unavailable:'Connected bot unavailable'};
 const history=(h.deliveries||[]).map(x=>'<div class="assistant-item"><strong>'+esc(x.first_name||x.telegram_user_id||'Contact')+'</strong> · '+esc(x.status)+' · '+esc(x.audience)+'<div class="muted">'+esc(deliveryReasons[x.last_error]||x.last_error||'')+(x.status==='scheduled'?' · Next attempt: '+esc(new Date(x.due_at*1000).toLocaleString()):'')+' · '+esc(new Date(x.updated_at*1000).toLocaleString())+'</div></div>').join('');
 openModal('<h2>Schedules · '+esc(d.campaign.name)+'</h2><p class="muted">Schedules run only while the campaign is active. Dates use your device timezone. Each sequence delay is relative to its previous step. Saved text and captions support {{first_name}} for personal greetings.</p>'+summary+'<h3>Create or edit sequence</h3><p class="muted">Edit an unused sequence directly, duplicate any sequence, or save a new version while active. Existing enrollments stay on their original version. Pause before resetting or deleting a sequence with history.</p><div class="field"><label>Sequence key</label><input class="input" id="growthSeqKey" placeholder="welcome"></div><div class="field"><label>Name</label><input class="input" id="growthSeqName"></div><div class="field"><label>Content</label><select class="input" id="growthSeqContent">'+content+'</select></div><div class="field"><label>Delay in minutes</label><input class="input" type="number" min="0" max="129600" id="growthSeqDelay" value="60"></div><div class="field"><label>Audience</label><select class="input" id="growthSeqAudience">'+audience+'</select></div>'+actionFields('growthSeq')+'<button class="btn" id="growthAddStep">Add step</button><div id="growthStepList"></div><label><input type="checkbox" id="growthSeqAuto"> Automatically enroll newly eligible contacts (non-VIP conversion; all steps target non-VIP)</label><p><button class="btn" id="growthSaveSeq">Save sequence</button> <button class="btn" id="growthClearSeq">Clear form</button></p><h3>Existing sequences</h3>'+((s.sequences||[]).map(q=>'<div class="assistant-item">'+esc(q.name)+' · '+esc(q.sequence_key)+' v'+esc(q.version)+' · '+esc(q.step_count)+' steps<div class="muted">'+enrollmentDetails(q)+'</div>'+(owner&&editable?' <button class="btn" data-growth-load-sequence="'+esc(q.id)+'">'+(!paused&&sequenceHasHistory(q)?'Edit as new version':'Edit sequence')+'</button> <button class="btn" data-growth-copy-sequence="'+esc(q.id)+'">Duplicate</button> <button class="btn" data-growth-version-sequence="'+esc(q.id)+'">New version</button> <button class="btn" data-growth-cancel-sequence="'+esc(q.id)+'" '+(!paused?'disabled title="Pause campaign first"':'')+'>Cancel enrollments</button> <button class="btn danger" data-growth-delete-sequence="'+esc(q.id)+'" '+(!paused&&sequenceHasHistory(q)?'disabled title="Pause campaign before deleting history"':'')+'>Delete sequence</button>'+(!paused&&sequenceHasHistory(q)?'<div class="muted">Pause campaign to cancel or permanently delete this sequence’s enrollments.</div>':'')+(isAuto(q)?'<div class="muted">Disable automatic enrollment before deleting this sequence.</div>':''):'')+'</div>').join('')||'<p class="muted">None yet.</p>')+'<h3>Scheduled broadcast</h3><div class="field"><label>Content</label><select class="input" id="growthBroadcastContent">'+content+'</select></div><div class="field"><label>Audience</label><select class="input" id="growthBroadcastAudience">'+audience+'</select></div>'+actionFields('growthBroadcast')+'<div class="field"><label>Send at</label><input class="input" type="datetime-local" id="growthBroadcastTime"></div><button class="btn" id="growthSaveBroadcast">Schedule broadcast</button> <button class="btn" id="growthClearBroadcast">Clear form</button><h3>Broadcast history</h3>'+((b.broadcasts||[]).map(q=>'<div class="assistant-item">'+esc(q.audience)+' · '+esc(q.status)+' · '+esc(new Date(q.due_at*1000).toLocaleString())+(['scheduled','processing','paused'].includes(q.status)?' <button class="btn" data-growth-cancel-broadcast="'+esc(q.id)+'">Cancel</button>':'')+'<div class="muted">'+broadcastDetails(q)+'</div>'+(owner&&editable&&broadcastUnstarted(q)?' <button class="btn" data-growth-edit-broadcast="'+esc(q.id)+'">Edit</button>':'')+(owner&&editable?' <button class="btn" data-growth-copy-broadcast="'+esc(q.id)+'">Reuse / reschedule</button> <button class="btn danger" data-growth-remove-broadcast="'+esc(q.id)+'" '+(!paused&&!broadcastUnstarted(q)&&!['completed','cancelled'].includes(q.status)?'disabled title="Cancel or pause before deleting"':'')+'>Delete broadcast</button>':'')+'</div>').join('')||'<p class="muted">None yet.</p>')+'<h3>Recent delivery outcomes</h3>'+(history||'<p class="muted">No deliveries yet.</p>'));
 const write=async(suffix,method,body)=>{await api(path+suffix,{method,headers:{'content-type':'application/json'},body:JSON.stringify(body)});await openGrowthSchedule(id);toastMsg('Schedule saved')};
 byId('growthAddStep').onclick=()=>{if(steps.length>=30&&editingStep<0)return toastMsg('Maximum 30 steps');const minutes=Number(byId('growthSeqDelay').value),contentId=byId('growthSeqContent').value;if(!contentId||!Number.isSafeInteger(minutes)||minutes<0||minutes>129600)return toastMsg('Choose content and a valid delay');const actions=readActions('growthSeq');if(actions.actionKeys.length>8)return toastMsg('Maximum 8 buttons');const step={contentId,delaySeconds:minutes*60,audience:byId('growthSeqAudience').value,...actions};if(editingStep>=0){steps[editingStep]=step;editingStep=-1;byId('growthAddStep').textContent='Add step'}else steps.push(step);renderGrowthSteps()};
 const renderGrowthSteps=()=>{byId('growthStepList').innerHTML=steps.map((x,i)=>'<div class="assistant-item">'+(i+1)+'. '+esc((d.content.find(c=>c.id===currentContentId(x.contentId))?.text||'Telegram media').slice(0,60))+' · '+x.delaySeconds/60+' min · '+esc(x.audience)+' · '+x.actionKeys.length+' buttons <button class="btn" data-step-edit="'+i+'">Edit</button> <button class="btn" data-step-up="'+i+'" '+(i===0?'disabled':'')+'>↑</button> <button class="btn" data-step-down="'+i+'" '+(i===steps.length-1?'disabled':'')+'>↓</button> <button class="btn" data-step-remove="'+i+'">Remove</button></div>').join('');byId('growthStepList').querySelectorAll('[data-step-remove]').forEach(el=>el.onclick=()=>{steps.splice(Number(el.dataset.stepRemove),1);editingStep=-1;byId('growthAddStep').textContent='Add step';renderGrowthSteps()});byId('growthStepList').querySelectorAll('[data-step-edit]').forEach(el=>el.onclick=()=>{editingStep=Number(el.dataset.stepEdit);const x=steps[editingStep];byId('growthSeqContent').value=currentContentId(x.contentId);byId('growthSeqDelay').value=x.delaySeconds/60;byId('growthSeqAudience').value=x.audience;setActions('growthSeq',x);byId('growthAddStep').textContent='Update step'});byId('growthStepList').querySelectorAll('[data-step-up],[data-step-down]').forEach(el=>el.onclick=()=>{const up=el.dataset.stepUp!==undefined,i=Number(up?el.dataset.stepUp:el.dataset.stepDown),j=i+(up?-1:1);if(j<0||j>=steps.length)return;[steps[i],steps[j]]=[steps[j],steps[i]];editingStep=-1;byId('growthAddStep').textContent='Add step';renderGrowthSteps()})};
 const setActions=(prefix,x)=>{byId(prefix+'ActionMode').value=x.actionMode||'callback';for(const o of byId(prefix+'Actions').options)o.selected=(x.actionKeys||[]).includes(o.value)};
 const parseKeys=x=>{try{return JSON.parse(x||'[]')}catch{return []}};
 if(byId('growthDisableAuto'))byId('growthDisableAuto').onclick=()=>{if(confirm('Disable automatic enrollment? Existing enrollments continue.'))write('/sequences','PATCH',{action:'disable_automatic',expectedKey:auto.auto_sequence_key,expectedVersion:Number(auto.auto_sequence_version)}).catch(e=>toastMsg(growthError(e)))};
 const clearSeq=()=>{editingSequence=null;versionSource=null;editingStep=-1;steps.splice(0);byId('growthSeqKey').disabled=false;byId('growthSeqKey').value='';byId('growthSeqName').value='';byId('growthSeqAuto').checked=false;byId('growthSaveSeq').textContent='Save sequence';byId('growthAddStep').textContent='Add step';renderGrowthSteps()};
 byId('growthClearSeq').onclick=()=>{if(!steps.length||confirm('Discard unsaved sequence changes?'))clearSeq()};
 const loadSequence=async(id,mode)=>{try{
  const q=await api(path+'/sequences/'+encodeURIComponent(id));if(steps.length&&!confirm('Replace the current unsaved sequence steps?'))return;
  const history=sequenceHasHistory(q.sequence);
  const version=mode==='version'||mode==='edit'&&!paused&&history;
  editingSequence=mode==='edit'&&!version?q.sequence:null;versionSource=version?q.sequence:null;
  byId('growthSeqKey').disabled=!!editingSequence||!!versionSource;
  byId('growthSeqKey').value=mode==='copy'?q.sequence.sequence_key.slice(0,34)+'_copy_'+Date.now().toString(36):q.sequence.sequence_key;
  byId('growthSeqName').value=q.sequence.name+(mode==='copy'?' (copy)':'');
  byId('growthSaveSeq').textContent=editingSequence?'Save sequence changes':versionSource?'Save new version':'Save copied sequence';
  byId('growthSeqAuto').checked=mode!=='copy'&&isAuto(q.sequence);
  steps.splice(0,steps.length,...q.steps.map(x=>({contentId:x.content_id,audience:x.audience,delaySeconds:Number(x.delay_seconds),actionMode:x.action_mode,actionKeys:parseKeys(x.action_keys_json)})));editingStep=-1;byId('growthAddStep').textContent='Add step';renderGrowthSteps();byId('growthSeqName').focus();
 }catch(e){toastMsg(growthError(e))}};
 dialog.querySelectorAll('[data-growth-load-sequence]').forEach(el=>el.onclick=()=>loadSequence(el.dataset.growthLoadSequence,'edit'));
 dialog.querySelectorAll('[data-growth-copy-sequence]').forEach(el=>el.onclick=()=>loadSequence(el.dataset.growthCopySequence,'copy'));
 dialog.querySelectorAll('[data-growth-version-sequence]').forEach(el=>el.onclick=()=>loadSequence(el.dataset.growthVersionSequence,'version'));
 const loadBroadcast=(source,copy)=>{if(!source)return;editingBroadcast=copy?null:source;byId('growthBroadcastContent').value=currentContentId(source.content_id);byId('growthBroadcastAudience').value=source.audience;
  const dt=new Date(source.due_at*1000);byId('growthBroadcastTime').value=copy?'':new Date(dt.getTime()-dt.getTimezoneOffset()*60000).toISOString().slice(0,16);
  setActions('growthBroadcast',{actionMode:source.action_mode,actionKeys:parseKeys(source.action_keys_json)});byId('growthSaveBroadcast').textContent=copy?'Schedule copied broadcast':'Save broadcast changes';byId('growthBroadcastTime').focus()};
 dialog.querySelectorAll('[data-growth-edit-broadcast]').forEach(el=>el.onclick=()=>loadBroadcast((b.broadcasts||[]).find(q=>q.id===el.dataset.growthEditBroadcast),false));
 dialog.querySelectorAll('[data-growth-copy-broadcast]').forEach(el=>el.onclick=()=>loadBroadcast((b.broadcasts||[]).find(q=>q.id===el.dataset.growthCopyBroadcast),true));
 byId('growthClearBroadcast').onclick=()=>{editingBroadcast=null;byId('growthBroadcastTime').value='';byId('growthBroadcastContent').selectedIndex=0;byId('growthBroadcastAudience').selectedIndex=0;setActions('growthBroadcast',{});byId('growthSaveBroadcast').textContent='Schedule broadcast'};
 if(!editable){['growthSaveSeq','growthAddStep','growthSaveBroadcast'].forEach(k=>byId(k).disabled=true)}
 byId('growthSaveSeq').onclick=()=>{const existing=editingSequence,entries=existing?(h.enrollments||[]).filter(e=>e.sequence_key===existing.sequence_key&&Number(e.version)===Number(existing.version)):[];const restart=entries.length>0;if(versionSource&&!confirm('Save a new version? Existing enrollments remain on their original version. Automatic enrollment, if selected, moves to this new version.'))return;if(restart&&!confirm('Reset this sequence? Old enrollments and its delivery records will be deleted. Existing contacts will not automatically be restarted; enroll them again only if intended.'))return;write(existing?'/sequences/'+encodeURIComponent(existing.id):'/sequences',existing?'PATCH':'POST',{...(existing?{action:'edit',confirmed:true,expectedToken:existing.edit_token??null,restart}:versionSource?{createVersion:true}:{}),key:byId('growthSeqKey').value,name:byId('growthSeqName').value,automatic:byId('growthSeqAuto').checked,steps}).catch(e=>toastMsg(growthError(e)))};
 byId('growthSaveBroadcast').onclick=()=>{if(!byId('growthBroadcastTime').value)return toastMsg('Choose a new send date and time');return write(editingBroadcast?'/broadcasts/'+encodeURIComponent(editingBroadcast.id):'/broadcasts',editingBroadcast?'PATCH':'POST',{...(editingBroadcast?{action:'edit',expectedDueAt:Number(editingBroadcast.due_at),expectedContentId:editingBroadcast.content_id,expectedAudience:editingBroadcast.audience,expectedActionMode:editingBroadcast.action_mode,expectedActionKeys:editingBroadcast.action_keys_json}:{}),contentId:byId('growthBroadcastContent').value,audience:byId('growthBroadcastAudience').value,dueAt:Math.floor(new Date(byId('growthBroadcastTime').value).getTime()/1000),...readActions('growthBroadcast')}).catch(e=>toastMsg(growthError(e)))};
 dialog.querySelectorAll('[data-growth-delete-sequence]').forEach(el=>el.onclick=()=>{if(confirm('Permanently delete this sequence, its steps, enrollments and delivery history? Unlink automatic enrollment and actions first.'))write('/sequences/'+encodeURIComponent(el.dataset.growthDeleteSequence),'DELETE',{confirmed:true,deleteHistory:true}).catch(e=>toastMsg(growthError(e)))});
 dialog.querySelectorAll('[data-growth-cancel-sequence]').forEach(el=>el.onclick=()=>{if(confirm('Cancel remaining enrollments for this version and disable its automatic enrollment? Past delivery records are retained.'))write('/sequences/'+encodeURIComponent(el.dataset.growthCancelSequence),'PATCH',{action:'cancel_enrollments',confirmed:true}).catch(e=>toastMsg(growthError(e)))});
 dialog.querySelectorAll('[data-growth-remove-broadcast]').forEach(el=>el.onclick=()=>{if(confirm('Permanently delete this broadcast and its delivery records? Already sent Telegram messages cannot be recalled.'))write('/broadcasts/'+encodeURIComponent(el.dataset.growthRemoveBroadcast),'DELETE',{confirmed:true}).catch(e=>toastMsg(growthError(e)))});
 dialog.querySelectorAll('[data-growth-cancel-broadcast]').forEach(el=>el.onclick=()=>write('/broadcasts/'+encodeURIComponent(el.dataset.growthCancelBroadcast),'PATCH',{action:'cancel'}).catch(e=>toastMsg(growthError(e))));
}
async function openGrowthAnalytics(id,days=30){
 const path='/api/growth/campaigns/'+encodeURIComponent(id)+'/analytics',d=await api(path+'?days='+days),totals=d.totals||{},u=d.usage||{};
 const metrics={bot_start:'Bot starts',general_request:'General requests',general_join:'General joins',general_leave:'General departures',vip_request:'VIP requests',vip_join:'VIP joins',vip_leave:'VIP departures'};
 const used=Number(u.used||0),total=Number(u.total||0),ratio=total?used/total:1,notice=u.state==='operator_paused'?'Collection paused by Operator.':u.state==='quota_exhausted'?'Monthly allowance exhausted. Collection is paused.':ratio>=.95?'95% allowance warning.':ratio>=.8?'80% allowance warning.':'';
 const sources=(d.sources||[]).filter(s=>!s.isDefault);
 const sourceSection=sources.length||Number(d.sourceLimit)>0?'<div class="card"><h3>Optional named acquisition links</h3><p class="muted">Labels identify the distributed link, not proof of the advertising platform. Shared invite links show visits only; distinct invite or named bot-start evidence is reported separately. All links share the monthly allowance.</p>'+sources.map(s=>'<div class="assistant-item"><strong>'+esc(s.label)+'</strong><input class="input" readonly value="'+esc(s.trackedUrl)+'"><p>'+esc(s.captureEnabled?'Capturing':'Forwarding only')+' · Visits '+esc(s.visits??'No observed data')+' · Starts '+esc(s.botStarts??'No observed data')+' · General requests '+esc(s.generalRequests??'No observed data')+' · General joins '+esc(s.generalJoins??'No observed data')+'</p><p class="muted">Attribution: '+esc(s.attribution)+'</p>'+(APP.role==='owner'?'<button class="btn" data-source-edit="'+esc(s.id)+'">Edit</button> '+(s.attribution==='click_only'&&Number(d.sourceLimit)>0?'<button class="btn" data-source-invite="'+esc(s.id)+'">Generate distinct General request invite</button>':''):'')+'</div>').join('')+(APP.role==='owner'&&sources.length<Number(d.sourceLimit)?'<input class="input" id="analyticsSourceLabel" maxlength="60" placeholder="e.g. Facebook"><button class="btn" id="analyticsSourceCreate">Create named link</button>':'')+'</div>':'';
 const purchase=APP.role==='owner'&&Number(u.walletEnabled)===1?'<div class="card"><h3>Purchase additional allowance</h3><p class="muted">Available '+esc(Number(u.balanceAtoms||0)/10000)+' MKredit. USD '+esc((Number(u.rateMinor||0)/100).toFixed(2))+' per million. Purchases expire at the end of the displayed month. No automatic deductions.</p><select class="input" id="analyticsPack">'+[100000,500000,1000000,2000000,5000000,10000000].map(n=>'<option value="'+n+'">'+n.toLocaleString()+' events</option>').join('')+'</select><button class="btn" id="analyticsQuote">Review purchase</button><div id="analyticsPurchase"></div></div>':'';
 openModal('<h2>Growth analytics</h2><div class="card"><h3>Monthly allowance · '+esc(u.period||'')+' UTC</h3><div class="spread"><strong>'+used.toLocaleString()+' / '+total.toLocaleString()+' events</strong><span class="pill">'+esc(u.state||'unknown')+'</span></div><p>Remaining '+esc(u.remaining??0)+' · Extra '+esc(u.extra??0)+'</p>'+(notice?'<p class="muted">'+esc(notice)+' Existing links, bot and automation remain operational.</p>':'')+'</div>'+purchase+'<p class="muted">Observed events only. These are not unique people, current membership totals or complete historical records. Hourly processing may lag; pauses and quota limits create gaps.</p><label>Date range (UTC)</label><select class="input" id="analyticsDays">'+[1,7,30,90,365].map(n=>'<option value="'+n+'" '+(n===days?'selected':'')+'>'+n+' days</option>').join('')+'</select><div class="card">'+Object.entries(metrics).map(([k,label])=>'<div class="spread"><span>'+esc(label)+'</span><strong>'+esc(totals[k]??'No observed data')+'</strong></div>').join('')+'</div><h3>Native Telegram link</h3><input class="input" readonly value="'+esc(d.nativeUrl||'Unavailable')+'"><h3>Optional tracked link</h3><input class="input" readonly value="'+esc(d.trackedUrl||'Not generated')+'"><p class="muted">Raw redirect visits: '+esc(d.trackedUrl?(totals.raw_visits??'No observed data'):'Not tracked')+' · Known preview requests excluded; unknown automated visits may remain. Not unique people.</p>'+sourceSection+(APP.role==='owner'?'<label><input id="analyticsCapture" type="checkbox" '+(d.captureEnabled?'checked':'')+'> Enable optional click collection</label><p><button class="btn" id="analyticsSave">Save</button></p>':''));
 if(byId('analyticsSourceCreate'))byId('analyticsSourceCreate').onclick=async()=>{const btn=byId('analyticsSourceCreate');btn.disabled=true;try{await api(path+'/links',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({label:byId('analyticsSourceLabel').value})});await openGrowthAnalytics(id,days)}catch(e){btn.disabled=false;toastMsg(growthError(e))}};
 document.querySelectorAll('[data-source-edit]').forEach(btn=>btn.onclick=async()=>{const s=sources.find(x=>x.id===btn.dataset.sourceEdit);if(!s)return;const label=prompt('Link label',s.label);if(label===null)return;const enabled=window.confirm('Enable capture for this link? Cancel means forwarding only.');btn.disabled=true;try{await api(path+'/links/'+s.id,{method:'PATCH',headers:{'content-type':'application/json'},body:JSON.stringify({label,enabled})});await openGrowthAnalytics(id,days)}catch(e){btn.disabled=false;toastMsg(growthError(e))}});
 document.querySelectorAll('[data-source-invite]').forEach(btn=>btn.onclick=async()=>{if(!window.confirm('Create a separate General request invite for this named link? Existing Telegram links and consent settings are unchanged.'))return;btn.disabled=true;try{await api(path+'/links/'+btn.dataset.sourceInvite+'/invite',{method:'POST'});await openGrowthAnalytics(id,days)}catch(e){btn.disabled=false;toastMsg(growthError(e))}});
 byId('analyticsDays').onchange=()=>openGrowthAnalytics(id,Number(byId('analyticsDays').value)).catch(e=>toastMsg(growthError(e)));
 if(byId('analyticsQuote'))byId('analyticsQuote').onclick=async()=>{const btn=byId('analyticsQuote');btn.disabled=true;try{const q=await api('/api/growth/analytics/quote',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({events:Number(byId('analyticsPack').value)})});const box=byId('analyticsPurchase');box.innerHTML='<p>'+esc(q.events)+' events for <strong>'+esc(q.mkredit)+' MKredit</strong> (USD '+esc((q.amountMinor/100).toFixed(2))+'). Valid for 10 minutes. Period '+esc(q.period)+'.</p><p>Remaining balance after purchase: '+esc((q.balanceAtoms-q.atoms)/10000)+' MKredit.</p>'+(q.balanceAtoms>=q.atoms?'<button class="btn primary" id="analyticsConfirm">Confirm exact purchase</button>':'<p class="muted">Insufficient available MKredit. Use existing billing top-up first.</p>');if(byId('analyticsConfirm'))byId('analyticsConfirm').onclick=async()=>{const confirm=byId('analyticsConfirm');confirm.disabled=true;try{await api('/api/growth/analytics/purchase',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({quoteId:q.quoteId,confirmed:true})});await openGrowthAnalytics(id,days);toastMsg('Analytics allowance purchased')}catch(e){confirm.disabled=false;toastMsg(growthError(e))}}}catch(e){toastMsg(growthError(e))}finally{btn.disabled=false}};
 if(byId('analyticsSave'))byId('analyticsSave').onclick=async()=>{const b=byId('analyticsSave');b.disabled=true;try{await api(path,{method:'PATCH',headers:{'content-type':'application/json'},body:JSON.stringify({enabled:byId('analyticsCapture').checked})});await openGrowthAnalytics(id,days);toastMsg('Analytics setting saved')}catch(e){b.disabled=false;toastMsg(growthError(e))}};
}
async function openGrowthContacts(id,after=''){
 const path='/api/growth/campaigns/'+encodeURIComponent(id),[d,s,g]=await Promise.all([api(path+'/contacts?after='+encodeURIComponent(after)),api(path+'/sequences'),api(path)]);
 const removable=APP.role==='owner'&&['draft','paused'].includes(g.campaign.status);
 const choices=(s.sequences||[]).map(q=>'<option value="'+esc(q.sequence_key)+'|'+esc(q.version)+'">'+esc(q.name)+' v'+esc(q.version)+'</option>').join('');
 const tools='<p><button class="btn" id="growthAudienceCounts">Load audience summary</button></p><div id="growthAudienceSummary"></div>'+(APP.role==='owner'&&choices?'<h3>Enroll existing eligible contacts</h3><p class="muted">Active campaigns only. Each click scans up to 50 known contacts; previous enrollments are not restarted.</p><select class="input" id="growthBackfillSequence">'+choices+'</select><button class="btn" id="growthBackfill">Enroll next batch</button><div id="growthBackfillResult"></div>':'');
 openModal('<h2>Campaign contacts</h2><p class="muted">Telegram access and VIP membership are independent. Contacts in upstream-qualified campaigns become eligible after their first private bot interaction. VIP Unknown means Telegram has not confirmed membership; Refresh VIP status checks the actual channel without messaging the contact.</p>'+tools+((d.contacts||[]).map(c=>'<div class="assistant-item"><strong>'+esc(c.first_name||c.telegram_user_id)+'</strong><div class="muted">'+esc(c.telegram_user_id)+' · General: '+esc(c.general_membership)+' · VIP: '+esc(c.vip_membership)+' · '+esc(c.reachability)+' · Updates: '+esc(c.consent_state==='withdrawn'?'Stopped':c.consent_state==='granted'||Number(g.campaign.external_consent_enabled)===1&&g.campaign.consent_attested_at?'Allowed':'Not enabled')+' · Private access: '+(Number(c.has_private_access)&&c.reachability==='eligible'?'Yes':'No')+' · Verification: '+esc(c.verification||'none')+'</div><div class="muted">VIP checked: '+(Number(c.vip_membership_at)?esc(new Date(c.vip_membership_at*1000).toLocaleString()):'Never')+'</div><button class="btn" data-growth-refresh-vip="'+esc(c.id)+'">Refresh VIP status</button> '+(APP.role==='owner'&&Number(g.campaign.external_consent_enabled)!==1&&c.consent_state==='unknown'&&c.reachability!=='blocked'?' <button class="btn" data-growth-website-qualified="'+esc(c.id)+'">Confirm existing website lead</button> ':'')+'<button class="btn" data-growth-consent="'+esc(c.id)+'" data-state="withdrawn">Stop updates</button>'+(removable&&c.consent_state!=='withdrawn'&&c.reachability!=='blocked'?' <button class="btn danger" data-growth-remove-contact="'+esc(c.id)+'">Remove contact</button>':'')+'</div>').join('')||'<p class="muted">No contacts on this page.</p>')+'<p>'+(after?'<button class="btn" id="growthContactsFirst">First page</button> ':'')+(d.nextCursor?'<button class="btn" id="growthContactsNext">Next page</button>':'')+'</p>');
 if(byId('growthContactsFirst'))byId('growthContactsFirst').onclick=()=>openGrowthContacts(id).catch(e=>toastMsg(growthError(e)));
 if(byId('growthContactsNext'))byId('growthContactsNext').onclick=()=>openGrowthContacts(id,d.nextCursor).catch(e=>toastMsg(growthError(e)));
 byId('growthAudienceCounts').onclick=async()=>{const btn=byId('growthAudienceCounts');btn.disabled=true;try{const data=await api(path+'/audience-summary'),c=data.counts||{};byId('growthAudienceSummary').textContent=(data.partial?'Partial summary (first '+data.cap+' known contacts): ':'Known contacts: ')+Object.entries(c).map(([k,v])=>k.replaceAll('_',' ')+': '+v).join(' · ')+'. Messaging candidates still require send-time eligibility checks.'}catch(e){toastMsg(growthError(e))}finally{btn.disabled=false}};
 if(byId('growthBackfill')){
  let cursor='',finished=false,total=0;
  const sel=byId('growthBackfillSequence'),btn=byId('growthBackfill'),out=byId('growthBackfillResult');
  sel.onchange=()=>{cursor='';finished=false;total=0;btn.disabled=false;out.textContent=''};
  btn.onclick=async()=>{if(finished)return;if(!cursor&&!confirm('Enroll existing eligible reachable contacts in this sequence? Messages may become due immediately.'))return;btn.disabled=true;sel.disabled=true;try{const [key,version]=sel.value.split('|'),res=await api(path+'/enroll-existing',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({sequenceKey:key,version:Number(version),after:cursor,confirmed:true})});total+=Number(res.enrolled||0);cursor=res.nextCursor||'';finished=!res.nextCursor;out.textContent='Enrolled '+total+' in this session. '+(finished?'Finished.':'Click again for the next batch.')}catch(e){toastMsg(growthError(e))}finally{btn.disabled=finished;sel.disabled=false}};
 }
 dialog.querySelectorAll('[data-growth-refresh-vip]').forEach(el=>el.onclick=async()=>{el.disabled=true;try{const res=await api(path+'/contacts/'+encodeURIComponent(el.dataset.growthRefreshVip)+'/refresh-vip',{method:'POST'});await openGrowthContacts(id,after);toastMsg('VIP status: '+res.vip_membership)}catch(e){el.disabled=false;toastMsg(growthError(e))}});
 dialog.querySelectorAll('[data-growth-website-qualified]').forEach(el=>el.onclick=async()=>{if(!confirm('Confirm only if your website/ad records show this contact already agreed to receive your promotions. This does not send a message or ask the customer to subscribe again.'))return;el.disabled=true;try{await api(path+'/contacts/'+encodeURIComponent(el.dataset.growthWebsiteQualified)+'/website-qualified',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({confirmed:true})});await openGrowthContacts(id,after);toastMsg('Existing website lead confirmed')}catch(e){el.disabled=false;toastMsg(growthError(e))}});
 dialog.querySelectorAll('[data-growth-remove-contact]').forEach(el=>el.onclick=async()=>{if(!confirm('Delete this campaign contact and their Growth history? Telegram membership and ordinary assistant conversations remain.'))return;el.disabled=true;try{await api(path+'/contacts/'+encodeURIComponent(el.dataset.growthRemoveContact),{method:'DELETE',headers:{'content-type':'application/json'},body:JSON.stringify({confirmed:true})});await openGrowthContacts(id,after);toastMsg('Contact removed')}catch(e){el.disabled=false;toastMsg(growthError(e))}});
 dialog.querySelectorAll('[data-growth-consent]').forEach(el=>el.onclick=async()=>{if(!confirm('Stop campaign updates for this contact?'))return;const source='operator_stopped_updates';try{await api(path+'/contacts/'+encodeURIComponent(el.dataset.growthConsent)+'/consent',{method:'PATCH',headers:{'content-type':'application/json'},body:JSON.stringify({state:el.dataset.state,source})});await openGrowthContacts(id,after)}catch(e){toastMsg(growthError(e))}});
}
function render_follow_ups(){
 const admin=APP.role==='owner'||APP.role==='admin';
 const policies=state.assistants.map(a=>{const p=state.followUpPolicies[a.id]||{};const entitled=Number(p.entitled)===1;return '<div class="assistant-item"><div class="spread"><div><strong>'+esc(a.name)+'</strong><div class="muted">'+(entitled?'Conversation intelligence available':'Not enabled for this customer')+'</div></div>'+(admin?'<label><input type="checkbox" data-fu-enabled="'+esc(a.id)+'" '+(Number(p.enabled)===1?'checked':'')+' '+(!entitled?'disabled':'')+'> Enable analysis</label>':'')+'</div><div class="two"><label class="field">Automatic sending<select class="input" data-fu-auto="'+esc(a.id)+'" '+(!entitled||!admin?'disabled':'')+'><option value="0" '+(Number(p.automatic_enabled)!==1?'selected':'')+'>Off — prepare drafts for review</option><option value="1" '+(Number(p.automatic_enabled)===1?'selected':'')+'>On — send when Telegram permits</option></select></label><label class="field">Default wait (minutes, maximum 23h)<input class="input" type="number" min="60" max="1439" data-fu-delay="'+esc(a.id)+'" value="'+esc(p.default_delay_minutes||1080)+'" '+(!entitled||!admin?'disabled':'')+'></label></div><p class="muted">Follow-ups are sent at the selected wait even when it falls within quiet hours. Existing reminder quiet-hour rules remain unchanged.</p>'+(admin&&entitled?'<button class="btn" data-fu-save-policy="'+esc(a.id)+'">Save '+esc(a.name)+' policy</button>':'')+'</div>'}).join('');
 const analysisLabels={pending:'Waiting for analysis',processing:'Analysing conversation',analysed:'Analysis complete',ignored:'Analysis skipped',failed:'Analysis unavailable'};
 const analysisReasons={analysis_unavailable:'The analysis could not be completed. Retry the review and check the assistant model route and MKredit balance.',insufficient_mkredit:'There is not enough MKredit for this analysis. Add credits, then review the conversation again.',provider_budget_reached:'The monthly provider budget limit blocked this analysis.',model_unavailable:'The assistant model route or published prompt is unavailable. Check the assistant configuration.',account_policy_unavailable:'The account inference policy could not be loaded.',billing_attention_required:'The account billing status is blocking inference.',provider_result_pending:'The provider result is still being reconciled; Assist will retry it.',provider_temporarily_unavailable:'The model provider failed temporarily. Assist will retry this analysis once.',provider_retry_pending:'A temporary provider failure occurred. Assist is retrying the analysis.',invalid_model_response:'The model returned an invalid follow-up assessment. Review the conversation again or check the selected model.',low_confidence_review:'A draft was prepared, but the model was not confident enough to schedule it automatically; review the draft.',automatic_sending_disabled:'Automatic sending is off; review or send the prepared draft.',default_follow_up_window_expired:'The normal automatic send window has elapsed; this draft needs owner action.',owner_requested_review:'This was a manual review; the prepared message is draft-only.',automation_paused:'Automation is paused for this conversation.',ineligible:'The conversation or assistant was ineligible for analysis.',policy_or_opt_out_changed:'The assistant policy or contact preference changed.',newer_customer_or_human_activity:'A newer message replaced this analysis.',no_follow_up_recommended:'No follow-up was recommended.'};
 const analyses=state.followUpAnalyses.map(a=>'<div class="assistant-item"><div class="spread"><strong>'+esc(a.assistant_name)+'</strong><span class="pill">'+esc(analysisLabels[a.status]||a.status)+'</span></div><p class="muted">Conversation '+esc(a.conversation_id)+' · '+esc(new Date(a.updated_at*1000).toLocaleString())+'</p>'+(analysisReasons[a.reason]?'<p class="muted">'+esc(analysisReasons[a.reason])+'</p>':'')+'<button class="btn" data-fu-open="'+esc(a.conversation_id)+'">Open conversation</button></div>').join('');
 const cards=state.followUps.map(o=>'<div class="card" style="margin-top:12px"><div class="spread"><div><h3 style="margin:0">'+esc(o.category.replaceAll('_',' '))+' · '+esc(o.assistant_name)+'</h3><p class="muted">'+esc(o.explanation)+' · '+Math.round(Number(o.confidence||0)*100)+'% confidence</p></div><span class="pill">'+esc(o.status.replaceAll('_',' '))+'</span></div><p class="muted">Conversation '+esc(o.conversation_id)+(o.next_action_at?' · Next action '+new Date(o.next_action_at*1000).toLocaleString():'')+(o.blocked_reason?' · '+esc(analysisReasons[o.blocked_reason]||o.blocked_reason.replaceAll('_',' ')):'')+'</p><div class="field"><label>Prepared message</label><textarea class="input textarea" data-fu-draft="'+esc(o.id)+'" maxlength="1200" '+(!admin?'readonly':'')+'>'+esc(o.draft_text||'')+'</textarea></div><div class="row">'+(admin?'<button class="btn" data-fu-save-draft="'+esc(o.id)+'">Save edit</button><button class="btn primary" data-fu-action="now" data-fu-id="'+esc(o.id)+'">Follow Up Now</button><button class="btn" data-fu-action="reschedule" data-fu-id="'+esc(o.id)+'">Reschedule</button>'+(o.status==='owner_action_required'?'<button class="btn" data-fu-action="mark_sent" data-fu-id="'+esc(o.id)+'">Mark sent after Telegram</button>':''):'')+'<button class="btn" data-fu-copy="'+esc(o.id)+'">Copy draft</button><button class="btn" data-fu-open="'+esc(o.conversation_id)+'">Open conversation</button>'+(admin?(o.status==='paused'?'<button class="btn" data-fu-action="resume" data-fu-id="'+esc(o.id)+'">Resume</button>':'<button class="btn" data-fu-action="pause" data-fu-id="'+esc(o.id)+'">Pause</button>')+'<button class="btn" data-fu-action="queue_next_interaction" data-fu-id="'+esc(o.id)+'">Wait for customer</button><button class="btn" data-fu-action="resolve" data-fu-id="'+esc(o.id)+'">Resolve</button><button class="btn" data-fu-action="dismiss" data-fu-id="'+esc(o.id)+'">Dismiss</button><button class="btn danger" data-fu-action="delete" data-fu-id="'+esc(o.id)+'">Delete</button>':'')+'</div><p class="muted">Prepared text is not sent unless its status says sent. Automatic analysis and drafts use the assistant’s configured model route and MKredit billing. If you send a blocked draft yourself in Telegram, then mark it sent here.</p></div>').join('');
 return '<div><h1 class="title">Conversation follow-ups</h1><p class="sub">Context-aware suggestions from real conversations. Automatic sends stay within 24 hours unless the customer explicitly asked for a later time. Human commitments remain part of the context.</p></div><div class="card"><h3>Assistant policies</h3><p class="muted">When enabled, relevant conversation context is assessed by the assistant’s configured model provider and billed through existing MKredit controls. Make sure your customer privacy notice and authorisation cover this use before enabling analysis.</p>'+policies+'</div><h2 style="margin-top:22px">Opportunities and follow-up history</h2>'+(cards||'<div class="card empty">No follow-up opportunities yet. Analysis runs for enabled assistants after a relevant new message.</div>')+(analyses?'<div class="card" style="margin-top:16px"><h3>Recent analysis activity</h3>'+analyses+'</div>':'')+'<p><button class="btn" data-fu-refresh>Refresh follow-ups</button></p>';
}
function render_usage(){
 const u=state.usage||{};
 const monthly=(Number(u.monthlyFeeMinor||0)/100).toFixed(2);
 const setup=(Number(u.setupFeeMinor||0)/100).toFixed(2);
 const creditAlert=(APP.role==='owner'||APP.role==='admin')?u.creditAlert:null;
 const alertCard=creditAlert&&creditAlert.level!=='normal'?'<div class="card" role="status" style="margin-top:16px;border-color:'+(creditAlert.level==='critical'?'#f87171':'#fbbf24')+'"><strong>'+(creditAlert.level==='critical'?'Low MKredit balance':'MKredit balance reminder')+'</strong><p class="muted">Available balance: '+esc(Number(creditAlert.balanceMkredits||0).toLocaleString())+' MKredit.'+(creditAlert.level==='soft'&&creditAlert.softThresholdMkredits?'<br>Early reminder threshold: '+esc(Number(creditAlert.softThresholdMkredits).toLocaleString())+' MKredit.':'')+' Review your balance and add MKredit if needed using the funding buttons above.</p></div>':'';
 return '<div class="spread"><div><h1 class="title">Usage & MKredit</h1><p class="sub">Your MKredit balance and funding history.</p></div><div class="row"><button class="btn primary" data-action="pay-plan">Fund monthly MKredit</button><button class="btn" data-action="buy-credits">Add MKredit</button></div></div>'+
 '<div class="grid">'+metric('Monthly fee','$'+monthly)+(Number(u.setupFeeMinor||0)>0?metric('Setup fee','$'+setup):'')+metric('MKredit available',u.creditsAvailable??0)+metric('MKredit used',u.creditsUsed??0)+'</div>'+
 alertCard+
 '<div class="card" style="margin-top:16px"><h3>Payment history</h3><div id="checkoutBox" class="muted">Loading…</div></div>';
}
function render_team(){return '<div class="spread"><div><h1 class="title">Team</h1><p class="sub">Simple portal access for owners, admins and members.</p></div><button class="btn primary" data-action="invite-member">Add member</button></div><div class="card" id="teamBox"><div class="empty">Loading team…</div></div>'}
function render_api(){
 return '<div class="spread"><div><h1 class="title">API Access</h1><p class="sub">Use your assistants from your own apps. API calls consume the same MKredit and limits as other Assist usage.</p></div><button class="btn primary" data-action="new-api-key">Create API key</button></div>'+
 '<div class="card" style="margin-bottom:16px"><h3>Raw Model API</h3><p class="muted">Opt in to direct model calls. These requests use no assistant, tools, knowledge, or saved assistant instructions. Existing keys remain in assistant mode.</p><label class="row"><input id="rawModelApiEnabled" type="checkbox"> Enable for this customer</label><div class="field"><label>Allowed stable Mkety model aliases (comma separated)</label><input class="input" id="rawModelAliases" placeholder="mkety-economy, mkety-smart"></div><p class="muted">Available aliases: <span id="rawModelAvailableAliases">Loading…</span></p><button class="btn" id="saveRawModelApi">Save Raw Model API settings</button></div>'+
 '<div class="card"><p><strong>OpenAI-compatible endpoint</strong></p><p><code>https://'+esc(APP.hostname)+'/v1/chat/completions</code></p><p class="muted">Send Authorization: Bearer &lt;your key&gt;. Keys are shown only once when created.</p><div id="apiKeysBox"><div class="empty">Loading API keys…</div></div></div>';
}
function render_settings(){return '<h1 class="title">Settings</h1><p class="sub">Branding, security, domains and recovery.</p>'+
'<div class="two"><div class="card"><h3>Branding</h3><div class="field"><label>Brand color</label><input class="input" id="brandColor" placeholder="#7c5cff" value="'+esc(APP.brandColor||'')+'"></div><div class="field"><label>Logo URL (HTTPS)</label><input class="input" id="logoUrl" placeholder="https://..." value="'+esc(APP.logoUrl||'')+'"></div><button class="btn primary" data-action="save-branding">Save branding</button></div>'+
'<div class="card"><h3>Security</h3><p class="muted">Change your password and revoke other signed-in sessions.</p><button class="btn primary" data-action="change-password">Change password</button> <button class="btn" data-action="manage-sessions">Manage sessions</button><h3 style="margin-top:20px">Telegram recovery</h3><p class="muted">Connect Telegram while signed in so it can receive recovery codes.</p><button class="btn" data-action="link-telegram">Connect Telegram</button></div></div>'+
'<div class="card" style="margin-top:16px"><h3>Owner alerts</h3><p class="muted">Telegram alerts use only a recovery identity securely linked to the same assistant.</p><div id="notificationPrefsBox"><div class="empty">Loading alert preferences…</div></div></div>'+
'<div class="card" style="margin-top:16px"><div class="spread"><div><h3 style="margin:0">Portal domain</h3><p class="muted">Use your own branded hostname for this Assist portal.</p></div><button class="btn" data-action="refresh-domains">Refresh</button></div><div id="domainSetupBox" class="two" style="margin:12px 0"><input class="input" id="customerNewDomain" placeholder="ai.yourcompany.com"><button class="btn primary" data-action="add-customer-domain">Add custom domain</button></div><div id="customerDomainsBox"><div class="empty">Loading domains…</div></div></div>'}
function newHumanApproval(){const conversations=state.conversations.filter(c=>c.id&&c.assistant_id);openModal('<h2>Create review request</h2><p class="muted">This creates a portal review record. It does not send a message into the customer conversation.</p><div class="field"><label>Conversation</label><select class="input" id="approvalConversation">'+conversations.map(c=>'<option value="'+esc(c.id)+'" data-assistant="'+esc(c.assistant_id)+'">'+esc(c.assistant_name||'Assistant')+' · '+esc(c.channel||'')+' · '+esc(c.id)+'</option>').join('')+'</select></div><div class="field"><label>Request type</label><select class="input" id="approvalKind"><option value="verify_payment">Verify payment</option><option value="verify_partner_signup">Verify partner signup</option><option value="approve_action">Approve action</option><option value="human_answer">Human answer</option><option value="custom">Custom review</option></select></div><div class="field"><label>Question</label><input class="input" id="approvalQuestion" maxlength="1000"></div><div class="field"><label>Summary</label><textarea class="input textarea" id="approvalSummary" maxlength="2000"></textarea></div><div class="row"><button class="btn primary" id="createApproval">Create request</button><button class="btn" id="cancelApproval">Cancel</button></div>');cancelApproval.onclick=closeModal;createApproval.onclick=async()=>{try{const selected=approvalConversation.selectedOptions[0];if(!selected)throw new Error('Select a conversation');await api('/api/human-approvals',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({assistantId:selected.dataset.assistant,conversationId:approvalConversation.value,kind:approvalKind.value,question:approvalQuestion.value,summary:approvalSummary.value,idempotencyKey:crypto.randomUUID()})});closeModal();toastMsg('Review request created');await refresh()}catch(e){toastMsg(e.message)}}}
function bindSection(){
 content.querySelectorAll('[data-growth-activate]').forEach(el=>el.onclick=()=>openGrowthActivation(el.dataset.growthActivate).catch(e=>toastMsg(e.message)));
 content.querySelectorAll('[data-growth-pause]').forEach(el=>el.onclick=async()=>{if(!confirm('Pause campaign automation? In-flight Telegram requests cannot be recalled.'))return;try{await api('/api/growth/campaigns/'+encodeURIComponent(el.dataset.growthPause)+'/pause',{method:'POST'});await refresh();toastMsg('Campaign paused')}catch(e){toastMsg(e.message)}});

 content.querySelectorAll('[data-growth-vip]').forEach(el=>el.onclick=()=>openGrowthVip(el.dataset.growthVip).catch(e=>toastMsg(e.message)));
 content.querySelectorAll('[data-growth-schedule]').forEach(el=>el.onclick=()=>openGrowthSchedule(el.dataset.growthSchedule).catch(e=>toastMsg(e.message)));
 content.querySelectorAll('[data-growth-analytics]').forEach(el=>el.onclick=()=>openGrowthAnalytics(el.dataset.growthAnalytics).catch(e=>toastMsg(growthError(e))));
 content.querySelectorAll('[data-growth-contacts]').forEach(el=>el.onclick=()=>openGrowthContacts(el.dataset.growthContacts).catch(e=>toastMsg(e.message)));
 content.querySelectorAll('[data-growth-new]').forEach(el=>el.onclick=newGrowthCampaign);
 content.querySelectorAll('[data-growth-open]').forEach(el=>el.onclick=()=>openGrowthDraft(el.dataset.growthOpen).catch(e=>toastMsg(e.message)));
 content.querySelectorAll('[data-growth-verify]').forEach(el=>el.onclick=()=>openGrowthVerify(el.dataset.growthVerify).catch(e=>toastMsg(growthError(e))));
 content.querySelectorAll('[data-growth-delete]').forEach(el=>el.onclick=async()=>{const id=el.dataset.growthDelete,g=state.growthCampaigns.find(x=>x.id===id);if(!g)return;if(prompt('Permanently delete this campaign, contacts, settings, schedules and Growth history? This cannot be undone. Telegram channels, members, main assistant conversations and separate approval records remain. Type the exact campaign name to confirm:')!==g.name)return;el.disabled=true;try{await api('/api/growth/campaigns/'+encodeURIComponent(id),{method:'DELETE',headers:{'content-type':'application/json'},body:JSON.stringify({confirmed:true,name:g.name})});await refresh();toastMsg('Campaign deleted')}catch(e){el.disabled=false;toastMsg(growthError(e))}});
 content.querySelectorAll('[data-growth-archive],[data-growth-restore]').forEach(el=>el.onclick=async()=>{const restore=!!el.dataset.growthRestore,id=el.dataset.growthRestore||el.dataset.growthArchive;if(!confirm(restore?'Restore campaign as a draft or paused campaign?':'Archive this campaign? Its records are preserved and automation remains disabled.'))return;el.disabled=true;try{await api('/api/growth/campaigns/'+encodeURIComponent(id)+'/'+(restore?'restore':'archive'),{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({confirmed:true})});await refresh();toastMsg(restore?'Campaign restored':'Campaign archived')}catch(e){el.disabled=false;toastMsg(growthError(e))}});
 content.querySelectorAll('[data-growth-edit]').forEach(el=>el.onclick=()=>openGrowthSettings(el.dataset.growthEdit).catch(e=>toastMsg(growthError(e))));
 content.querySelectorAll('[data-growth-enabled]').forEach(el=>el.onchange=async()=>{try{await api('/api/growth-policy',{method:'PATCH',headers:{'content-type':'application/json'},body:JSON.stringify({assistantId:el.dataset.growthEnabled,enabled:el.checked})});toastMsg('Growth policy saved');await refresh()}catch(e){el.checked=!el.checked;toastMsg(e.message)}});
 const saveHumanSetting=async assistantId=>{const checkbox=content.querySelector('[data-approval-setting="'+assistantId+'"]'),pause=content.querySelector('[data-pause-conversation="'+assistantId+'"]'),ack=content.querySelector('[data-human-ack="'+assistantId+'"]');await api('/api/human-operations',{method:'PUT',headers:{'content-type':'application/json'},body:JSON.stringify({assistantId,approvalsEnabled:checkbox?.checked===true,pauseConversation:pause?.checked===true,humanAcknowledgement:ack?.value||''})});toastMsg('Human Operations setting saved');await refresh()};
 content.querySelectorAll('[data-approval-setting]').forEach(el=>el.onchange=async()=>{try{await saveHumanSetting(el.dataset.approvalSetting)}catch(e){el.checked=!el.checked;toastMsg(e.message)}});
 content.querySelectorAll('[data-pause-conversation]').forEach(el=>el.onchange=async()=>{try{await saveHumanSetting(el.dataset.pauseConversation)}catch(e){el.checked=!el.checked;toastMsg(e.message)}});
 content.querySelectorAll('[data-human-ack]').forEach(el=>el.onblur=async()=>{try{await saveHumanSetting(el.dataset.humanAck)}catch(e){toastMsg(e.message)}});
 content.querySelectorAll('[data-action="link-human-ops-group"]').forEach(button=>button.onclick=async()=>{try{const assistantIds=[...content.querySelectorAll('[data-ops-assistant]:checked')].map(el=>el.dataset.opsAssistant);const result=await api('/api/human-ops-destinations/link-challenges',{method:'POST',body:JSON.stringify({deliveryAssistantId:byId('opsDeliveryAssistant').value,assistantIds})});prompt('Send this command to the private group from your linked owner/admin Telegram account. It expires in 10 minutes:',result.command);await refresh()}catch(e){toastMsg(e.message)}});
 content.querySelectorAll('[data-human-ops-destination]').forEach(button=>button.onclick=async()=>{try{await api('/api/human-ops-destinations/'+encodeURIComponent(button.dataset.humanOpsDestination),{method:'PATCH',body:JSON.stringify({status:button.dataset.nextStatus})});await refresh()}catch(e){toastMsg(e.message)}});
 content.querySelectorAll('[data-save-human-ops-permission]').forEach(button=>button.onclick=async()=>{try{const destinationId=button.dataset.destination,userId=button.dataset.user,allowedKinds=[...content.querySelectorAll('[data-human-ops-kind]:checked')].filter(el=>el.dataset.destination===destinationId&&el.dataset.user===userId).map(el=>el.dataset.kind),reply=content.querySelector('[data-human-ops-reply][data-destination="'+destinationId+'"][data-user="'+userId+'"]');await api('/api/human-ops-destinations/'+encodeURIComponent(destinationId)+'/permissions',{method:'PUT',body:JSON.stringify({userId,allowedKinds,canReply:reply?.checked===true})});toastMsg('Group access saved');await refresh()}catch(e){toastMsg(e.message)}});
 content.querySelectorAll('[data-approval-decision]').forEach(el=>el.onclick=async()=>{try{await api('/api/human-approvals/'+el.dataset.approvalId,{method:'PATCH',headers:{'content-type':'application/json'},body:JSON.stringify({decision:el.dataset.approvalDecision})});toastMsg('Decision recorded');await refresh()}catch(e){toastMsg(e.message)}});
 content.querySelectorAll('[data-action="new-human-approval"]').forEach(b=>b.onclick=newHumanApproval);
 content.querySelectorAll('[data-action="new-assistant"]').forEach(b=>b.onclick=newAssistant);
 content.querySelectorAll('[data-edit-assistant]').forEach(b=>b.onclick=()=>editAssistant(b.dataset.editAssistant));
 content.querySelectorAll('[data-action="new-knowledge"]').forEach(b=>b.onclick=newKnowledge);
 content.querySelectorAll('[data-add-knowledge]').forEach(b=>b.onclick=()=>addKnowledge(b.dataset.addKnowledge));
 content.querySelectorAll('[data-manage-knowledge]').forEach(b=>b.onclick=()=>manageKnowledge(b.dataset.manageKnowledge));
 content.querySelectorAll('[data-conversation]').forEach(b=>b.onclick=e=>{if(!e.target.closest('button'))loadMessages(b.dataset.conversation)});
 content.querySelectorAll('[data-takeover]').forEach(b=>b.onclick=e=>{e.stopPropagation();setConversationAutomation(b.dataset.takeover,true)});
 content.querySelectorAll('[data-return-ai]').forEach(b=>b.onclick=e=>{e.stopPropagation();setConversationAutomation(b.dataset.returnAi,false)});
 content.querySelectorAll('[data-clear-memory]').forEach(b=>b.onclick=e=>{e.stopPropagation();clearConversationMemory(b.dataset.clearMemory)});
 content.querySelectorAll('[data-sender-control]').forEach(b=>b.onclick=e=>{e.stopPropagation();setSenderControl(b.dataset.senderControl,b.dataset.state)});
 content.querySelectorAll('[data-action="toggle-global-automation"]').forEach(b=>b.onclick=toggleGlobalAutomation);
 content.querySelectorAll('[data-reply-handoff]').forEach(b=>b.onclick=()=>replyHandoff(b.dataset.replyHandoff));
 content.querySelectorAll('[data-resolve-handoff]').forEach(b=>b.onclick=()=>resolveHandoff(b.dataset.resolveHandoff));
 content.querySelectorAll('[data-cancel-reminder]').forEach(b=>b.onclick=()=>cancelReminder(b.dataset.cancelReminder));
 content.querySelector('[data-fu-refresh]')?.addEventListener('click',loadFollowUps);
 content.querySelectorAll('[data-fu-save-policy]').forEach(b=>b.onclick=async()=>{try{const id=b.dataset.fuSavePolicy,enabled=content.querySelector('[data-fu-enabled="'+id+'"]'),auto=content.querySelector('[data-fu-auto="'+id+'"]'),delay=content.querySelector('[data-fu-delay="'+id+'"]');await api('/api/follow-up-policy',{method:'PATCH',body:JSON.stringify({assistantId:id,enabled:enabled?.checked===true,automaticEnabled:auto?.value==='1',defaultDelayMinutes:Number(delay?.value||1080)})});toastMsg('Follow-up policy saved');await loadFollowUps()}catch(e){toastMsg(e.message)}});
 content.querySelectorAll('[data-fu-save-draft]').forEach(b=>b.onclick=async()=>{try{const id=b.dataset.fuSaveDraft,draft=content.querySelector('[data-fu-draft="'+id+'"]')?.value||'';await api('/api/follow-ups/'+encodeURIComponent(id),{method:'PATCH',body:JSON.stringify({action:'edit',draft})});toastMsg('Draft updated');await loadFollowUps()}catch(e){toastMsg(e.message)}});
 content.querySelectorAll('[data-fu-action]').forEach(b=>b.onclick=async()=>{try{let payload={action:b.dataset.fuAction};if(payload.action==='mark_sent'&&!confirm('Confirm that you personally sent this message in Telegram?'))return;if(payload.action==='reschedule'){const value=prompt('Choose the local date and time for this follow-up (for example 2026-12-03T10:00).');if(!value)return;const date=new Date(value);if(!Number.isFinite(date.getTime()))throw new Error('Enter a valid date and time');payload.dueAt=date.toISOString()}if(payload.action==='now'){payload.mode='owner'}await api('/api/follow-ups/'+encodeURIComponent(b.dataset.fuId),{method:'PATCH',body:JSON.stringify(payload)});toastMsg(payload.action==='now'?'Follow-up checked. Review status below; Telegram restrictions are enforced.':'Follow-up updated');await loadFollowUps()}catch(e){toastMsg(e.message)}});
 content.querySelectorAll('[data-fu-copy]').forEach(b=>b.onclick=async()=>{try{const text=content.querySelector('[data-fu-draft="'+b.dataset.fuCopy+'"]')?.value||'';await navigator.clipboard.writeText(text);toastMsg('Draft copied')}catch(e){toastMsg('Select the draft text and copy it manually')}});
 content.querySelectorAll('[data-review-follow-up]').forEach(b=>b.onclick=()=>reviewConversationFollowUp(b.dataset.reviewFollowUp));
 content.querySelectorAll('[data-fu-open]').forEach(b=>b.onclick=async()=>{if(await go('conversations'))await loadMessages(b.dataset.fuOpen)});
 content.querySelectorAll('[data-action="new-reminder"]').forEach(b=>b.onclick=newReminder);
 content.querySelectorAll('[data-action="link-telegram"]').forEach(b=>b.onclick=linkTelegram);
 content.querySelectorAll('[data-action="change-password"]').forEach(b=>b.onclick=changePassword);
 content.querySelectorAll('[data-action="manage-sessions"]').forEach(b=>b.onclick=manageSessions);
 content.querySelectorAll('[data-action="save-branding"]').forEach(b=>b.onclick=saveBranding);
 content.querySelectorAll('[data-action="refresh-domains"]').forEach(b=>b.onclick=loadCustomerDomains);
 content.querySelectorAll('[data-action="add-customer-domain"]').forEach(b=>b.onclick=addCustomerDomain);
 content.querySelectorAll('[data-action="invite-member"]').forEach(b=>b.onclick=inviteMember);
 content.querySelectorAll('[data-action="buy-credits"]').forEach(b=>b.onclick=buyCredits);
 content.querySelectorAll('[data-action="pay-plan"]').forEach(b=>b.onclick=payPlan);
 content.querySelectorAll('[data-action="new-api-key"]').forEach(b=>b.onclick=newApiKey);
 content.querySelectorAll('[data-revoke-api-key]').forEach(b=>b.onclick=()=>revokeApiKey(b.dataset.revokeApiKey));
 if(state.section==='team')loadTeam();
 if(state.section==='usage')loadCheckouts();
 if(state.section==='api')loadApiKeys();
 if(state.section==='settings'){loadCustomerDomains();loadNotificationPreferences();}
}
function newAssistant(){
 openModal('<h2>New assistant</h2><div class="field"><label>Name</label><input class="input" id="naName"></div><div class="field"><label>Instructions</label><textarea class="input textarea" id="naInstructions" placeholder="What should this assistant do?"></textarea></div><div class="field"><label>Model</label><select class="input" id="naModel"><option value="mkety-smart">Smart</option><option value="mkety-fast">Fast</option><option value="mkety-reasoning">Reasoning</option><option value="mkety-vision">Vision</option></select></div><div class="row"><button class="btn primary" id="naCreate">Create assistant</button><button class="btn" id="naCancel">Cancel</button></div>');
 naCancel.onclick=closeModal;naCreate.onclick=async()=>{try{await api('/api/assistants',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({name:naName.value,instructions:naInstructions.value,modelAlias:naModel.value})});closeModal();toastMsg('Assistant created');await refresh()}catch(e){toastMsg(e.message)}};
}
async function editAssistant(id){
 try{
  const [d,identityData,knowledgeData]=await Promise.all([api('/api/assistants/'+id),api('/api/assistants/'+id+'/channel-identities').catch(()=>({identities:[]})),state.section==='assistants'?Promise.resolve(null):api('/api/knowledge')]),a=d.assistant||{},tg=a.telegram_config?JSON.parse(a.telegram_config):null;
  if(knowledgeData)state.knowledge=knowledgeData.collections||[];
  const secretaryIdentity=(identityData.identities||[]).find(x=>x.channel==='telegram'&&x.connection_mode==='secretary'&&x.is_self_identity);
  const knowledgeChecks=state.knowledge.map(k=>'<label class="row"><input type="checkbox" class="kcheck" value="'+k.id+'" '+((d.knowledge||[]).some(x=>x.id===k.id)?'checked':'')+'> '+esc(k.name)+'</label>').join('')||'<span class="muted">No knowledge collections yet.</span>';
  const reasoningCapabilities=new Set(Array.isArray(a.reasoning_capabilities)?a.reasoning_capabilities:['standard']);
  const reasoningTierOptions=[['standard','Standard'],['high','High'],['maximum','Maximum']].map(([value,label])=>'<option value="'+value+'" '+(value===(a.reasoning_mode||'standard')?'selected ':'')+(!reasoningCapabilities.has(value)?'disabled':'')+'>'+label+(!reasoningCapabilities.has(value)?' — unavailable on this route':'')+'</option>').join('');
  const tools=(d.tools||[]).map(t=>'<div class="spread"><span>'+esc(t.name)+' <small class="muted">'+esc(t.endpoint_url)+'</small></span><button class="btn danger" data-del-tool="'+t.id+'">Remove</button></div>').join('')||'<p class="muted">No tools configured.</p>';
  openModal('<div class="spread"><h2>'+esc(a.name)+'</h2><span class="pill '+(a.status==='active'?'ok':'warn')+'">'+esc(a.status)+'</span></div>'+
   '<div class="two"><div><div class="field"><label>Name</label><input class="input" id="eaName" value="'+esc(a.name)+'"></div><div class="field"><label>Status</label><select class="input" id="eaStatus"><option>active</option><option>paused</option><option>disabled</option></select></div><div class="field"><label>Model</label><select class="input" id="eaModel"><option value="mkety-smart">Smart</option><option value="mkety-fast">Fast</option><option value="mkety-reasoning">Reasoning</option><option value="mkety-vision">Vision</option></select></div><div class="field"><label>Reasoning level (charged to your business MKredits)</label><select class="input" id="eaReasoning">'+reasoningTierOptions+'</select><p class="muted">Higher reasoning can use more MKredits. Choices unavailable on your configured model route are disabled.</p></div><div class="field"><label>If this level is unavailable</label><select class="input" id="eaReasoningFallback"><option value="allow_lower_effort">Allow a lower supported level to keep replies available</option><option value="strict">Require the selected level</option></select><p class="muted">Assist tries your chosen level first. Lower effort is used only under this policy and is recorded in owner diagnostics.</p></div><div class="field"><label>Monthly assistant MKredit cap (optional)</label><input class="input" id="eaCap" type="number" min="0.0001" value="'+esc(a.monthly_credit_cap??'')+'"></div><div class="field"><label>Monthly cap behavior</label><select class="input" id="eaCapMode"><option value="soft" '+(a.monthly_credit_cap_mode!=='hard'?'selected':'')+'>Soft cap · warn and continue</option><option value="hard" '+(a.monthly_credit_cap_mode==='hard'?'selected':'')+'>Hard cap · block new calls at the limit</option></select><p class="muted">Month-to-date settled usage: '+esc(a.monthly_cap_used??0)+' MKredit. This shows aggregate usage only; Ops review details remain private.</p>'+(Number(a.monthly_credit_cap)>0&&Number(a.monthly_cap_used)>=Number(a.monthly_credit_cap)?'<p class="warn">The monthly cap has been reached. Soft mode continues while balance and provider checks allow; hard mode blocks new requests until the next month or the cap is changed.</p>':'')+'<p class="muted">Hard caps include open reservations in enforcement. The assistant is never globally paused by a cap.</p></div><label class="row"><input id="eaMemory" type="checkbox" '+(a.memory_enabled?'checked':'')+'> Memory enabled</label><label class="row"><input id="eaAutomation" type="checkbox" '+(!a.automation_paused?'checked':'')+'> AI automation enabled</label><div class="card" style="margin-top:12px"><h3>Human-like reply timing</h3><label class="row"><input id="eaHumanDelay" type="checkbox" '+(a.human_delay_enabled?'checked':'')+'> Add a natural delay before AI replies</label><div class="field"><label>Quick timing</label><select class="input" id="eaDelayPreset"><option value="custom">Custom</option><option value="15">Around 15 seconds</option><option value="30">Around 30 seconds</option><option value="60">Around 1 minute</option><option value="120">Around 2 minutes</option><option value="300">Around 5 minutes</option></select></div><div class="two"><div class="field"><label>Minimum delay (seconds)</label><input class="input" id="eaDelayMin" type="number" min="0" max="3600" value="'+esc(a.human_delay_min_seconds??3)+'"></div><div class="field"><label>Maximum delay (seconds)</label><input class="input" id="eaDelayMax" type="number" min="0" max="3600" value="'+esc(a.human_delay_max_seconds??12)+'"></div></div><p class="muted">This is the natural pacing window. Provider capacity, rate limits or retries may safely extend delivery beyond it instead of dropping the message.</p><div class="field"><label>Pause AI after I reply manually (minutes)</label><input class="input" id="eaManualPause" type="number" min="1" max="1440" value="'+esc(Math.max(1,Math.round(Number(a.manual_reply_pause_seconds||900)/60)))+'"></div><p class="muted">Default is 15 minutes. Any manual Telegram Business reply pauses only that conversation, cancels queued AI replies, then AI resumes automatically after this cooldown unless you took over the conversation manually.</p></div></div>'+
   '<div><h3>Telegram</h3><p class="muted">'+(tg?'Connected to @'+esc(tg.username||'bot'):'Not connected')+'</p>'+(tg?'<div class="card" style="margin:10px 0"><div class="spread"><strong>Telegram Business / Secretary Mode</strong><span class="pill '+(secretaryIdentity?'ok':'warn')+'">'+(secretaryIdentity?'Connected':'Awaiting Business connection')+'</span></div><p class="muted" style="margin-bottom:0">'+(secretaryIdentity?'The real business account is protected as the self identity. Your own replies and Assist-sent echoes are ignored automatically.':'Enable this bot as the connected chatbot in Telegram Business. Assist will recognize the real account automatically when Telegram sends the Business connection.')+'</p></div>':'')+'<input class="input" id="eaBotToken" type="password" placeholder="Paste BotFather token"><div class="row"><button class="btn primary" id="eaConnect">Connect / replace</button><button class="btn danger" id="eaDisconnect">Disconnect</button></div></div></div>'+
   '<div class="field"><label>Instructions</label><textarea class="input textarea" id="eaInstructions">'+esc(a.instructions||'')+'</textarea></div>'+
   '<div class="card"><h3>Knowledge</h3>'+knowledgeChecks+'</div>'+
   '<div class="card" style="margin-top:12px"><h3>Tools</h3><div id="toolList">'+tools+'</div><div class="three"><input class="input" id="toolName" placeholder="Tool name"><input class="input" id="toolUrl" placeholder="https://api.example.com/action"><input class="input" id="toolAuth" placeholder="Authorization value (optional)"></div><input class="input" id="toolDesc" style="margin-top:8px" placeholder="What this tool does"><button class="btn" id="addTool" style="margin-top:8px">Add tool</button></div>'+
   '<div class="row" style="margin-top:16px"><button class="btn primary" id="eaSave">Save changes</button><button class="btn" id="eaVersions">History</button><button class="btn" id="eaArchive">Archive</button><button class="btn danger" id="eaDelete">Delete</button><button class="btn" id="eaClose">Close</button></div>');
  eaStatus.value=a.status;eaModel.value=a.model_alias;eaReasoning.value=a.reasoning_mode||'standard';eaReasoningFallback.value=a.reasoning_fallback_policy||'allow_lower_effort';eaClose.onclick=closeModal;
  const syncDelayPreset=()=>{
    if(!globalThis.eaDelayPreset)return;
    const min=Number(eaDelayMin.value||0),max=Number(eaDelayMax.value||0);
    const preset=[15,30,60,120,300].find(v=>min===Math.max(0,Math.floor(v*.8))&&max===Math.ceil(v*1.2));
    eaDelayPreset.value=preset?String(preset):'custom';
  };
  if(globalThis.eaDelayPreset)eaDelayPreset.onchange=()=>{if(eaDelayPreset.value!=='custom'){const v=Number(eaDelayPreset.value);eaDelayMin.value=String(Math.max(0,Math.floor(v*.8)));eaDelayMax.value=String(Math.ceil(v*1.2))}syncDelayPreset()};
  eaDelayMin.oninput=syncDelayPreset;eaDelayMax.oninput=syncDelayPreset;syncDelayPreset();
  const mediaInfo=document.createElement('div');mediaInfo.className='card';mediaInfo.style.marginTop='12px';mediaInfo.innerHTML='<h3>Message understanding</h3><div class="row"><span class="pill '+(state.features.vision_enabled?'ok':'warn')+'">Photos '+(state.features.vision_enabled?'enabled':'disabled')+'</span><span class="pill '+(state.features.voice_enabled?'ok':'warn')+'">Voice notes '+(state.features.voice_enabled?'enabled':'disabled')+'</span></div><p class="muted">When enabled, customers can send photos or voice notes naturally. Assist understands the media first, then the selected model answers normally—no special prompt format is required.</p>';eaInstructions.closest('.field').before(mediaInfo);
  eaSave.onclick=async()=>{try{await api('/api/assistants/'+id,{method:'PATCH',headers:{'content-type':'application/json'},body:JSON.stringify({name:eaName.value,status:eaStatus.value,modelAlias:eaModel.value,reasoningMode:eaReasoning.value,reasoningFallbackPolicy:eaReasoningFallback.value,instructions:eaInstructions.value,memoryEnabled:eaMemory.checked,monthlyCreditCap:eaCap.value?Number(eaCap.value):null,monthlyCreditCapMode:eaCapMode.value,humanDelayEnabled:eaHumanDelay.checked,humanDelayMinSeconds:Number(eaDelayMin.value||0),humanDelayMaxSeconds:Number(eaDelayMax.value||0),manualReplyPauseSeconds:Math.max(60,Number(eaManualPause.value||15)*60)})});await api('/api/assistants/'+id+'/automation',{method:'PATCH',headers:{'content-type':'application/json'},body:JSON.stringify({paused:!eaAutomation.checked})});await api('/api/assistants/'+id+'/knowledge',{method:'PUT',headers:{'content-type':'application/json'},body:JSON.stringify({collectionIds:[...document.querySelectorAll('.kcheck:checked')].map(x=>x.value)})});toastMsg('Assistant saved');closeModal();await refresh()}catch(e){toastMsg(e.message)}};
  eaVersions.onclick=async()=>{try{const v=await api('/api/assistants/'+id+'/versions');openModal('<h2>Version history</h2>'+(v.versions||[]).map(x=>'<div class="assistant-item spread"><span>Version '+esc(x.version)+' · '+new Date(x.created_at*1000).toLocaleString()+'</span><button class="btn" data-rollback-version="'+x.version+'">Restore</button></div>').join('')+'<div class="row" style="margin-top:12px"><button class="btn" id="versionClose">Close</button></div>');versionClose.onclick=closeModal;dialog.querySelectorAll('[data-rollback-version]').forEach(b=>b.onclick=async()=>{await api('/api/assistants/'+id+'/rollback',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({version:Number(b.dataset.rollbackVersion)})});closeModal();toastMsg('Version restored');await refresh()})}catch(e){toastMsg(e.message)}};
  eaArchive.onclick=async()=>{try{await api('/api/assistants/'+id+'/archive',{method:'POST'});closeModal();toastMsg('Assistant archived');await refresh()}catch(e){toastMsg(e.message)}};
  eaDelete.onclick=async()=>{if(!confirm('Permanent delete requires the assistant to be archived first. Continue?'))return;try{await api('/api/assistants/'+id,{method:'DELETE'});closeModal();toastMsg('Assistant deleted');await refresh()}catch(e){toastMsg(e.message)}};
  eaConnect.onclick=async()=>{try{if(!eaBotToken.value)throw new Error('Paste a bot token first');const x=await api('/api/assistants/'+id+'/telegram',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({botToken:eaBotToken.value})});toastMsg('Telegram connected to @'+(x.bot.username||'bot'));closeModal();await editAssistant(id)}catch(e){toastMsg(e.message)}};
  eaDisconnect.onclick=async()=>{try{await api('/api/assistants/'+id+'/telegram',{method:'DELETE'});toastMsg('Telegram disconnected');closeModal();await editAssistant(id)}catch(e){toastMsg(e.message)}};
  addTool.onclick=async()=>{try{await api('/api/assistants/'+id+'/tools',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({name:toolName.value,description:toolDesc.value,endpointUrl:toolUrl.value,authHeader:toolAuth.value||null})});toastMsg('Tool added');closeModal();await editAssistant(id)}catch(e){toastMsg(e.message)}};
  dialog.querySelectorAll('[data-del-tool]').forEach(b=>b.onclick=async()=>{await api('/api/assistants/'+id+'/tools/'+b.dataset.delTool,{method:'DELETE'});closeModal();await editAssistant(id)});
 }catch(e){toastMsg(e.message)}
}
function newKnowledge(){openModal('<h2>New knowledge collection</h2><input class="input" id="knName" placeholder="e.g. Products, Policies, FAQs"><div class="row" style="margin-top:12px"><button class="btn primary" id="knCreate">Create</button><button class="btn" id="knCancel">Cancel</button></div>');knCancel.onclick=closeModal;knCreate.onclick=async()=>{try{await api('/api/knowledge',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({name:knName.value})});closeModal();await refresh()}catch(e){toastMsg(e.message)}}}
async function manageKnowledge(collectionId){
 try{
  const d=await api('/api/knowledge/'+encodeURIComponent(collectionId));
  const items=d.items||[];
  openModal('<h2>Manage knowledge</h2><div class="field"><label>Collection name</label><input class="input" id="kcManageName" value="'+esc(d.collection?.name||'')+'"></div><div class="row"><button class="btn primary" id="kcRename">Save name</button><button class="btn danger" id="kcDelete">Delete collection</button></div><h3 style="margin-top:20px">Items</h3><div id="kcItems">'+(items.length?items.map(x=>'<div class="assistant-item"><div class="spread"><div><strong>'+esc(x.title)+'</strong><div class="muted">'+esc(x.status)+(x.error_code?' · '+esc(x.error_code):'')+'</div></div><span>'+(x.status==='error'?'<button class="btn" data-retry-knowledge="'+x.id+'">Retry</button> ':'')+'<button class="btn" data-rename-knowledge-item="'+x.id+'" data-title="'+esc(x.title)+'">Rename</button> <button class="btn danger" data-delete-knowledge-item="'+x.id+'">Delete</button></span></div></div>').join(''):'<div class="empty">No items.</div>')+'</div><div class="row" style="margin-top:12px"><button class="btn" id="kcClose">Close</button></div>');
  kcClose.onclick=closeModal;
  kcRename.onclick=async()=>{try{await api('/api/knowledge/'+encodeURIComponent(collectionId),{method:'PATCH',headers:{'content-type':'application/json'},body:JSON.stringify({name:kcManageName.value})});toastMsg('Collection renamed');await refresh()}catch(e){toastMsg(e.message)}};
  kcDelete.onclick=async()=>{if(!confirm('Delete this collection and its stored knowledge items?'))return;try{await api('/api/knowledge/'+encodeURIComponent(collectionId),{method:'DELETE'});closeModal();await refresh();toastMsg('Collection deleted')}catch(e){toastMsg(e.message)}};
  dialog.querySelectorAll('[data-retry-knowledge]').forEach(b=>b.onclick=async()=>{try{await api('/api/knowledge-items/'+encodeURIComponent(b.dataset.retryKnowledge)+'/retry',{method:'POST'});toastMsg('Retry completed');await manageKnowledge(collectionId)}catch(e){toastMsg(e.message)}});
  dialog.querySelectorAll('[data-delete-knowledge-item]').forEach(b=>b.onclick=async()=>{if(!confirm('Delete this knowledge item?'))return;try{await api('/api/knowledge-items/'+encodeURIComponent(b.dataset.deleteKnowledgeItem),{method:'DELETE'});await manageKnowledge(collectionId)}catch(e){toastMsg(e.message)}});
  dialog.querySelectorAll('[data-rename-knowledge-item]').forEach(b=>b.onclick=async()=>{const title=prompt('New item title:',b.dataset.title||'');if(!title)return;try{await api('/api/knowledge-items/'+encodeURIComponent(b.dataset.renameKnowledgeItem),{method:'PATCH',headers:{'content-type':'application/json'},body:JSON.stringify({title})});await manageKnowledge(collectionId)}catch(e){toastMsg(e.message)}});
 }catch(e){toastMsg(e.message)}
}
async function setSenderControl(conversationId,state){
 try{
  let reason=null;
  if(state!=='active')reason=prompt((state==='banned'?'Ban':'Pause')+' this sender — optional reason')||null;
  await api('/api/conversations/'+conversationId+'/sender-control',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({state,reason})});
  toastMsg(state==='active'?'Sender restored':'Sender '+state);
  await refresh();
 }catch(e){toastMsg(e.message)}
}
async function clearConversationMemory(id){
 if(!confirm('Clear the AI memory for this conversation? The visible chat history will remain.'))return;
 try{await api('/api/conversations/'+encodeURIComponent(id)+'/memory',{method:'DELETE'});toastMsg('AI memory cleared')}catch(e){toastMsg(e.message)}
}
function addKnowledge(collectionId){openModal('<h2>Add knowledge</h2><div class="field"><label>Title</label><input class="input" id="kiTitle"></div><div class="field"><label>Paste text</label><textarea class="input textarea" id="kiContent"></textarea></div><p class="muted">Or upload TXT, Markdown, CSV, JSON or HTML (10 MB max).</p><input class="input" id="kiFile" type="file"><div class="row" style="margin-top:12px"><button class="btn primary" id="kiSave">Add</button><button class="btn" id="kiCancel">Cancel</button></div>');kiCancel.onclick=closeModal;kiSave.onclick=async()=>{try{if(kiFile.files[0]){const fd=new FormData();fd.append('collectionId',collectionId);fd.append('file',kiFile.files[0]);await api('/api/knowledge/item',{method:'POST',body:fd})}else{await api('/api/knowledge/item',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({collectionId,title:kiTitle.value,content:kiContent.value})})}closeModal();toastMsg('Knowledge added');await refresh()}catch(e){toastMsg(e.message)}}}
async function loadMessages(id){try{const d=await api('/api/conversations/'+id+'/messages');messages.innerHTML=(d.messages||[]).map(m=>'<div class="bubble '+esc(m.role)+'"><small class="muted">'+esc(m.role)+'</small><br>'+esc(m.content)+'</div>').join('')||'<div class="empty">No messages.</div>';messages.scrollTop=messages.scrollHeight}catch(e){toastMsg(e.message)}}
async function reviewConversationFollowUp(id){if(!confirm('Analyse this conversation for a follow-up draft? This uses MKredit. You can review any draft in Follow-ups.'))return;try{await api('/api/conversations/'+encodeURIComponent(id)+'/follow-up-review',{method:'POST'});go('follow-ups');toastMsg('Follow-up review queued')}catch(e){toastMsg(e.message)}}
async function loadFollowUps(){try{const [opportunities,policies]=await Promise.all([api('/api/follow-ups'),api('/api/follow-up-policy')]);state.followUps=opportunities.followUps||[];state.followUpAnalyses=opportunities.analyses||[];state.followUpPolicies=policies.policies||{};if(state.section==='follow-ups')render()}catch(e){toastMsg(e.message)}}
function replyHandoff(id){openModal('<h2>Reply as human</h2><textarea class="input textarea" id="hrText" placeholder="Your reply"></textarea><div class="row"><button class="btn primary" id="hrSend">Send</button><button class="btn" id="hrCancel">Cancel</button></div>');hrCancel.onclick=closeModal;hrSend.onclick=async()=>{try{await api('/api/handoffs/'+id+'/reply',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({text:hrText.value})});closeModal();toastMsg('Reply sent')}catch(e){toastMsg(e.message)}}}
async function resolveHandoff(id){try{await api('/api/handoffs/'+id,{method:'PATCH',headers:{'content-type':'application/json'},body:JSON.stringify({status:'resolved'})});toastMsg('Handoff resolved');await refresh()}catch(e){toastMsg(e.message)}}
async function toggleGlobalAutomation(){try{await api('/api/automation',{method:'PATCH',headers:{'content-type':'application/json'},body:JSON.stringify({paused:!state.automation?.paused})});await refresh();toastMsg(state.automation?.paused?'All AI paused':'AI resumed')}catch(e){toastMsg(e.message)}}
async function setConversationAutomation(id,paused){try{await api('/api/conversations/'+encodeURIComponent(id)+'/automation',{method:'PATCH',headers:{'content-type':'application/json'},body:JSON.stringify({paused})});toastMsg(paused?'Conversation taken over':'Conversation returned to AI');await refresh()}catch(e){toastMsg(e.message)}}
function newReminder(){
 const conversations=state.conversations.map(x=>'<option value="'+x.id+'" data-assistant="'+x.assistant_id+'">'+esc(x.assistant_name||'Assistant')+' · '+esc((x.last_message||'Conversation').slice(0,60))+'</option>').join('');
 if(!conversations){toastMsg('Start a customer conversation before scheduling a reminder.');return}
 openModal('<h2>New reminder</h2><div class="field"><label>Conversation</label><select class="input" id="remConversation">'+conversations+'</select></div><div class="field"><label>Due</label><input class="input" id="remDue" type="datetime-local"></div><div class="field"><label>Message</label><textarea class="input" id="remText"></textarea></div><div class="row"><button class="btn primary" id="remSave">Schedule</button><button class="btn" id="remCancel">Cancel</button></div>');
 remCancel.onclick=closeModal;
 remSave.onclick=async()=>{try{
   const option=remConversation.selectedOptions[0];
   await api('/api/reminders',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({assistantId:option.dataset.assistant,conversationId:remConversation.value,dueAt:new Date(remDue.value).toISOString(),text:remText.value})});
   closeModal();toastMsg('Reminder scheduled');await refresh()
 }catch(e){toastMsg(e.message)}}
}
async function cancelReminder(id){try{await api('/api/reminders/'+id,{method:'DELETE'});await refresh()}catch(e){toastMsg(e.message)}}
async function loadTeam(){try{const d=await api('/api/team');teamBox.innerHTML=(d.members||[]).length?'<table class="table"><thead><tr><th>Email</th><th>Role</th><th>Telegram</th></tr></thead><tbody>'+d.members.map(m=>'<tr><td>'+esc(m.email)+'</td><td>'+esc(m.role)+'</td><td>'+esc(m.telegram_username?'@'+m.telegram_username:'Not linked')+'</td></tr>').join('')+'</tbody></table>':'<div class="empty">No team members.</div>'}catch(e){teamBox.textContent=e.message}}
function inviteMember(){openModal('<h2>Add team member</h2><div class="field"><label>Email</label><input class="input" id="tmEmail" type="email"></div><div class="field"><label>Role</label><select class="input" id="tmRole"><option value="member">Member</option><option value="admin">Admin</option></select></div><div class="row"><button class="btn primary" id="tmAdd">Add member</button><button class="btn" id="tmCancel">Cancel</button></div>');tmCancel.onclick=closeModal;tmAdd.onclick=async()=>{try{const d=await api('/api/team',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({email:tmEmail.value,role:tmRole.value})});closeModal();if(d.setupUrl)prompt('Share this one-time setup link with the member:',d.setupUrl);await loadTeam();toastMsg('Team member added')}catch(e){toastMsg(e.message)}}}
async function loadApiKeys(){
 try{
  const [d,raw]=await Promise.all([api('/api/keys'),api('/api/raw-model-api')]);const keys=d.keys||[];state.rawModelApiSettings=raw;
  const enabled=byId('rawModelApiEnabled'),aliases=byId('rawModelAliases'),available=byId('rawModelAvailableAliases');
  if(enabled)enabled.checked=raw.enabled===true;if(aliases)aliases.value=(raw.allowedAliases||[]).join(', ');if(available)available.textContent=(raw.availableAliases||[]).join(', ')||'No active model routes';
  if(byId('saveRawModelApi'))byId('saveRawModelApi').onclick=async()=>{try{const allowedAliases=(byId('rawModelAliases').value||'').split(',').map(x=>x.trim()).filter(Boolean);await api('/api/raw-model-api',{method:'PUT',body:JSON.stringify({enabled:byId('rawModelApiEnabled').checked,allowedAliases})});toastMsg('Raw Model API settings saved');await loadApiKeys()}catch(e){toastMsg(e.message)}};
  apiKeysBox.innerHTML=keys.length?'<table class="table"><thead><tr><th>Name</th><th>Prefix</th><th>Mode</th><th>Assistant / models</th><th>Status</th><th>Last used</th><th></th></tr></thead><tbody>'+keys.map(k=>'<tr><td>'+esc(k.name)+'</td><td><code>'+esc(k.token_prefix)+'…</code></td><td>'+esc(k.mode||'assistant')+'</td><td>'+esc(k.mode==='raw_model'?JSON.parse(k.model_allowlist_json||'[]').join(', '):(k.assistant_name||'Any (assistant_id required)'))+'</td><td>'+esc(k.status)+'</td><td>'+esc(k.last_used_at?new Date(k.last_used_at*1000).toLocaleString():'Never')+'</td><td>'+(k.status==='active'?'<button class="btn danger" data-revoke-api-key="'+k.id+'">Revoke</button>':'')+'</td></tr>').join('')+'</tbody></table>':'<div class="empty">No API keys yet.</div>';
  apiKeysBox.querySelectorAll('[data-revoke-api-key]').forEach(b=>b.onclick=()=>revokeApiKey(b.dataset.revokeApiKey));
 }catch(e){apiKeysBox.textContent=e.message}
}
function newApiKey(){
 const opts='<option value="">Any assistant (request must send assistant_id)</option>'+state.assistants.map(a=>'<option value="'+a.id+'">'+esc(a.name)+'</option>').join('');
 const raw=(state.rawModelApiSettings||{});const rawDisabled=raw.enabled?'':' disabled';
 openModal('<h2>Create API key</h2><p class="muted">The secret is shown once. Calls spend from this customer credit balance.</p><div class="field"><label>Name</label><input class="input" id="akName" placeholder="Production app"></div><div class="field"><label>Key mode</label><select class="input" id="akMode"><option value="assistant">Assistant</option><option value="raw_model"'+rawDisabled+'>Raw Model API (opt in)</option></select></div><div class="field" id="akAssistantWrap"><label>Assistant scope</label><select class="input" id="akAssistant">'+opts+'</select></div><div class="field" id="akModelsWrap" hidden><label>Allowed model aliases</label><input class="input" id="akModels" placeholder="mkety-economy"><p class="muted">This key can use only aliases allowed in Raw Model API settings.</p></div><div class="field"><label>Requests per minute</label><input class="input" id="akRate" type="number" min="1" max="10000" value="60"></div><p class="muted">Scope: inference only.</p><div class="row"><button class="btn primary" id="akCreate">Create key</button><button class="btn" id="akCancel">Cancel</button></div>');
 akMode.onchange=()=>{akAssistantWrap.hidden=akMode.value==='raw_model';akModelsWrap.hidden=akMode.value!=='raw_model'};
 akCancel.onclick=closeModal;
 akCreate.onclick=async()=>{try{const mode=akMode.value;const body={name:akName.value,mode,assistantId:mode==='assistant'?(akAssistant.value||null):null,modelAllowlist:mode==='raw_model'?akModels.value.split(',').map(x=>x.trim()).filter(Boolean):[],scopes:['inference'],rateLimitPerMinute:Number(akRate.value||60)};const d=await api('/api/keys',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify(body)});closeModal();prompt('Copy this API key now. It will not be shown again:',d.key);await loadApiKeys()}catch(e){toastMsg(e.message)}};
}
async function revokeApiKey(id){
 if(!confirm('Revoke this API key? Existing integrations using it will stop working.'))return;
 try{await api('/api/keys/'+encodeURIComponent(id),{method:'DELETE'});await loadApiKeys();toastMsg('API key revoked')}catch(e){toastMsg(e.message)}
}
async function loadNotificationPreferences(){
 try{
  const d=await api('/api/notifications/preferences'),p=d.preferences||{};
  notificationPrefsBox.innerHTML='<label class="row"><input type="checkbox" data-notify-kind="handoff" '+(p.handoff!==false?'checked':'')+'> Human handoff alerts</label><label class="row"><input type="checkbox" data-notify-kind="human_approval" '+(p.human_approval!==false?'checked':'')+'> Human approval requests</label><label class="row"><input type="checkbox" data-notify-kind="reminder_failure" '+(p.reminder_failure!==false?'checked':'')+'> Reminder failure alerts</label><label class="row"><input type="checkbox" data-notify-kind="follow_up_action" '+(p.follow_up_action!==false?'checked':'')+'> Follow-up owner Telegram DMs</label><label class="row"><input type="checkbox" data-notify-kind="channel_health" '+(p.channel_health!==false?'checked':'')+'> Channel health alerts</label>'+(APP.role==='owner'||APP.role==='admin'?'<label class="row"><input type="checkbox" data-notify-kind="credit_low" '+(p.credit_low!==false?'checked':'')+'> Low MKredit balance alerts</label>':'');
  notificationPrefsBox.querySelectorAll('[data-notify-kind]').forEach(x=>x.onchange=async()=>{try{await api('/api/notifications/preferences',{method:'PATCH',headers:{'content-type':'application/json'},body:JSON.stringify({[x.dataset.notifyKind]:x.checked})});toastMsg('Alert preference saved')}catch(e){toastMsg(e.message)}});
 }catch(e){notificationPrefsBox.textContent=e.message}
}
async function loadCustomerDomains(){
 try{
  const d=await api('/api/domains');const domains=d.domains||[];
  const activeCustom=domains.find(x=>x.kind==='custom'&&x.status==='active');
  const setup=document.getElementById('domainSetupBox');if(setup)setup.style.display=activeCustom?'none':'grid';
  if(activeCustom){
    customerDomainsBox.innerHTML='<div class="assistant-item"><div class="spread"><div><strong>'+esc(activeCustom.hostname)+'</strong><div class="muted">Custom domain · primary portal</div></div><span class="pill ok">Verified & active</span></div><p class="muted" style="margin-bottom:0">Your branded domain is connected and working. Provider diagnostics may finish later without changing this verified state.</p></div>';
  }else{
    const custom=domains.filter(x=>x.kind==='custom');
    customerDomainsBox.innerHTML=custom.length?custom.map(x=>'<div class="assistant-item"><div class="spread"><div><strong>'+esc(x.hostname)+'</strong><div class="muted">Waiting for DNS / HTTPS verification</div></div><span><span class="pill warn">Pending</span> <button class="btn" data-verify-domain="'+esc(x.hostname)+'">Verify now</button></span></div><p class="muted">Set CNAME <strong>'+esc(x.hostname)+'</strong> → <strong>'+esc(d.cnameTarget)+'</strong>, then verify.</p></div>').join(''):'<div class="muted">Add a custom domain above. Your hosted Assist address remains available as a fallback.</div>';
  }
  customerDomainsBox.querySelectorAll('[data-verify-domain]').forEach(b=>b.onclick=()=>verifyCustomerDomain(b.dataset.verifyDomain));
 }catch(e){customerDomainsBox.textContent=e.message}
}
async function addCustomerDomain(){
 try{
  const input=document.getElementById('customerNewDomain');
  const hostname=(input?.value||'').trim();
  if(!hostname)throw new Error('Enter a custom domain first');
  const x=await api('/api/domains',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({hostname})});
  toastMsg('Domain added. Set CNAME to '+(x.cnameTarget||'mkety-assist.mkety.app'));
  if(input)input.value='';
  await loadCustomerDomains();
 }catch(e){toastMsg(e.message)}
}
async function verifyCustomerDomain(hostname){try{await api('/api/domains/verify',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({hostname})});toastMsg('Domain verification refreshed');await loadCustomerDomains()}catch(e){toastMsg(e.message)}}
async function saveBranding(){try{await api('/api/settings',{method:'PATCH',headers:{'content-type':'application/json'},body:JSON.stringify({brandColor:brandColor.value||null,logoUrl:logoUrl.value||null})});toastMsg('Branding saved');setTimeout(()=>location.reload(),500)}catch(e){toastMsg(e.message)}}
function paymentCurrencyOptions(){
 return '<option>USD</option><option>NGN</option><option>GHS</option><option>KES</option><option>GBP</option><option>EUR</option><option>ZAR</option><option>XAF</option><option>XOF</option><option>UGX</option><option>RWF</option><option>TZS</option><option>MWK</option><option>EGP</option>';
}
function cryptoCurrencyLabel(code){
 const labels={usdtton:'USDT · TON (recommended)',usdttrc20:'USDT · TRON',usdterc20:'USDT · Ethereum',usdtbsc:'USDT · BNB Smart Chain',usdtsol:'USDT · Solana'};
 return labels[String(code||'').toLowerCase()]||String(code||'').toUpperCase();
}
async function loadNowPaymentsCurrencyChoices(select,note){
 try{
  const data=await api('/api/billing/nowpayments/currencies');
  const currencies=Array.isArray(data.currencies)?data.currencies.map(x=>String(x).toLowerCase()):[];
  const preferred=String(data.defaultCurrency||'').toLowerCase();
  const ordered=preferred&&currencies.includes(preferred)?[preferred,...currencies.filter(x=>x!==preferred)]:currencies;
  select.innerHTML=ordered.length?ordered.map(code=>'<option value="'+esc(code)+'">'+esc(cryptoCurrencyLabel(code))+'</option>').join(''):'<option value="">Choose crypto on NOWPayments</option>';
  if(preferred&&ordered.includes(preferred))select.value=preferred;
  note.textContent=ordered.length?'Select any crypto enabled for this NOWPayments account. USDT · TON is selected by default when available.':'Currency list is temporarily unavailable; NOWPayments will show its available crypto choices at checkout.';
 }catch{
  select.innerHTML='<option value="">Choose crypto on NOWPayments</option>';
  note.textContent='Currency list is temporarily unavailable; NOWPayments will show its available crypto choices at checkout.';
 }
}
function launchFlutterwave(data){
 if(data.provider==='nowpayments'&&data.widgetUrl){
  const widgetUrl=String(data.widgetUrl),hostedUrl=String(data.hostedUrl||'');
  openModal('<div class="spread"><h2>Pay with crypto</h2><button class="btn" id="cryptoClose">Close</button></div><p class="muted">Secure NOWPayments checkout. Credits are added automatically only after NOWPayments confirms the payment.</p><iframe src="'+esc(widgetUrl)+'" title="NOWPayments secure cryptocurrency checkout" style="width:100%;height:640px;border:0;border-radius:12px;background:white" allow="clipboard-write; payment" referrerpolicy="strict-origin-when-cross-origin"></iframe>'+(hostedUrl?'<p class="muted">If the secure checkout does not load, <a href="'+esc(hostedUrl)+'" target="_blank" rel="noopener noreferrer">open it in a new tab</a>.</p>':''));
  cryptoClose.onclick=()=>{closeModal();loadCheckouts().catch(()=>{})};
  if(paymentWatchTimer)clearTimeout(paymentWatchTimer);
  const generation=++paymentWatchGeneration,paymentReference=String(data.reference||''),watchStarted=Date.now();
  const poll=async()=>{
   if(generation!==paymentWatchGeneration)return;
   paymentWatchTimer=null;
   if(!paymentReference||Date.now()-watchStarted>=30*60*1000)return;
   try{
    if(!document.hidden){
     const result=await api('/api/billing/checkouts?reference='+encodeURIComponent(paymentReference)),checkout=(result.checkouts||[]).find(x=>x.reference===paymentReference);
     if(generation!==paymentWatchGeneration)return;
     if(checkout?.status==='paid'){
      if(dialog.querySelector('#cryptoClose'))closeModal();
      toastMsg('Payment confirmed. MKredit has been added to your portal.');
      await refresh();
      return;
     }
    }
   }catch{}
   if(generation!==paymentWatchGeneration)return;
   const elapsed=Date.now()-watchStarted;
   if(elapsed>=30*60*1000)return;
   const delay=elapsed<60000?5000:elapsed<300000?15000:30000;
   paymentWatchTimer=setTimeout(poll,Math.min(delay,30*60*1000-elapsed));
  };
  paymentWatchTimer=setTimeout(poll,5000);
  return;
 }
 if(data.checkoutExperience==='inline'&&data.inline){
  if(typeof window.FlutterwaveCheckout!=='function')throw new Error('Flutterwave checkout is still loading. Please try again.');
  const p=data.inline;
  window.FlutterwaveCheckout({
    public_key:p.publicKey,
    tx_ref:p.reference,
    amount:p.amount,
    currency:p.currency,
    redirect_url:'https://mkety-assist.mkety.app'+p.redirectPath,
    payload_hash:p.payloadHash,
    ...(p.paymentOptions?{payment_options:p.paymentOptions}:{}),
    ...(p.bankTransferOptions?{bank_transfer_options:p.bankTransferOptions}:{}),
    customer:{email:p.email,...(p.customerName?{name:p.customerName}:{})},
    meta:p.metadata||{},
    customizations:{title:'Mkety Assist',description:'Secure Mkety Assist payment'},
    onclose:()=>{toastMsg('Checkout closed. No credits are added until Mkety verifies payment.');loadCheckouts().catch(()=>{})},
  });
  return;
 }
 if(data.checkoutUrl){location.assign(data.checkoutUrl);return}
 throw new Error('Payment checkout unavailable');
}
async function paymentMethodOptions(){
 const d=await api('/api/billing/methods');
 const methods=d.methods||[];
 if(!methods.length)throw new Error('No payment method is currently available.');
 const labels={nowpayments:'Crypto · NOWPayments',flutterwave:'Flutterwave',kora:'Kora'};
 return {html:methods.map((m,i)=>'<option value="'+esc(m)+'" '+(m===d.defaultMethod||(!d.defaultMethod&&i===0)?'selected':'')+'>'+esc(labels[m]||m)+'</option>').join(''),defaultMethod:d.defaultMethod||methods[0]};
}
async function payPlan(){
 try{
  const [methods,offer]=await Promise.all([paymentMethodOptions(),api('/api/billing/credit-offer')]);
  const fullRecurring=(Number(offer.recurringAmountMinor||0)/100).toFixed(2);
  const minRecurring=(Number(offer.minimumFundingMinor||offer.recurringAmountMinor||0)/100).toFixed(2);
  const partial=offer.fundingMode==='prepaid_partial';
  openModal('<h2>Fund monthly MKredit</h2>'+
    (partial?'<div class="field"><label>Amount to fund (USD)</label><input class="input" id="planFundingAmount" inputmode="decimal" value="'+esc(fullRecurring)+'"><div class="muted">You can fund from $'+esc(minRecurring)+' up to $'+esc(fullRecurring)+'. Full funding is selected by default.</div></div>':'')+
    '<div class="card" id="planFundingQuote"><span class="muted">Calculating…</span></div>'+
    '<div class="field"><label>Payment method</label><select class="input" id="planMethod">'+methods.html+'</select></div>'+
    '<div class="field" id="planCurrencyWrap"><label>Payment currency</label><select class="input" id="planCurrency">'+paymentCurrencyOptions()+'</select></div>'+
    '<div class="field" id="planCryptoWrap"><label>Crypto / network</label><select class="input" id="planCrypto"><option value="">Loading available crypto…</option></select><small class="muted" id="planCryptoNote">Loading NOWPayments options…</small><small class="muted">The order remains priced in USD. NOWPayments shows the customer-paid fees in its final quote.</small></div>'+
    '<p id="planPayMsg" class="muted">Credits are added only after Mkety verifies the payment.</p><div class="row"><button class="btn primary" id="planPayStart">Fund credits</button><button class="btn" id="planPayCancel">Cancel</button></div>');
  planPayCancel.onclick=closeModal;
  let planCryptoLoaded=false;
  const toggleCurrency=()=>{planCurrencyWrap.style.display=planMethod.value==='flutterwave'?'grid':'none';planCryptoWrap.style.display=planMethod.value==='nowpayments'?'grid':'none';if(planMethod.value==='nowpayments'&&!planCryptoLoaded){planCryptoLoaded=true;loadNowPaymentsCurrencyChoices(planCrypto,planCryptoNote)}};planMethod.onchange=toggleCurrency;toggleCurrency();
  let quoteTimer=null;
  const refreshFundingQuote=async()=>{try{
    const q=await api('/api/billing/funding-quote',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({fundingAmountUsd:partial?planFundingAmount.value:undefined})});
    planFundingQuote.innerHTML='<div class="muted">You fund</div><div class="metric">$'+(Number(q.totalAmountMinor||0)/100).toFixed(2)+'</div><div style="font-size:20px;font-weight:800;margin-top:8px">→ '+esc(q.credits)+' Mkety credits</div>';
    return q;
  }catch(e){planFundingQuote.innerHTML='<span class="muted">'+esc(e.message)+'</span>';return null}};
  if(partial){planFundingAmount.oninput=()=>{if(quoteTimer)clearTimeout(quoteTimer);quoteTimer=setTimeout(refreshFundingQuote,250)}};await refreshFundingQuote();
  planPayStart.onclick=async()=>{try{
    planPayStart.disabled=true;planPayMsg.textContent='Preparing secure checkout…';
    const d=await api('/api/billing/plan/start',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({
      fundingAmountUsd:partial?planFundingAmount.value:undefined,
      paymentMethod:planMethod.value,
      ...(planMethod.value==='flutterwave'?{paymentCurrency:planCurrency.value}:{}),
      ...(planMethod.value==='nowpayments'&&planCrypto.value?{payCurrency:planCrypto.value}:{})
    })});
    planPayMsg.textContent='Opening secure checkout…';launchFlutterwave(d)
  }catch(e){planPayStart.disabled=false;planPayMsg.textContent=e.message}};
 }catch(e){toastMsg(e.message)}
}
async function buyCredits(){
 try{
  const [methods,offer]=await Promise.all([paymentMethodOptions(),api('/api/billing/credit-offer').catch(()=>({recurringAmountMinor:0}))]);
  const suggested=Number(offer.recurringAmountMinor||0)>0?(Number(offer.recurringAmountMinor)/100).toFixed(2):'';
  openModal('<h2>Add MKredit</h2><p class="muted">Type how much you want to add. The normal full monthly funding amount is suggested when available, but you can change it.</p><div class="field"><label>Amount (USD)</label><input class="input" id="topupAmount" inputmode="decimal" placeholder="Enter amount" value="'+esc(suggested)+'"></div><div class="card" id="creditQuote"><span class="muted">Enter an amount to see your credits.</span></div><div class="field"><label>Payment method</label><select class="input" id="topupMethod">'+methods.html+'</select></div><div class="field" id="topupCurrencyWrap"><label>Payment currency</label><select class="input" id="topupCurrency">'+paymentCurrencyOptions()+'</select></div><div class="field" id="topupCryptoWrap"><label>Crypto / network</label><select class="input" id="topupCrypto"><option value="">Loading available crypto…</option></select><small class="muted" id="topupCryptoNote">Loading NOWPayments options…</small><small class="muted">The order remains priced in USD. NOWPayments shows the customer-paid fees in its final quote.</small></div><p id="topupMsg" class="muted">Credits are added only after Mkety verifies the payment.</p><div class="row"><button class="btn primary" id="topupStart">Add MKredit</button><button class="btn" id="topupCancel">Cancel</button></div>');
  topupCancel.onclick=closeModal;
  let topupCryptoLoaded=false;
  const toggleCurrency=()=>{topupCurrencyWrap.style.display=topupMethod.value==='flutterwave'?'grid':'none';topupCryptoWrap.style.display=topupMethod.value==='nowpayments'?'grid':'none';if(topupMethod.value==='nowpayments'&&!topupCryptoLoaded){topupCryptoLoaded=true;loadNowPaymentsCurrencyChoices(topupCrypto,topupCryptoNote)}};topupMethod.onchange=toggleCurrency;toggleCurrency();
  let quoteTimer=null;
  const refreshQuote=async()=>{if(!String(topupAmount.value||'').trim()){creditQuote.innerHTML='<span class="muted">Enter an amount to see your credits.</span>';return null}try{const q=await api('/api/billing/credit-quote',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({amountUsd:topupAmount.value})});creditQuote.innerHTML='<div class="muted">You add</div><div style="font-size:20px;font-weight:800">$'+(Number(q.amountMinor||0)/100).toFixed(2)+' → '+esc(q.credits)+' Mkety credits</div>';return q}catch(e){creditQuote.innerHTML='<span class="muted">'+esc(e.message)+'</span>';return null}};
  topupAmount.oninput=()=>{if(quoteTimer)clearTimeout(quoteTimer);quoteTimer=setTimeout(refreshQuote,250)};await refreshQuote();
  topupStart.onclick=async()=>{try{
    if(!String(topupAmount.value||'').trim())throw new Error('Enter an amount first');
    topupStart.disabled=true;topupMsg.textContent='Preparing secure checkout…';
    const d=await api('/api/billing/topup/start',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({
      amountUsd:topupAmount.value,
      paymentMethod:topupMethod.value,
      ...(topupMethod.value==='flutterwave'?{paymentCurrency:topupCurrency.value}:{}),
      ...(topupMethod.value==='nowpayments'&&topupCrypto.value?{payCurrency:topupCrypto.value}:{})
    })});
    topupMsg.textContent='Opening secure checkout…';launchFlutterwave(d)
  }catch(e){topupStart.disabled=false;topupMsg.textContent=e.message}};
 }catch(e){toastMsg(e.message)}
}
async function verifyCustomerPayment(reference,provider){
 let providerPaymentId='';
 if(provider==='nowpayments'){
  const saved=(state.checkouts||[]).find(x=>x.reference===reference)?.provider_payment_id;
  providerPaymentId=String(saved||'').trim();
  if(!providerPaymentId)providerPaymentId=String(window.prompt('Enter the NOWPayments payment ID from your payment details. Your Assist payment reference is already matched to this checkout.')||'').trim();
  if(!providerPaymentId)return;
 }
 const result=await api('/api/billing/payment/verify',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({reference,providerPaymentId})});
 await loadCheckouts();
 toastMsg(result.status==='paid'?'Payment verified. MKredit has been added.':result.providerStatus==='partially_paid'?'NOWPayments confirms a partial payment. No MKredit has been added; support can review it.':'Payment is still processing. Check again shortly.');
}
async function loadCheckouts(){try{
 const d=await api('/api/billing/checkouts');const list=d.checkouts||[];
 state.checkouts=list;
 if(!checkoutBox)return;
 checkoutBox.innerHTML=list.length?'<table class="table"><thead><tr><th>Funding</th><th>Credits</th><th>Amount</th><th>Status / reference</th><th>Date</th></tr></thead><tbody>'+list.slice(0,10).map(x=>'<tr><td>'+esc(x.purchase_type==='plan'?'Monthly credits':'Added credits')+'</td><td>'+esc(x.credits)+'</td><td>'+esc(x.provider_currency||x.canonical_currency||'USD')+' '+esc(((Number(x.provider_amount_minor||x.canonical_amount_minor||0))/100).toFixed(2))+'</td><td><span class="pill '+(x.status==='paid'?'ok':x.status==='pending'?'warn':'')+'">'+esc(x.status)+'</span><div class="muted">'+esc(x.reference)+'</div>'+(x.provider==='nowpayments'&&x.provider_payment_id?'<div class="muted">NOWPayments ID: '+esc(x.provider_payment_id)+(x.provider_pay_currency?' · '+esc(x.provider_pay_currency.toUpperCase()):'')+'</div>':'')+(x.provider==='nowpayments'&&x.provider_payment_status?'<div class="muted">Provider status: '+esc(x.provider_payment_status)+(x.provider_actual_paid_fiat_minor!=null?' · received value $'+(Number(x.provider_actual_paid_fiat_minor)/100).toFixed(2):'')+'</div>':'')+(x.status==='pending'||x.status==='failed'?'<button class="btn" data-verify-assist-payment="'+esc(x.reference)+'" data-payment-provider="'+esc(x.provider)+'">Verify payment</button>':'')+'</td><td>'+new Date(x.created_at*1000).toLocaleString()+'</td></tr>').join('')+'</tbody></table><p class="muted">If a payment succeeded but remains pending, use Verify payment. A saved NOWPayments payment ID is checked automatically; if one is not available yet, enter the ID shown by NOWPayments.</p>':'No payments yet.';
 checkoutBox.querySelectorAll('[data-verify-assist-payment]').forEach(button=>button.onclick=async()=>{button.disabled=true;try{await verifyCustomerPayment(button.dataset.verifyAssistPayment,button.dataset.paymentProvider)}catch(e){toastMsg(e.message)}finally{button.disabled=false}});
}catch(e){checkoutBox.textContent=e.message}}
async function changePassword(){
 openModal('<h2>Change password</h2><div class="field"><label>Current password</label><input class="input" id="currentPassword" type="password" autocomplete="current-password"></div><div class="field"><label>New password</label><input class="input" id="newPassword" type="password" minlength="12" autocomplete="new-password"></div><p id="passwordMsg" class="muted"></p><div class="row"><button class="btn primary" id="passwordSave">Update password</button><button class="btn" id="passwordCancel">Cancel</button></div>');
 passwordCancel.onclick=closeModal;
 passwordSave.onclick=async()=>{try{passwordSave.disabled=true;await api('/api/auth/password',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({currentPassword:currentPassword.value,newPassword:newPassword.value})});toastMsg('Password updated');closeModal()}catch(e){passwordSave.disabled=false;passwordMsg.textContent=e.message}};
}
async function manageSessions(){
 try{
  const d=await api('/api/auth/sessions');
  const rows=(d.sessions||[]).map(s=>'<tr><td>'+new Date(s.created_at*1000).toLocaleString()+'</td><td>'+new Date(s.last_seen_at*1000).toLocaleString()+'</td><td>'+(s.revoked_at?'Revoked':'Active')+'</td><td>'+(!s.revoked_at?'<button class="btn danger" data-revoke-session="'+esc(s.id)+'">Revoke</button>':'')+'</td></tr>').join('');
  openModal('<h2>Signed-in sessions</h2><div class="card">'+(rows?'<table class="table"><thead><tr><th>Created</th><th>Last seen</th><th>Status</th><th></th></tr></thead><tbody>'+rows+'</tbody></table>':'<div class="empty">No sessions.</div>')+'</div><div class="row" style="margin-top:12px"><button class="btn" id="sessionsClose">Close</button></div>');
  sessionsClose.onclick=closeModal;
  dialog.querySelectorAll('[data-revoke-session]').forEach(b=>b.onclick=async()=>{try{await api('/api/auth/sessions/'+encodeURIComponent(b.dataset.revokeSession),{method:'DELETE'});toastMsg('Session revoked');await manageSessions()}catch(e){toastMsg(e.message)}});
 }catch(e){toastMsg(e.message)}
}
async function linkTelegram(){try{const d=await api('/api/auth/telegram/link/start',{method:'POST'});location.href=d.url}catch(e){toastMsg(e.message)}}
async function resumePaymentReturn(){
 const url=new URL(location.href),reference=url.searchParams.get('payment');
 if(!reference)return;
 url.searchParams.delete('payment');url.searchParams.delete('status');history.replaceState({},'',url.toString());
 await loadCheckouts();
 const checkout=(state.checkouts||[]).find(x=>x.reference===reference);
 if(checkout?.provider==='nowpayments'){
  toastMsg(checkout.status==='paid'?'Payment confirmed. MKredit is available.':'Payment received. NOWPayments is confirming it; use Verify payment in your funding history if it remains pending.');
  return;
 }
 try{
  const result=await api('/api/billing/payment/verify',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({reference})});
  await loadCheckouts();
  toastMsg(result.status==='paid'?'Payment confirmed. MKredit is available.':'Payment is still processing. Your portal is ready; check again shortly.');
 }catch(e){toastMsg('Returned from checkout. Payment status is being confirmed; you can verify it from Funding history if it stays pending.')}
}
refresh().then(resumePaymentReturn).catch(e=>{content.innerHTML='<div class="card"><h2>Could not load console</h2><p class="muted">'+esc(e.message)+'</p></div>'});
</script>
</body></html>`;
}

export function renderOperatorPortal(customers: any[]) {
  const rows = JSON.stringify(customers).replace(/</g, "\\u003c");
  return `<!doctype html>
<html>
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>Mkety Assist Operator</title>
<style>
:root{color-scheme:dark;--bg:#090a0f;--p:#12141c;--l:#292d3c;--m:#969bad;--b:#7c5cff}
*{box-sizing:border-box}body{margin:0;background:var(--bg);color:#f7f7fb;font:14px/1.45 system-ui}
.wrap{max-width:1320px;margin:auto;padding:28px}.top{display:flex;justify-content:space-between;align-items:center;gap:12px;margin-bottom:20px}
.card{background:var(--p);border:1px solid var(--l);border-radius:14px;padding:18px}.grid{display:grid;grid-template-columns:repeat(4,1fr);gap:14px}
.two{display:grid;grid-template-columns:1fr 1fr;gap:14px}.metric{font-size:24px;font-weight:800}.muted{color:var(--m)}
.btn,.input{border:1px solid var(--l);background:#191c27;color:#fff;border-radius:9px;padding:9px 11px}.btn{cursor:pointer}.primary{background:var(--b);border-color:transparent}.danger{color:#ff9aab}
.table{width:100%;border-collapse:collapse}.table th,.table td{text-align:left;padding:10px;border-bottom:1px solid var(--l);vertical-align:top}.table th{font-size:11px;color:var(--m);text-transform:uppercase}#attemptsBox,#creditActivityBox{max-width:100%;overflow-x:auto}.activity-filter{min-width:150px;flex:1}
.field{display:grid;gap:5px;margin:10px 0}.row{display:flex;gap:10px;align-items:center;flex-wrap:wrap}.modal{position:fixed;inset:0;background:#0009;display:none;place-items:center;z-index:20}
.modal.open{display:grid}.dialog{width:min(760px,94vw);max-height:90vh;overflow:auto;background:var(--p);border:1px solid var(--l);border-radius:14px;padding:20px}
.pill{display:inline-flex;border:1px solid var(--l);border-radius:99px;padding:3px 8px;font-size:11px}.ok{color:#64d5a4}.warn{color:#ffc66f}
@media(max-width:820px){.grid,.two{grid-template-columns:1fr}.wrap{padding:18px}}
</style>
</head>
<body>
<main class="wrap">
  <div class="top"><div><h1 style="margin:0">Mkety Assist Operator</h1><p class="muted">Internal customer, commercial, domain, model and operations control.</p></div><div class="row"><button class="btn primary" id="newCustomer">New customer</button><button class="btn" id="opsLogout">Sign out</button></div></div>
  <div class="grid" id="metrics"></div>
  <div class="row" style="margin:14px 0"><a class="btn" href="#customerSection">Customers</a><a class="btn" href="#creditActivity">Credits &amp; charges</a><a class="btn" href="#modelsSection">Models &amp; rates</a><a class="btn" href="#providersSection">Providers</a><a class="btn" href="#operationsSection">Operations</a></div>

  <div class="card" id="customerSection" style="margin-top:16px">
    <div class="top" style="margin:0 0 10px"><h2 style="margin:0">Customers</h2><button class="btn" id="refreshCustomers">Refresh</button></div>
    <table class="table"><thead><tr><th>Customer</th><th>Portal</th><th>Credits</th><th>Status</th><th></th></tr></thead><tbody id="rows"></tbody></table>
  </div>

  <section class="card" id="creditActivity" style="margin-top:16px">
    <div class="top" style="margin:0 0 10px"><div><h2 style="margin:0">Credits &amp; charges</h2><p class="muted" style="margin:4px 0 0">Balance movements, payment attempts and settled AI usage, with customer and workload detail.</p></div><button class="btn" id="refreshCreditActivity">Refresh</button></div>
    <div class="row" style="margin:12px 0">
      <label class="field activity-filter">Customer<select class="input" id="activityCustomer"><option value="all">All customers</option></select></label>
      <label class="field activity-filter">Transaction<select class="input" id="activityType"><option value="all">All activity</option><option value="usage">AI usage charges</option><option value="credits">Credit movements</option><option value="payments">Payments / funding</option></select></label>
      <label class="field activity-filter">From<input class="input" id="activityFrom" type="date"></label>
      <label class="field activity-filter">To<input class="input" id="activityTo" type="date"></label>
    </div>
    <div class="grid" id="creditSummary"></div>
    <p class="muted">AI usage shows settled customer MKredit charges. Credit holds and returned unused credits are shown separately in the balance ledger. Provider costs are internal estimates, not provider invoices. Pending or failed payments do not grant credits.</p>
    <div id="creditActivityBox" class="muted">Loading credit activity…</div>
    <div class="row" style="margin-top:12px"><button class="btn" id="loadOlderActivity" disabled>Load older activity</button><span class="muted" id="activityPageStatus"></span></div>
  </section>

  <div class="card" id="modelsSection" style="margin-top:16px">
    <div class="top" style="margin:0 0 10px"><h2 style="margin:0">Models & Rates</h2><button class="btn" id="refreshModels">Refresh</button></div><div id="modelsBox" class="muted">Authenticate to load models.</div>
  </div>

  <div class="card" id="providersSection" style="margin-top:16px">
    <div class="top" style="margin:0 0 10px"><h2 style="margin:0">Providers</h2><div><button class="btn" id="refreshProviders">Refresh</button> <button class="btn primary" id="newProvider">Add</button></div></div><div id="providersBox" class="muted">Authenticate to load providers.</div>
  </div>

  <div class="card" id="inferenceSection" style="margin-top:16px">
    <div class="top" style="margin:0 0 10px"><h2 style="margin:0">Uncertain inference attempts</h2><div><select class="input" id="attemptCustomer" aria-label="Customer for inference attempts"></select> <button class="btn" id="refreshAttempts">Refresh</button></div></div>
    <p class="muted">Ops-only review. Pending credits remain reserved until an evidenced decision is recorded. Repairs never run a new inference request.</p><div id="attemptsBox" class="muted">Authenticate to load attempts.</div><button class="btn" id="nextAttempts" hidden>Next page</button>
  </div>

  <div class="card" style="margin-top:16px"><div class="top" style="margin:0 0 10px"><h2 style="margin:0">Ops goodwill credit returns</h2><button class="btn" id="refreshDispositions">Refresh</button></div><div id="dispositionsBox" class="muted">Authenticate to load disposition history.</div></div>

  <div class="card" id="operationsSection" style="margin-top:16px">
    <div class="top" style="margin:0 0 10px"><h2 style="margin:0">Operations</h2><button class="btn" id="refreshOps">Refresh</button></div>
    <div id="healthBox" class="muted">Authenticate to load health.</div><h3>Recent audit</h3><div id="auditBox" class="muted">—</div>
  </div>
</main>
<div class="modal" id="modal"><div class="dialog" id="dialog"></div></div>
<script>
const moveRouteTarget = ${moveRouteTarget.toString()};
let data=${rows};
let providerData=[];
let creditActivityItems=[];
let creditActivityNextOffset=null;
let creditActivityRequestId=0;
const byId=id=>document.getElementById(id);
const modal=byId('modal'),dialog=byId('dialog'),metrics=byId('metrics'),rows=byId('rows'),
  providersBox=byId('providersBox'),modelsBox=byId('modelsBox'),healthBox=byId('healthBox'),auditBox=byId('auditBox'),
  attemptsBox=byId('attemptsBox'),attemptCustomer=byId('attemptCustomer'),refreshAttempts=byId('refreshAttempts'),nextAttempts=byId('nextAttempts'),dispositionsBox=byId('dispositionsBox'),refreshDispositions=byId('refreshDispositions'),
  activityCustomer=byId('activityCustomer'),activityType=byId('activityType'),activityFrom=byId('activityFrom'),activityTo=byId('activityTo'),
  creditSummary=byId('creditSummary'),creditActivityBox=byId('creditActivityBox'),refreshCreditActivity=byId('refreshCreditActivity'),
  loadOlderActivity=byId('loadOlderActivity'),activityPageStatus=byId('activityPageStatus'),
  newCustomer=byId('newCustomer'),opsLogout=byId('opsLogout'),refreshCustomers=byId('refreshCustomers'),
  refreshModels=byId('refreshModels'),refreshProviders=byId('refreshProviders'),newProvider=byId('newProvider'),refreshOps=byId('refreshOps');
const esc=s=>String(s??'').replace(/[&<>"']/g,m=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#039;'}[m]));
async function api(path,opt={}){opt.headers={'content-type':'application/json',...(opt.headers||{})};const r=await fetch(path,opt);let j={};try{j=await r.json()}catch{}if(!r.ok)throw new Error(j.error||('HTTP '+r.status));return j}
function toastOps(message){alert(message)}
function openModal(h){dialog.innerHTML=h;modal.classList.add('open')}
function closeModal(){modal.classList.remove('open');dialog.innerHTML=''}
modal.onclick=e=>{if(e.target===modal)closeModal()}
function renderCustomers(){
  if(activityCustomer){const selected=activityCustomer.value||'all';activityCustomer.innerHTML='<option value="all">All customers</option>'+data.map(c=>'<option value="'+esc(c.id)+'">'+esc(c.name)+' · '+esc(c.slug)+'</option>').join('');activityCustomer.value=data.some(c=>c.id===selected)?selected:'all'}
  metrics.innerHTML=[
    ['Customers',data.length],['Active',data.filter(x=>x.status==='active').length],
    ['Total credits',data.reduce((n,x)=>n+Number(x.balance||0),0)],['Product','Lite / Telegram-first']
  ].map(([a,b])=>'<div class="card"><div class="muted">'+esc(a)+'</div><div class="metric">'+esc(b)+'</div></div>').join('');
  rows.innerHTML=data.length?data.map(c=>'<tr><td><strong>'+esc(c.name)+'</strong><div class="muted">'+esc(c.slug)+'</div></td><td>'+esc(c.primary_hostname||'')+'</td><td>'+esc(c.balance??0)+'</td><td>'+esc(c.status)+'</td><td><button class="btn" data-customer="'+c.id+'">Manage</button></td></tr>').join(''):'<tr><td colspan="5" class="muted">No customers.</td></tr>';
  document.querySelectorAll('[data-customer]').forEach(b=>b.onclick=()=>manageCustomer(b.dataset.customer));
}
async function loadCustomers(){const x=await api('/api/ops/customers');data=x.customers||[];renderCustomers();await Promise.all([loadAttempts(),loadCreditActivity(false)])}
function formatMkredit(value){const n=Number(value||0);return (n<0?'−':'')+Math.abs(n).toLocaleString(undefined,{maximumFractionDigits:4})}
function activityDescription(item){
  if(item.record_type==='usage')return 'Settled AI usage charge';
  if(item.record_type==='payment')return (item.purchase_type==='plan'?'Plan funding':'Top-up')+' · '+String(item.payment_status||'unknown');
  const labels={inference_reserve:'Temporary credit hold',inference_release:'Credit hold released',inference_settlement_refund:'Unused hold returned',operator_adjustment:'Operator adjustment',analytics_allowance_purchase:'Analytics allowance purchase'};
  return labels[item.event_type]||String(item.event_type||'Credit movement').replaceAll('_',' ');
}
function activityDetails(item){
  if(item.record_type==='usage'){
    const workload=item.workload_type==='api_key'?'API key '+(item.workload_id||''):(item.assistant_name||item.assistant_id||'Assistant');
    const model=[item.model_alias,item.provider,item.provider_model].filter(Boolean).join(' · ');
    const units=[item.input_units!=null?Number(item.input_units).toLocaleString()+' input':'' ,item.output_units!=null?Number(item.output_units).toLocaleString()+' output':'',item.reasoning_units?Number(item.reasoning_units).toLocaleString()+' reasoning':''].filter(Boolean).join(' / ');
    const effort=item.requested_reasoning_mode&&item.requested_reasoning_mode!=='standard'?' · requested '+item.requested_reasoning_mode+' / applied '+(item.applied_reasoning_mode||'standard'):'';
    const cost=Number(item.provider_cost_usd||0)>0?' · provider cost estimate $'+Number(item.provider_cost_usd).toFixed(6):'';
    return '<div>'+esc(workload)+'</div><div class="muted">'+esc(model||'Model unavailable')+' · '+esc(units||'usage detail unavailable')+esc(effort)+esc(cost)+'</div>';
  }
  if(item.record_type==='payment'){
    const amount=item.payment_amount_usd==null?'amount unavailable':'$'+Number(item.payment_amount_usd).toFixed(2)+' '+(item.payment_currency||'USD');
    const grant=item.payment_status==='paid'?formatMkredit(item.amount)+' MKredit granted':formatMkredit(item.amount)+(item.payment_status==='pending'?' MKredit if payment completes':' MKredit not granted');
    const providerEvidence=item.payment_provider==='nowpayments'?'<div class="muted">NOWPayments: '+esc(item.provider_payment_status||'awaiting provider update')+(item.provider_pay_currency?' · '+esc(item.provider_pay_currency.toUpperCase()):'')+(item.provider_payment_id?' · ID '+esc(item.provider_payment_id):'')+(item.provider_actual_paid_fiat_minor!=null?' · paid value $'+(Number(item.provider_actual_paid_fiat_minor)/100).toFixed(2):'')+'</div>':'';
    return '<div>'+esc(item.payment_provider||'Payment provider')+' · '+esc(amount)+'</div><div class="muted">'+esc(grant)+'</div>'+providerEvidence;
  }
  let reason='';try{const meta=JSON.parse(item.metadata_json||'{}');reason=String(meta.reason||'')}catch{}
  const workload=item.workload_type==='api_key'?'API key '+(item.workload_id||''):'';
  return '<div>'+esc(item.assistant_name||item.assistant_id||workload||'Account-level movement')+'</div><div class="muted">'+esc(reason||workload||item.reference_id||'No additional reason recorded')+'</div>';
}
function renderCreditActivity(){
  if(!creditActivityBox)return;
  const summaries=window.creditActivitySummary||{};
  creditSummary.innerHTML=[['Customers',summaries.customerCount||0],['Available MKredit',formatMkredit(summaries.balance)],['Granted lifetime',formatMkredit(summaries.lifetimeGranted)],['Consumed lifetime',formatMkredit(summaries.lifetimeConsumed)]].map(([label,value])=>'<div class="card"><div class="muted">'+esc(label)+'</div><div class="metric">'+esc(value)+'</div></div>').join('');
  creditActivityBox.innerHTML=creditActivityItems.length?'<table class="table"><thead><tr><th>When</th><th>Customer</th><th>Transaction</th><th>For / how</th><th>MKredit</th><th>Balance after</th><th>Ops</th></tr></thead><tbody>'+creditActivityItems.map(item=>{
    const amount=item.record_type==='payment'&&item.payment_status!=='paid'?'—':formatMkredit(item.amount);
    const partialEligible=item.payment_provider==='nowpayments'&&String(item.provider_payment_status)==='partially_paid'&&Number(item.provider_actual_paid_fiat_minor)>=Number(item.payment_amount_minor);
    const opsActions=item.record_type==='payment'&&['pending','failed'].includes(String(item.payment_status))?'<div class="row"><button class="btn" data-ops-verify-payment="'+esc(item.reference_id)+'" data-payment-provider="'+esc(item.payment_provider)+'" data-provider-payment-id="'+esc(item.provider_payment_id||'')+'">Verify</button>'+(partialEligible?'<button class="btn" data-ops-approve-partial="'+esc(item.reference_id)+'" data-provider-payment-id="'+esc(item.provider_payment_id||'')+'" data-payment-amount="'+esc((Number(item.payment_amount_minor)/100).toFixed(2))+'" data-paid-amount="'+esc((Number(item.provider_actual_paid_fiat_minor)/100).toFixed(2))+'">Approve verified partial</button>':'')+'</div>':'—';
    return '<tr><td>'+new Date(Number(item.created_at)*1000).toLocaleString()+'</td><td><strong>'+esc(item.customer_name||item.customer_id)+'</strong><div class="muted">'+esc(item.customer_id)+'</div></td><td>'+esc(activityDescription(item))+'<div class="muted">'+esc(item.reference_id||item.id)+'</div></td><td>'+activityDetails(item)+'</td><td>'+esc(amount)+(item.record_type==='payment'&&item.payment_status!=='paid'?'<div class="muted">No credit applied</div>':'')+'</td><td>'+esc(item.balance_after==null?'—':formatMkredit(item.balance_after))+'</td><td>'+opsActions+'</td></tr>';
  }).join('')+'</tbody></table>':'<div class="card">No matching credit activity.</div>';
  creditActivityBox.querySelectorAll('[data-ops-verify-payment]').forEach(button=>button.onclick=()=>verifyOpsPayment(button.dataset.opsVerifyPayment,button.dataset.paymentProvider,button.dataset.providerPaymentId));
  creditActivityBox.querySelectorAll('[data-ops-approve-partial]').forEach(button=>button.onclick=()=>approveOpsPartial(button.dataset.opsApprovePartial,button.dataset.providerPaymentId,button.dataset.paymentAmount,button.dataset.paidAmount));
  loadOlderActivity.disabled=creditActivityNextOffset==null;
  activityPageStatus.textContent=creditActivityItems.length?creditActivityItems.length+' records shown'+(creditActivityNextOffset!=null?' · more available':''):' ';
}
async function verifyOpsPayment(reference,provider,savedPaymentId=''){
 let providerPaymentId=String(savedPaymentId||'');
 if(provider==='nowpayments'){
  providerPaymentId=providerPaymentId||String(window.prompt('Enter the NOWPayments payment ID from its transaction record.')||'').trim();
  if(!providerPaymentId)return;
 }
 try{
  const result=await api('/api/ops/payment/verify',{method:'POST',body:JSON.stringify({reference,providerPaymentId})});
  toastOps(result.status==='paid'?'Provider confirmed the payment; the Assist ledger has granted it once.':result.providerStatus==='partially_paid'?'NOWPayments confirms a partial payment. No credit was added; review the verified amount before approving.':'Provider still reports processing. No credit was added.');
  await loadCreditActivity(false);
 }catch(e){toastOps(e.message)}
}
async function approveOpsPartial(reference,savedPaymentId,orderAmount,paidAmount){
 let providerPaymentId=String(savedPaymentId||'').trim();
 if(!providerPaymentId)providerPaymentId=String(window.prompt('Enter the NOWPayments payment ID from its transaction record.')||'').trim();
 if(!providerPaymentId)return;
 if(!window.confirm('NOWPayments will be checked again. If it still confirms a partially paid amount of $'+paidAmount+' or more against the $'+orderAmount+' Assist order, this will grant its stored MKredit exactly once. Continue?'))return;
 try{
  const result=await api('/api/ops/payment/approve-partial',{method:'POST',body:JSON.stringify({reference,providerPaymentId})});
  toastOps(result.partialApproval?'Provider-verified partial payment approved; MKredit was granted once.':'Payment was not approved.');
  await loadCreditActivity(false);
 }catch(e){toastOps(e.message)}
}
async function loadCreditActivity(append=false){
  const requestId=++creditActivityRequestId;
  try{
    const params=new URLSearchParams({customerId:activityCustomer.value||'all',type:activityType.value||'all',limit:'50',offset:String(append?(creditActivityNextOffset||0):0)});
    const from=activityFrom.value?Math.floor(Date.parse(activityFrom.value+'T00:00:00Z')/1000):null;
    const to=activityTo.value?Math.floor(Date.parse(activityTo.value+'T00:00:00Z')/1000)+86400:null;
    if(from!==null)params.set('from',String(from));if(to!==null)params.set('to',String(to));
    refreshCreditActivity.disabled=true;loadOlderActivity.disabled=true;const result=await api('/api/ops/credit-activity?'+params.toString());
    if(requestId!==creditActivityRequestId)return;
    window.creditActivitySummary=result.summary||{};
    creditActivityItems=append?creditActivityItems.concat(result.activities||[]):(result.activities||[]);
    creditActivityNextOffset=result.hasMore?result.nextOffset:null;renderCreditActivity();
  }catch(e){if(requestId===creditActivityRequestId)creditActivityBox.textContent=e.message}
  finally{if(requestId===creditActivityRequestId){refreshCreditActivity.disabled=false;loadOlderActivity.disabled=creditActivityNextOffset==null}}
}
async function loadProviders(){
  try{
    const x=await api('/api/ops/providers');providerData=x.providers||[];
    const builtIns='<div class="two" style="margin-bottom:12px"><div class="card"><strong>Mkety Hosted / Workers AI</strong><div class="muted">Built-in · uses the Assist Worker AI binding · no provider key required</div></div><div class="card"><strong>Mkety Managed</strong><div class="muted">Built-in managed route · no customer-visible provider credentials</div></div></div>';
    providersBox.innerHTML=builtIns+(providerData.length?'<table class="table"><thead><tr><th>Name</th><th>Provider / model</th><th>Owner</th><th>Validation</th><th></th></tr></thead><tbody>'+providerData.map(p=>'<tr><td>'+esc(p.name)+'</td><td>'+esc(p.provider)+'<div class="muted">'+esc(p.default_model||'model not set')+' · '+esc(p.endpoint_url||'default')+'</div></td><td>'+esc(p.ownership||'mkety')+(p.customer_id?'<div class="muted">'+esc((data.find(c=>c.id===p.customer_id)||{}).name||p.customer_id)+'</div>':'')+'</td><td><span class="pill '+(p.status==='active'&&p.validated_at?'ok':'warn')+'">'+esc(p.status)+'</span><div class="muted">'+(p.validated_at?'tested '+new Date(p.validated_at*1000).toLocaleString():esc(p.validation_error||'test required'))+'</div></td><td><button class="btn" data-provider-test="'+p.id+'">'+(p.status==='active'?'Retest':'Test & enable')+'</button> '+(p.status==='active'?'<button class="btn danger" data-provider-disable="'+p.id+'">Disable</button> ':'')+'<button class="btn" data-provider-edit="'+p.id+'">Manage</button></td></tr>').join('')+'</tbody></table>':'<p class="muted">No external provider credentials configured.</p>');
    document.querySelectorAll('[data-provider-edit]').forEach(b=>b.onclick=()=>editProvider(providerData.find(p=>p.id===b.dataset.providerEdit)));
    document.querySelectorAll('[data-provider-test]').forEach(b=>b.onclick=()=>testProvider(b.dataset.providerTest));
    document.querySelectorAll('[data-provider-disable]').forEach(b=>b.onclick=()=>disableProvider(b.dataset.providerDisable));
  }catch(e){providersBox.textContent=e.message}
}
async function disableProvider(id){
  try{await api('/api/ops/providers/'+encodeURIComponent(id),{method:'PATCH',body:JSON.stringify({enabled:false})});toastOps('Provider disabled');await loadProviders();await loadModels()}
  catch(e){alert(e.message)}
}
async function testProvider(id){
  try{
    const x=await api('/api/ops/providers/'+encodeURIComponent(id)+'/test',{method:'POST'});
    toastOps(x.ok?'Provider real inference passed':(x.billingBlocked?'Credentials accepted; provider billing/credits are blocking inference':'Provider real inference failed'));
    await loadProviders();
  }catch(e){alert(e.message);await loadProviders()}
}
function providerExtraUi(provider,prefix,value){
  let extra={};try{extra=JSON.parse(value||'{}')}catch{}
  if(provider==='vertex')return '<div class="field"><label>Vertex service-account JSON (encrypted)</label><textarea class="input" id="'+prefix+'CredentialJson" rows="7" placeholder="Paste the complete Google service-account JSON here"></textarea></div><div class="field"><label>Vertex location</label><input class="input" id="'+prefix+'Location" value="'+esc(extra.location||'global')+'"></div>';
  if(provider==='bedrock')return '<div class="field"><label>Bedrock credentials JSON (encrypted)</label><textarea class="input" id="'+prefix+'CredentialJson" rows="6" placeholder="{&quot;accessKeyId&quot;:&quot;...&quot;,&quot;secretAccessKey&quot;:&quot;...&quot;,&quot;region&quot;:&quot;us-east-1&quot;}"></textarea></div><div class="field"><label>AWS region</label><input class="input" id="'+prefix+'Region" value="'+esc(extra.region||'us-east-1')+'"></div>';
  if(provider==='cloudflare-ai')return '<div class="field"><label>Cloudflare account ID</label><input class="input" id="'+prefix+'AccountId" value="'+esc(extra.accountId||'')+'"></div>';
  if(provider==='azure-openai')return '<div class="field"><label>API version (optional)</label><input class="input" id="'+prefix+'ApiVersion" value="'+esc(extra.apiVersion||'2024-10-21')+'"></div>';
  return '';
}
function readProviderExtra(provider,prefix){
  if(provider==='vertex'){const el=byId(prefix+'Location');return {location:(el&&el.value.trim())||'global'}}
  if(provider==='bedrock'){const el=byId(prefix+'Region');return {region:(el&&el.value.trim())||'us-east-1'}}
  if(provider==='cloudflare-ai'){const el=byId(prefix+'AccountId');return {accountId:(el&&el.value.trim())||''}}
  if(provider==='azure-openai'){const el=byId(prefix+'ApiVersion');return el&&el.value.trim()?{apiVersion:el.value.trim()}:{}}
  return {};
}
function readStructuredCredential(provider,prefix){
  if(provider!=='vertex'&&provider!=='bedrock')return undefined;
  const el=byId(prefix+'CredentialJson');
  return el&&el.value.trim()?el.value.trim():undefined;
}
function editProvider(p){
  const structured=p.provider==='vertex'||p.provider==='bedrock';
  openModal('<h2>Manage provider</h2><p class="muted">Saved secrets are never shown. Save disables the connection until a real provider inference test passes again.</p><div class="two"><div class="field"><label>Name</label><input class="input" id="epName" value="'+esc(p.name)+'"></div><div class="field"><label>Provider</label><input class="input" value="'+esc(p.provider)+'" disabled></div></div><div class="field"><label>Ownership</label><input class="input" value="'+esc(p.ownership||'mkety')+(p.customer_id?' · '+esc((data.find(c=>c.id===p.customer_id)||{}).name||p.customer_id):'')+'" disabled></div><div class="field"><label>Endpoint URL</label><input class="input" id="epEndpoint" value="'+esc(p.endpoint_url||'')+'" placeholder="'+(p.provider==='azure-foundry'?'https://resource.services.ai.azure.com/api/projects/project':'https://...')+'"></div><div class="field"><label>Model / deployment</label><input class="input" id="epModel" value="'+esc(p.default_model||'')+'" placeholder="'+(p.provider==='azure-foundry'?'gpt-5.6-sol-1':'model id')+'"></div>'+(structured?'':'<div class="field"><label>Replace API key / secret</label><input class="input" id="epKey" type="password" autocomplete="off" placeholder="Leave blank to keep current secret"></div>')+'<div id="epProviderExtra">'+providerExtraUi(p.provider,'ep',p.extra_json||'{}')+'</div><div class="row"><button class="btn primary" id="epSave">Save & require retest</button><button class="btn" id="epTest">Run real test now</button><button class="btn" id="epClose">Close</button></div>');
  const epName=byId('epName'),epEndpoint=byId('epEndpoint'),epModel=byId('epModel'),epKey=byId('epKey'),epSave=byId('epSave'),epTest=byId('epTest'),epClose=byId('epClose');
  epClose.onclick=closeModal;
  epSave.onclick=async()=>{try{
    const extra=readProviderExtra(p.provider,'ep'),credentialJson=readStructuredCredential(p.provider,'ep');
    await api('/api/ops/providers/'+encodeURIComponent(p.id),{method:'PATCH',body:JSON.stringify({name:epName.value,endpointUrl:epEndpoint.value||null,model:epModel?epModel.value:null,apiKey:epKey?epKey.value||undefined:undefined,credentialJson,extra})});
    closeModal();await loadProviders();alert('Saved. Run the real provider test before using it in a route.');
  }catch(e){alert(e.message)}};
  epTest.onclick=async()=>{closeModal();await testProvider(p.id)};
}
function providerOptions(selected,provider,customerId){
  const available=providerData.filter(p=>(!provider||p.provider===provider)&&p.status==='active'&&p.validated_at&&((p.ownership||'mkety')==='mkety'||(customerId&&p.customer_id===customerId)));
  return '<option value="">Built-in / no connection</option>'+available.map(p=>'<option value="'+p.id+'" '+(p.id===selected?'selected':'')+'>'+esc(p.name)+(p.default_model?' · '+esc(p.default_model):'')+(p.ownership==='customer'?' · customer BYOK':'')+'</option>').join('');
}
function addProvider(){
  const customers='<option value="">Select customer</option>'+data.map(c=>'<option value="'+c.id+'">'+esc(c.name)+'</option>').join('');
  openModal('<h2>Add provider connection</h2><p class="muted">Azure Foundry uses Model + Endpoint + API Key. Vertex and Bedrock accept their complete credential JSON, which is encrypted before storage. Save immediately runs a real provider inference test.</p><div class="two"><div class="field"><label>Name</label><input class="input" id="prName" placeholder="Managed provider"></div><div class="field"><label>Provider</label><select class="input" id="prType"><option>openai</option><option>anthropic</option><option>gemini</option><option>vertex</option><option>cloudflare-ai</option><option>bedrock</option><option>azure-openai</option><option>azure-foundry</option><option>openai-compatible</option></select></div><div class="field"><label>Ownership</label><select class="input" id="prOwnership"><option value="mkety">Mkety managed</option><option value="customer">Customer BYOK</option></select></div><div class="field"><label>Customer (BYOK only)</label><select class="input" id="prCustomer" disabled>'+customers+'</select></div></div><div class="field"><label>Endpoint URL</label><input class="input" id="prEndpoint" placeholder="https://..."></div><div class="field"><label>Model / deployment</label><input class="input" id="prModel" placeholder="gpt-5.6-sol-1"></div><div class="field" id="prKeyWrap"><label>API key / secret</label><input class="input" id="prKey" type="password" autocomplete="off"></div><div id="prProviderExtra"></div><button class="btn primary" id="prSave">Save & run real test</button>');
  const prName=byId('prName'),prType=byId('prType'),prOwnership=byId('prOwnership'),prCustomer=byId('prCustomer'),prEndpoint=byId('prEndpoint'),prModel=byId('prModel'),prKey=byId('prKey'),prKeyWrap=byId('prKeyWrap'),prProviderExtra=byId('prProviderExtra'),prSave=byId('prSave');
  const refresh=()=>{
    prCustomer.disabled=prOwnership.value!=='customer';
    if(prKeyWrap)prKeyWrap.hidden=prType.value==='vertex'||prType.value==='bedrock';
    if(prProviderExtra)prProviderExtra.innerHTML=providerExtraUi(prType.value,'pr','{}');
    if(prType.value==='azure-foundry'){prEndpoint.placeholder='https://resource.services.ai.azure.com/api/projects/project';if(prModel)prModel.placeholder='gpt-5.6-sol-1'}
    else{prEndpoint.placeholder='https://...';if(prModel)prModel.placeholder='model id'}
  };
  prOwnership.onchange=refresh;prType.onchange=refresh;refresh();
  prSave.onclick=async()=>{try{
    const extra=readProviderExtra(prType.value,'pr'),credentialJson=readStructuredCredential(prType.value,'pr');
    const made=await api('/api/ops/providers',{method:'POST',body:JSON.stringify({name:prName.value,provider:prType.value,endpointUrl:prEndpoint.value||null,model:prModel?prModel.value:null,apiKey:prKeyWrap&&prKeyWrap.hidden?undefined:prKey.value,credentialJson,extra,ownership:prOwnership.value,customerId:prOwnership.value==='customer'?prCustomer.value:null})});
    closeModal();await testProvider(made.id);await loadModels();
  }catch(e){alert(e.message)}};
}
async function loadModels(){
  try{
    const x=await api('/api/ops/models');const models=x.models||[];
    modelsBox.innerHTML='<p class="muted">To reorder provider priority, select Edit for a model alias. Use Move up or Move down, review the proposed order, then publish it.</p>'+(models.length?'<table class="table"><thead><tr><th>Alias / readiness</th><th>Route</th><th>Token customer rate (MKredit / 1M)</th><th>Media customer rate</th><th>Provider cost (internal µUSD)</th><th>Route control</th></tr></thead><tbody>'+models.map(m=>{const r=m.route_readiness||{},paused=m.status!=='active',targets=Array.isArray(m.targets)?m.targets:[],effective=!paused&&targets.find(t=>Number(t.enabled??1)===1&&t.validated===true&&t.priced===true&&t.supported!==false),primary=effective||targets.find(t=>Number(t.enabled??1)===1)||targets[0]||m,pcIn=Number(primary.provider_input_cost_micros_per_million??m.provider_input_cost_micros_per_million??0),pcOut=Number(primary.provider_output_cost_micros_per_million??m.provider_output_cost_micros_per_million??0),pcVoice=Number(primary.provider_audio_cost_micros_per_minute??m.provider_audio_cost_micros_per_minute??0),pcImage=Number(primary.provider_image_cost_micros??m.provider_image_cost_micros??0);return '<tr><td><strong>'+esc(m.alias)+'</strong><div class="muted">'+esc(r.state||'unknown')+' · '+esc(r.eligibleTargetCount??0)+' eligible of '+esc(r.targetCount??0)+' · reasoning: '+esc((r.reasoningCapabilities||['standard']).join(', '))+'</div></td><td>'+(!effective?'<div class="muted">No effective target · showing first configured</div>':'<div class="muted">Effective target</div>')+esc(primary.provider||m.provider)+'<div class="muted">'+esc(primary.provider_model||m.provider_model)+'</div></td><td>'+esc(primary.input_credits_per_million??m.input_credits_per_million??0)+' input / '+esc(primary.output_credits_per_million??m.output_credits_per_million??0)+' output</td><td>Voice: '+esc(primary.audio_credits_per_minute??m.audio_credits_per_minute??0)+' MKredit / minute<br>Image: '+esc(primary.image_credits??m.image_credits??0)+(Number(primary.image_credits??m.image_credits??0)>0?' MKredit / image':m.alias==='mkety-media-vision'?' MKredit / image · image tokens billed at input rate':' MKredit / image')+'</td><td>'+esc(pcIn>0?pcIn:'N/A')+' / '+esc(pcOut>0?pcOut:'N/A')+' per 1M<br>Voice: '+esc(pcVoice>0?pcVoice:'N/A')+' µUSD / minute · Image: '+esc(pcImage>0?pcImage:'N/A')+' µUSD / image'+((pcIn<=0||pcOut<=0||pcVoice<=0||pcImage<=0)?'<br>N/A means provider pricing is unavailable; the customer minimum applies.':'')+(String(primary.provider_pricing_source||'').includes('public_offer')?'<br>'+esc(primary.provider_pricing_source)+' · '+esc(primary.provider_pricing_tier)+' · verified '+esc(primary.provider_pricing_verified_at):'')+'</td><td><button class="btn" data-route-status="'+encodeURIComponent(m.alias)+'" data-next-status="'+(paused?'active':'paused')+'">'+(paused?'Resume alias':'Pause alias')+'</button> <button class="btn" data-model="'+encodeURIComponent(m.alias)+'">Edit</button></td></tr>'}).join('')+'</tbody></table>':'No model routes.');
    document.querySelectorAll('[data-model]').forEach(b=>b.onclick=()=>editModel(decodeURIComponent(b.dataset.model),models.find(m=>m.alias===decodeURIComponent(b.dataset.model))));
    document.querySelectorAll('[data-route-status]').forEach(b=>b.onclick=async()=>{try{await api('/api/ops/models/'+decodeURIComponent(b.dataset.routeStatus),{method:'PATCH',body:JSON.stringify({status:b.dataset.nextStatus})});await loadModels()}catch(e){alert(e.message)}});
    const media=x.media_readiness||{};const labels={"mkety-media-vision":"Image","mkety-media-speech":"Voice"};
    const mediaHtml=Object.entries(labels).map(([alias,label])=>{const r=media[alias]||{};const disabled=(r.customers||[]).filter(c=>c.state==='feature_disabled').length;const unavailable=(r.customers||[]).filter(c=>c.state==='route_unavailable').length;return '<div class="card" style="margin:8px 0"><strong>'+label+' route</strong><div class="muted">'+esc(r.state||'unavailable')+' · '+esc(r.eligibleTargetCount??0)+' validated, priced target(s) · '+esc(disabled)+' tenant(s) have this feature disabled · '+esc(unavailable)+' enabled tenant(s) have no usable route</div></div>'}).join('');
    modelsBox.insertAdjacentHTML('beforeend','<h3>Media readiness</h3>'+mediaHtml);
  }catch(e){modelsBox.textContent=e.message}
}
function editModel(alias,m){
  const providers=['workers-ai','mkety-managed','openai','anthropic','gemini','vertex','cloudflare-ai','bedrock','azure-openai','azure-foundry','openai-compatible'];
  const customers='<option value="">Select customer</option>'+data.map(c=>'<option value="'+c.id+'">'+esc(c.name)+'</option>').join('');
  let targets=(Array.isArray(m.targets)&&m.targets.length?m.targets:[
    {provider:m.provider,provider_model:m.provider_model,provider_connection_id:m.provider_connection_id,enabled:1},
    ...(m.fallback_provider&&m.fallback_model?[{provider:m.fallback_provider,provider_model:m.fallback_model,provider_connection_id:m.fallback_provider_connection_id,enabled:1}]:[])
  ]).map(t=>({...t}));
  const originalTargets=targets.map(t=>({...t}));
  const targetRow=(t,i)=>{let caps=[];try{caps=t.reasoning_capabilities_json?JSON.parse(t.reasoning_capabilities_json):(t.reasoning_capabilities||[])}catch{}return '<div class="card" data-target-row="'+i+'" style="margin:10px 0"><div class="spread"><strong>'+(i===0?'Primary':'Fallback '+i)+'</strong><div class="row"><button class="btn" type="button" data-target-make-primary="'+i+'" '+(i===0?'disabled':'')+'>Make primary</button><button class="btn" type="button" data-target-move-up="'+i+'" '+(i===0?'disabled':'')+'>Move up</button><button class="btn" type="button" data-target-move-down="'+i+'" '+(i===targets.length-1?'disabled':'')+'>Move down</button></div></div><label><input type="checkbox" data-target-enabled="'+i+'" '+(Number(t.enabled??1)?'checked':'')+'> enabled</label><div class="three"><div class="field"><label>Provider</label><select class="input" data-target-provider="'+i+'">'+providers.map(p=>'<option '+(p===t.provider?'selected':'')+'>'+p+'</option>').join('')+'</select></div><div class="field"><label>Connection</label><select class="input" data-target-connection="'+i+'">'+providerOptions(t.provider_connection_id,t.provider,null)+'</select></div><div class="field"><label>Actual model</label><input class="input" data-target-model="'+i+'" value="'+esc(t.provider_model||'')+'"></div></div><div class="two"><div class="field"><label>Calculated base rates (MKredit)</label><div class="row"><label>Input / 1M tokens<input class="input" type="number" min="0" data-target-input="'+i+'" readonly value="'+esc(t.input_credits_per_million??m.input_credits_per_million??0)+'"></label><label>Output / 1M tokens<input class="input" type="number" min="0" data-target-output="'+i+'" readonly value="'+esc(t.output_credits_per_million??m.output_credits_per_million??0)+'"></label></div><div class="row"><label>Image / image<input class="input" type="number" min="0" data-target-image="'+i+'" readonly value="'+esc(t.image_credits??m.image_credits??0)+'"></label><label>Voice / minute<input class="input" type="number" min="0" data-target-audio="'+i+'" readonly value="'+esc(t.audio_credits_per_minute??m.audio_credits_per_minute??0)+'"></label></div><small class="muted">Known base rates come from provider cost. Unknown image/voice rates use 20 MKredit per image/minute. Text and media/voice use separate customer multipliers. Image input tokens are also billed at the input-token rate.</small></div><div class="field"><label>Provider costs (internal µUSD)</label><div class="row"><label>Input / 1M tokens<input class="input" type="number" min="0" data-target-cost-input="'+i+'" value="'+esc(t.provider_input_cost_micros_per_million??m.provider_input_cost_micros_per_million??0)+'"></label><label>Output / 1M tokens<input class="input" type="number" min="0" data-target-cost-output="'+i+'" value="'+esc(t.provider_output_cost_micros_per_million??m.provider_output_cost_micros_per_million??0)+'"></label></div><div class="row"><label>Image / image<input class="input" type="number" min="0" data-target-cost-image="'+i+'" value="'+esc(t.provider_image_cost_micros??m.provider_image_cost_micros??0)+'"></label><label>Voice / minute<input class="input" type="number" min="0" data-target-cost-audio="'+i+'" value="'+esc(t.provider_audio_cost_micros_per_minute??m.provider_audio_cost_micros_per_minute??0)+'"></label></div></div></div><div class="two"><div class="field"><label>Reasoning support</label><div class="row"><label><input type="checkbox" data-target-reasoning-high="'+i+'" '+(caps.includes('high')?'checked':'')+'> High</label><label><input type="checkbox" data-target-reasoning-maximum="'+i+'" '+(caps.includes('maximum')?'checked':'')+'> Maximum</label></div><small class="muted">Declare only levels this exact provider model accepts.</small></div><div class="field"><label>Separate reasoning rates per 1M (optional)</label><div class="row"><input class="input" type="number" min="0" data-target-reasoning-credits="'+i+'" placeholder="Customer MKredit" value="'+esc(t.reasoning_credits_per_million??'')+'"><input class="input" type="number" min="0" data-target-reasoning-cost="'+i+'" placeholder="Provider µUSD" value="'+esc(t.provider_reasoning_cost_micros_per_million??'')+'"></div><small class="muted">Leave blank when reasoning tokens are included in output usage.</small></div></div>'+(i?'<button class="btn danger" data-target-remove="'+i+'">Remove fallback</button>':'')+'</div>'};
  openModal('<h2>'+esc(alias)+'</h2><p class="muted">Targets are tried in order. Disabled targets are skipped. Base MKredit rates are calculated from each target’s provider cost. Text/token usage has its own multiplier. Image and voice charges use the separate media/voice multiplier; unknown provider media rates fall back to 20 MKredit per image or minute.</p><div class="two"><div class="field"><label>Route scope</label><select class="input" id="mScope"><option value="global">Global managed route</option><option value="customer">Customer override</option></select></div><div class="field"><label>Customer</label><select class="input" id="mCustomer" disabled>'+customers+'</select></div><div class="field"><label>Alias status</label><select class="input" id="mStatus"><option value="active">Active</option><option value="paused">Paused</option><option value="disabled">Disabled</option></select><small class="muted">Pausing an alias blocks all targets. Target pauses below preserve remaining fallbacks.</small></div><div class="field"><label>BYOK fallback policy</label><select class="input" id="mByokPolicy"><option value="managed">Managed</option><option value="strict_byok">Strict BYOK — no Mkety-funded fallback</option><option value="explicit_paid_fallback">Explicit paid fallback allowed</option></select></div></div><h3>Ordered provider chain</h3><div id="mTargets"></div><div class="card" id="mRouteOrderPreview"><strong>Review route order before publish</strong><div class="two"><div><strong>Current</strong><ol id="mRouteCurrent"></ol></div><div><strong>After publish</strong><ol id="mRouteNext"></ol></div></div></div><button class="btn" id="mAddTarget">Add fallback</button><div id="globalRateFields"><h3>Runtime limits</h3><div class="two"><div class="field"><label>Requests / second</label><input class="input" id="mRps" type="number" min="0" value="'+esc(m.requests_per_second??'')+'"></div><div class="field"><label>Requests / minute</label><input class="input" id="mRpm" type="number" min="0" value="'+esc(m.requests_per_minute??'')+'"></div><div class="field"><label>Tokens / minute</label><input class="input" id="mTpm" type="number" min="0" value="'+esc(m.tokens_per_minute??'')+'"></div><div class="field"><label>Retry base / max seconds</label><div class="row"><input class="input" id="mRetryBase" type="number" min="1" value="'+esc(m.retry_base_seconds??2)+'"><input class="input" id="mRetryMax" type="number" min="1" value="'+esc(m.retry_max_seconds??120)+'"></div></div></div></div><div class="row"><button class="btn primary" id="mSave">Publish ordered route</button></div>');
  const mScope=byId('mScope'),mCustomer=byId('mCustomer'),mStatus=byId('mStatus'),mByokPolicy=byId('mByokPolicy'),mTargets=byId('mTargets'),mRouteCurrent=byId('mRouteCurrent'),mRouteNext=byId('mRouteNext'),mAddTarget=byId('mAddTarget'),mSave=byId('mSave'),globalRateFields=byId('globalRateFields'),
    mRps=byId('mRps'),mRpm=byId('mRpm'),mTpm=byId('mTpm'),mRetryBase=byId('mRetryBase'),mRetryMax=byId('mRetryMax');
  mByokPolicy.value=m.byok_policy||'managed';mStatus.value=m.status||'active';
  const renderTargets=()=>{
    mTargets.innerHTML=targets.map(targetRow).join('');
    mTargets.querySelectorAll('[data-target-provider]').forEach(el=>el.onchange=()=>{const i=Number(el.dataset.targetProvider);targets[i].provider=el.value;const con=mTargets.querySelector('[data-target-connection="'+i+'"]');con.innerHTML=providerOptions('',el.value,mScope.value==='customer'?mCustomer.value:null);updateRoutePreview()});
    mTargets.querySelectorAll('[data-target-remove]').forEach(el=>el.onclick=()=>{targets.splice(Number(el.dataset.targetRemove),1);renderTargets();updateRoutePreview()});
    mTargets.querySelectorAll('[data-target-make-primary]').forEach(el=>el.onclick=()=>moveTarget(Number(el.dataset.targetMakePrimary),0));
    mTargets.querySelectorAll('[data-target-move-up]').forEach(el=>el.onclick=()=>moveTarget(Number(el.dataset.targetMoveUp),Number(el.dataset.targetMoveUp)-1));
    mTargets.querySelectorAll('[data-target-move-down]').forEach(el=>el.onclick=()=>moveTarget(Number(el.dataset.targetMoveDown),Number(el.dataset.targetMoveDown)+1));
    mTargets.querySelectorAll('[data-target-model]').forEach(el=>el.oninput=()=>{targets[Number(el.dataset.targetModel)].provider_model=el.value;updateRoutePreview()});
  };
  const renderOrder=list=>'<ol>'+list.map(t=>'<li>'+esc(t.provider||'Provider')+' / '+esc(t.provider_model||'(model not set)')+'</li>').join('')+'</ol>';
  const updateRoutePreview=()=>{mRouteCurrent.innerHTML=renderOrder(originalTargets);mRouteNext.innerHTML=renderOrder(targets)};
  const syncTargetInputs=()=>mTargets.querySelectorAll('[data-target-row]').forEach((row,i)=>{
    const t=targets[i];
    t.provider=row.querySelector('[data-target-provider]').value;
    t.provider_connection_id=row.querySelector('[data-target-connection]').value||null;
    t.provider_model=row.querySelector('[data-target-model]').value;
    t.enabled=row.querySelector('[data-target-enabled]').checked?1:0;
    t.input_credits_per_million=Number(row.querySelector('[data-target-input]').value||0);
    t.output_credits_per_million=Number(row.querySelector('[data-target-output]').value||0);
    t.image_credits=Number(row.querySelector('[data-target-image]').value||0);
    t.audio_credits_per_minute=Number(row.querySelector('[data-target-audio]').value||0);
    t.provider_input_cost_micros_per_million=Number(row.querySelector('[data-target-cost-input]').value||0);
    t.provider_output_cost_micros_per_million=Number(row.querySelector('[data-target-cost-output]').value||0);
    t.provider_image_cost_micros=Number(row.querySelector('[data-target-cost-image]').value||0);
    t.provider_audio_cost_micros_per_minute=Number(row.querySelector('[data-target-cost-audio]').value||0);
    t.reasoning_capabilities=['standard',...(row.querySelector('[data-target-reasoning-high]').checked?['high']:[]),...(row.querySelector('[data-target-reasoning-maximum]').checked?['maximum']:[])];
    t.reasoning_credits_per_million=row.querySelector('[data-target-reasoning-credits]').value===''?null:Number(row.querySelector('[data-target-reasoning-credits]').value);
    t.provider_reasoning_cost_micros_per_million=row.querySelector('[data-target-reasoning-cost]').value===''?null:Number(row.querySelector('[data-target-reasoning-cost]').value);
  });
  const moveTarget=(from,to)=>{syncTargetInputs();targets=moveRouteTarget(targets,from,to);renderTargets();updateRoutePreview();mSave.textContent='Publish new route order'};
  mAddTarget.onclick=()=>{targets.push({provider:'azure-foundry',provider_model:'',provider_connection_id:null,enabled:1,input_credits_per_million:0,output_credits_per_million:0,image_credits:0,audio_credits_per_minute:0,provider_input_cost_micros_per_million:0,provider_output_cost_micros_per_million:0,provider_image_cost_micros:0,provider_audio_cost_micros_per_minute:0});renderTargets();updateRoutePreview()};
  mScope.onchange=()=>{const customer=mScope.value==='customer';mCustomer.disabled=!customer;globalRateFields.style.display=customer?'none':'';renderTargets()};
  mCustomer.onchange=renderTargets;renderTargets();updateRoutePreview();
  mSave.onclick=async()=>{try{
    const collected=[...mTargets.querySelectorAll('[data-target-row]')].map((row,i)=>({
      provider:row.querySelector('[data-target-provider]').value,
      providerConnectionId:row.querySelector('[data-target-connection]').value||null,
      providerModel:row.querySelector('[data-target-model]').value,
      enabled:row.querySelector('[data-target-enabled]').checked,
      inputCreditsPerMillion:Number(row.querySelector('[data-target-input]').value||0),
      outputCreditsPerMillion:Number(row.querySelector('[data-target-output]').value||0),
      providerInputCostMicrosPerMillion:Number(row.querySelector('[data-target-cost-input]').value||0),
      providerOutputCostMicrosPerMillion:Number(row.querySelector('[data-target-cost-output]').value||0),
      reasoningCapabilities:['standard',...(row.querySelector('[data-target-reasoning-high]').checked?['high']:[]),...(row.querySelector('[data-target-reasoning-maximum]').checked?['maximum']:[])],
      reasoningCreditsPerMillion:row.querySelector('[data-target-reasoning-credits]').value===''?null:Number(row.querySelector('[data-target-reasoning-credits]').value),
      providerReasoningCostMicrosPerMillion:row.querySelector('[data-target-reasoning-cost]').value===''?null:Number(row.querySelector('[data-target-reasoning-cost]').value),
      imageCredits:Number(row.querySelector('[data-target-image]').value||0),audioCreditsPerMinute:Number(row.querySelector('[data-target-audio]').value||0),
      providerImageCostMicros:Number(row.querySelector('[data-target-cost-image]').value||0),providerAudioCostMicrosPerMinute:Number(row.querySelector('[data-target-cost-audio]').value||0)
    }));
    if(!collected.length)throw new Error('Add at least one target');
    const first=collected[0],second=collected[1]||null;
    const payload={provider:first.provider,providerConnectionId:first.providerConnectionId,providerModel:first.providerModel,fallbackProvider:second?second.provider:null,fallbackProviderConnectionId:second?second.providerConnectionId:null,fallbackModel:second?second.providerModel:null,targets:collected,byokPolicy:mByokPolicy.value,status:mStatus.value,customerId:mScope.value==='customer'?mCustomer.value:null};
    if(mScope.value==='global')Object.assign(payload,{providerInputCostMicrosPerMillion:first.providerInputCostMicrosPerMillion,providerOutputCostMicrosPerMillion:first.providerOutputCostMicrosPerMillion,providerImageCostMicros:first.providerImageCostMicros,providerAudioCostMicrosPerMinute:first.providerAudioCostMicrosPerMinute,inputCreditsPerMillion:first.inputCreditsPerMillion,outputCreditsPerMillion:first.outputCreditsPerMillion,imageCredits:first.imageCredits,audioCreditsPerMinute:first.audioCreditsPerMinute,requestsPerSecond:mRps.value?Number(mRps.value):null,requestsPerMinute:mRpm.value?Number(mRpm.value):null,tokensPerMinute:mTpm.value?Number(mTpm.value):null,retryBaseSeconds:Number(mRetryBase.value||2),retryMaxSeconds:Number(mRetryMax.value||120)});
    try{await api('/api/ops/models/'+encodeURIComponent(alias),{method:'PATCH',body:JSON.stringify(payload)})}
    catch(e){if(e.message!=='rate_increase_confirmation_required'||!confirm('This route increases at least one usage rate by more than 10×. This can sharply increase customer credit use. Publish this rate change anyway?'))throw e;payload.confirmLargeRateIncrease=true;await api('/api/ops/models/'+encodeURIComponent(alias),{method:'PATCH',body:JSON.stringify(payload)})}
    closeModal();await loadModels()
  }catch(e){alert(e.message)}};
}
async function loadOps(){
  try{
    const [h,a,d]=await Promise.all([api('/api/ops/health'),api('/api/ops/audit'),api('/api/ops/credit-dispositions')]);
    healthBox.innerHTML='<p>Status: <strong>'+esc(h.status)+'</strong></p><p>Active customers: '+esc(h.activeCustomers)+' · Assistants: '+esc(h.activeAssistants)+'</p><p>Webhook errors (24h): '+esc(h.webhookErrors24h)+' · Overdue reminders: '+esc(h.overdueReminders)+' · Open handoffs: '+esc(h.openHandoffs)+'</p>';
    auditBox.innerHTML=(a.events||[]).slice(0,12).map(e=>'<div style="padding:7px 0;border-bottom:1px solid var(--l)"><strong>'+esc(e.action)+'</strong><div class="muted">'+new Date(e.created_at*1000).toLocaleString()+' · '+esc(e.target_type||'')+' '+esc(e.target_id||'')+'</div></div>').join('')||'No audit events.';
    const dispositions=d.dispositions||[];
    dispositionsBox.innerHTML=dispositions.length?'<table class="table"><thead><tr><th>When / customer</th><th>Attempt / workload</th><th>Credit</th><th>Decision evidence</th><th>Ops</th></tr></thead><tbody>'+dispositions.map(x=>'<tr><td>'+new Date(Number(x.created_at)*1000).toLocaleString()+'<div class="muted">'+esc(x.customer_name)+' · '+esc(x.customer_id)+'</div></td><td>'+esc(x.attempt_id)+'<div class="muted">'+esc(x.workload_type)+' · '+esc(x.workload_id)+' · '+esc(x.reservation_id)+'</div></td><td>'+esc((Number(x.amount_credits)/10000).toFixed(4))+' MKredit</td><td>'+esc(x.reason)+'<div class="muted">'+esc(x.evidence_summary)+'</div></td><td>'+esc(x.operator_email)+'</td></tr>').join('')+'</tbody></table>':'No Ops goodwill credit returns recorded.';
  }catch(e){healthBox.textContent=e.message}
}
let attemptReviewCursor=null;
async function loadAttempts(useNext=false){
  try{
    if(!attemptCustomer)return;
    const selected=attemptCustomer.value;
    attemptCustomer.innerHTML='<option value="">All customers</option>'+data.map(c=>'<option value="'+esc(c.id)+'">'+esc(c.name)+'</option>').join('');
    if(selected&&data.some(c=>String(c.id)===selected))attemptCustomer.value=selected;
    if(!useNext)attemptReviewCursor=null;
    const params=new URLSearchParams({limit:'50'});
    if(attemptCustomer.value)params.set('customerId',attemptCustomer.value);
    if(useNext&&attemptReviewCursor)params.set('cursor',attemptReviewCursor);
    const x=await api('/api/ops/inference-attempts?'+params.toString());
    attemptReviewCursor=x.nextCursor||null;
    const attempts=x.attempts||[];
    attemptsBox.innerHTML=attempts.length?'<table class="table"><thead><tr><th>Started</th><th>Customer / workload / route</th><th>Status</th><th>Usage / pending credit</th><th>Action</th></tr></thead><tbody>'+attempts.map(a=>'<tr><td>'+new Date(Number(a.started_at)*1000).toLocaleString()+'<div class="muted">'+esc(a.attempt_id)+'</div></td><td>'+esc(a.customer_id)+' · '+esc(a.workload_type==='api_key'?('API key '+a.workload_id):(a.assistant_id||''))+'<div class="muted">'+esc(a.model_alias)+' · '+esc(a.provider)+' · '+esc(a.model)+'</div></td><td>'+esc(a.status)+(a.media_kind?' · '+esc(a.media_kind):'')+'</td><td>'+esc(a.input_units??'—')+' in / '+esc(a.output_units??'—')+' out · '+esc(a.reasoning_units??0)+' reasoning · '+esc(a.provider_cost_micros??'—')+' µUSD<div class="muted">'+(Number(a.reserved_credits||0)/10000).toFixed(4)+' MKredit pending</div></td><td><button class="btn" data-history-attempt="'+esc(a.attempt_id)+'" data-customer="'+esc(a.customer_id)+'" data-workload-type="'+esc(a.workload_type||'')+'">History</button> <button class="btn" data-resolve-attempt="'+esc(a.attempt_id)+'" data-customer="'+esc(a.customer_id)+'" data-assistant="'+esc(a.assistant_id||'')+'" data-workload-type="'+esc(a.workload_type||'')+'" data-workload-id="'+esc(a.workload_id||'')+'">Resolve</button></td></tr>').join('')+'</tbody></table>':'No unresolved attempts.';
    if(nextAttempts)nextAttempts.hidden=!attemptReviewCursor;
    attemptsBox.querySelectorAll('[data-resolve-attempt]').forEach(button=>button.onclick=()=>resolveAttemptDialog(button.dataset.resolveAttempt,button.dataset.customer,button.dataset.assistant,button.dataset.workloadType,button.dataset.workloadId));
    attemptsBox.querySelectorAll('[data-history-attempt]').forEach(button=>button.onclick=()=>loadAttemptHistory(button.dataset.historyAttempt,button.dataset.customer,button.dataset.workloadType));
  }catch(e){attemptsBox.textContent=e.message}
}
async function loadAttemptHistory(attemptId,customerId,workloadType){
  try{
    const params=new URLSearchParams({customerId,workloadType});
    const x=await api('/api/ops/inference-attempts/'+encodeURIComponent(attemptId)+'/history?'+params.toString());
    const rows=x.history||[];
    openModal('<h2>Ops history · '+esc(attemptId)+'</h2>'+(rows.length?'<table class="table"><thead><tr><th>When</th><th>Decision</th><th>Evidence / reason</th><th>Operator</th></tr></thead><tbody>'+rows.map(r=>'<tr><td>'+new Date(Number(r.created_at)*1000).toLocaleString()+'</td><td>'+esc(r.outcome)+(r.amount_credits==null?'':'<div class="muted">'+(Number(r.amount_credits)/10000).toFixed(4)+' MKredit returned</div>')+'</td><td>'+esc(r.reason)+'<div class="muted">'+esc(r.evidence_summary)+'</div></td><td>'+esc(r.operator_email)+'</td></tr>').join('')+'</tbody></table>':'<p class="muted">No prior Ops resolutions are recorded for this attempt.</p>')+'<div class="row"><button class="btn" id="historyClose">Close</button></div>');
    historyClose.onclick=closeModal;
  }catch(e){toastMsg(e.message)}
}
function resolveAttemptDialog(attemptId,buttonCustomerId,assistantId,workloadType,workloadId){
  openModal('<h2>Resolve uncertain provider attempt</h2><p class="muted">Choose an action supported by evidence. Recovered results come only from the durable journal.</p><div class="field"><label>Outcome</label><select class="input" id="resolutionOutcome"><option value="unresolved">Keep held and unresolved</option><option value="confirmed_not_submitted">Confirmed not submitted · release reservation</option><option value="recovered_result">Recover journaled result · deliver reply</option><option value="provider_charged_no_result">Provider charged, no result · settle exact usage</option><option value="mkety_absorbed_cost">Mkety absorbs exact provider cost · release customer credits</option><option value="ops_credit_return">Return held credits to owner · Ops goodwill decision</option></select></div><div class="field"><label>Evidence summary</label><input class="input" id="resolutionEvidence" maxlength="500"></div><div class="field"><label>Reason</label><input class="input" id="resolutionReason" maxlength="500"></div><div class="field"><label>Idempotency key</label><input class="input" id="resolutionKey" maxlength="160"></div><div id="resolutionUsage" hidden><div class="field"><label>Exact input units (provider charge only)</label><input class="input" id="resolutionInputUnits" type="number" min="0"></div><div class="field"><label>Exact output units</label><input class="input" id="resolutionOutputUnits" type="number" min="0"></div><div class="field"><label>Exact reasoning units</label><input class="input" id="resolutionReasoningUnits" type="number" min="0" value="0"></div><div class="field"><label>Image units</label><input class="input" id="resolutionImageUnits" type="number" min="0" value="0"></div><div class="field"><label>Audio seconds</label><input class="input" id="resolutionAudioSeconds" type="number" min="0" step="0.01" value="0"></div><div class="field"><label>Exact provider cost (µUSD)</label><input class="input" id="resolutionProviderCost" type="number" min="0"></div><div class="field"><label>Usage or provider-cost evidence</label><input class="input" id="resolutionUsageEvidence" maxlength="500"></div></div><div class="top"><button class="btn" id="cancelResolution">Cancel</button><button class="btn primary" id="submitResolution">Record audited resolution</button></div>');
  byId('resolutionKey').value='ops-'+Date.now()+'-'+Math.random().toString(36).slice(2,9);
  const outcome=byId('resolutionOutcome'),usage=byId('resolutionUsage');
  outcome.onchange=()=>usage.hidden=!['provider_charged_no_result','mkety_absorbed_cost'].includes(outcome.value);
  byId('cancelResolution').onclick=closeModal;
  byId('submitResolution').onclick=async()=>{
    try{
      const body={customerId:attemptCustomer.value||buttonCustomerId,outcome:outcome.value,idempotencyKey:byId('resolutionKey').value,evidenceSummary:byId('resolutionEvidence').value,reason:byId('resolutionReason').value};
      if(workloadType==='api_key'){body.workloadType=workloadType;body.workloadId=workloadId}else body.assistantId=assistantId;
      if(outcome.value==='provider_charged_no_result')body.usage={inputUnits:Number(byId('resolutionInputUnits').value||0),outputUnits:Number(byId('resolutionOutputUnits').value||0),reasoningUnits:Number(byId('resolutionReasoningUnits').value||0),imageUnits:Number(byId('resolutionImageUnits').value||0),audioSeconds:Number(byId('resolutionAudioSeconds').value||0),providerCostMicros:Number(byId('resolutionProviderCost').value),evidence:byId('resolutionUsageEvidence').value};
      if(outcome.value==='mkety_absorbed_cost')body.absorbedProviderCost={providerCostMicros:Number(byId('resolutionProviderCost').value),evidence:byId('resolutionUsageEvidence').value};
      const result=await api('/api/ops/inference-attempts/'+encodeURIComponent(attemptId)+'/resolve',{method:'POST',body:JSON.stringify(body)});
      if(result.returnedCredits!=null)alert('Returned '+(Number(result.returnedCredits)/10000).toFixed(4)+' MKredit as an Ops-authorized goodwill credit.');
      closeModal();await loadAttempts();
    }catch(e){alert(e.message)}
  };
}
function newCustomerDialog(){
  openModal('<h2>Create customer</h2>'+
    '<p class="muted">Commercial setup mirrors Main Enterprise AI. Enter customer-facing USD amounts and percentages; Mkety stores the internal units automatically.</p>'+
    '<div class="two">'+
      '<div class="field"><label>Company</label><input class="input" id="nName"></div>'+
      '<div class="field"><label>Slug</label><input class="input" id="nSlug"></div>'+
      '<div class="field"><label>Admin email</label><input class="input" id="nEmail" type="email"></div>'+
      '<div class="field"><label>Custom domain (optional)</label><input class="input" id="nDomain" placeholder="ai.customer.com"></div>'+
      '<div class="field"><label>Monthly price (USD)</label><input class="input" id="nPrice" inputmode="decimal" placeholder="100.00"></div>'+
      '<div class="field"><label>Included MKredit per billing period</label><input class="input" id="nCredits" type="number" min="0" placeholder="Manual override only"></div>'+
      '<div class="field"><label>Credit allocation mode</label><select class="input" id="nAutoCredits"><option value="yes">Automatic — recommended</option><option value="no">Manual override</option></select><small class="muted">Automatic allocation uses the plan price, cost envelope and reserve. Rate multipliers affect charges only.</small></div>'+
      '<div class="field"><label>Funding mode</label><select class="input" id="nFundingMode"><option value="full_period">Full monthly payment</option><option value="prepaid_partial">Prepaid partial funding / top-ups</option></select></div>'+
      '<div class="field"><label>Minimum funding / top-up (USD)</label><input class="input" id="nMinimumFunding" inputmode="decimal" placeholder="25.00"></div>'+
      '<div class="field"><label>Setup fee (USD, optional)</label><input class="input" id="nSetupFee" inputmode="decimal" value="0"></div>'+
      '<div class="field"><label>Managed AI cost envelope % <span class="muted">(internal only)</span></label><input class="input" id="nEnvelope" inputmode="decimal" value="15"></div>'+
      '<div class="field"><label>Max assistants</label><input class="input" id="nMax" type="number" value="5" min="1"></div>'+
    '</div>'+
    '<details class="card" style="margin-top:12px"><summary style="cursor:pointer;font-weight:700">Internal pricing policy — never customer-visible</summary>'+
      '<div class="two" style="margin-top:10px">'+
        '<div class="field"><label>Operations / safety reserve %</label><input class="input" id="nReserve" type="number" min="0" max="99.99" step="0.01" value="10"></div>'+
        '<div class="field"><label>Text rate multiplier %</label><input class="input" id="nMultiplier" type="number" min="1" max="1000" step="0.01" value="100"><small class="muted">Changes text usage rates only. Automatic included MKredit is calculated from plan price, cost envelope and reserve.</small></div>'+
        '<div class="field"><label>Media/voice rate multiplier %</label><input class="input" id="nMediaMultiplier" type="number" min="1" max="1000" step="0.01" value="100"><small class="muted">Changes image and voice charges only. Missing provider prices use a 20 MKredit base.</small></div>'+
      '</div>'+
      '<p class="muted">Provider cost envelope, reserve, provider pricing, rate multiplier and credit-unit conversion stay internal. Customers see only price/top-ups, credits, usage and enabled features.</p>'+
    '</details>'+
    '<div class="row" style="margin-top:14px"><button class="btn" id="nCalc" type="button">Calculate included credits</button><button class="btn primary" id="nCreate">Create customer</button></div>');
  const nName=byId('nName'),nSlug=byId('nSlug'),nEmail=byId('nEmail'),nDomain=byId('nDomain'),
    nPrice=byId('nPrice'),nCredits=byId('nCredits'),nAutoCredits=byId('nAutoCredits'),nFundingMode=byId('nFundingMode'),
    nMinimumFunding=byId('nMinimumFunding'),nSetupFee=byId('nSetupFee'),nEnvelope=byId('nEnvelope'),
    nReserve=byId('nReserve'),nMultiplier=byId('nMultiplier'),nMediaMultiplier=byId('nMediaMultiplier'),nMax=byId('nMax'),nCalc=byId('nCalc'),nCreate=byId('nCreate');
  nFundingMode.onchange=()=>{nMinimumFunding.disabled=nFundingMode.value!=='prepaid_partial'};
  nFundingMode.onchange();
  nAutoCredits.onchange=()=>{nCredits.disabled=nAutoCredits.value==='yes'};
  nAutoCredits.onchange();
  nCalc.onclick=async()=>{try{
    const x=await api('/api/ops/pricing/calculate',{method:'POST',body:JSON.stringify({
      monthlyPriceUsd:nPrice.value,managedCostSharePercent:nEnvelope.value,operationsReservePercent:nReserve.value
    })});
    nCredits.value=x.includedCredits;
    alert('Managed provider-cost ceiling: $'+(x.providerEnvelopeUsdMicros/1000000).toFixed(2)+'\\nUsable provider capacity after reserve: $'+(x.usableProviderUsdMicros/1000000).toFixed(2)+'\\nIncluded MKredit: '+x.includedCredits);
  }catch(e){alert(e.message)}};
  nCreate.onclick=async()=>{try{
    const x=await api('/api/ops/customers',{method:'POST',body:JSON.stringify({
      name:nName.value,slug:nSlug.value,adminEmail:nEmail.value,customHostname:nDomain.value||null,
      monthlyPriceUsd:nPrice.value,includedCredits:Number(nCredits.value||0),autoIncludedCredits:nAutoCredits.value,
      fundingMode:nFundingMode.value,minimumFundingUsd:nMinimumFunding.value||nPrice.value,setupFeeUsd:nSetupFee.value||'0',
      managedCostSharePercent:nEnvelope.value,operationsReservePercent:nReserve.value,customerRateMultiplierPercent:nMultiplier.value,customerMediaRateMultiplierPercent:nMediaMultiplier.value,
      maxAssistants:Number(nMax.value||5)
    })});
    closeModal();await loadCustomers();await manageCustomer(x.customerId);
  }catch(e){alert(e.message)}};
}
async function manageCustomer(id){
  try{
    const d=await api('/api/ops/customer?id='+encodeURIComponent(id));const c=d.customer,p=d.commercial||{},f=d.features||{},domains=d.domains||[],credits=d.credits||{},members=d.members||[];
    openModal('<div class="top" style="margin:0 0 10px"><div><h2 style="margin:0">'+esc(c.name)+'</h2><div class="muted">MKredit balance: '+esc(credits.balance??0)+' · Billing: '+esc(c.billing_status||'current')+'</div></div></div>'+
      '<p class="muted">'+domains.map(x=>esc(x.hostname)+' · '+esc(x.status)+' / '+esc(x.ssl_status||'')).join('<br>')+'</p>'+
      '<h3>Customer access</h3><div class="card"><p class="muted">The hosted portal remains the recovery-safe entry point even when a custom domain is pending.</p><p><strong>'+(domains.find(x=>x.kind==='hosted')?esc(domains.find(x=>x.kind==='hosted').hostname):'Hosted portal unavailable')+'</strong></p>'+
      (d.ownerAccess?'<div class="field"><label>Active owner access link · expires '+new Date(d.ownerAccess.expiresAt*1000).toLocaleString()+'</label><div class="row"><input class="input" id="ownerAccessUrl" style="flex:1;min-width:260px" readonly value="'+esc(d.ownerAccess.accessUrl)+'"><button class="btn" id="copyOwnerAccess">Copy link</button></div></div>':'<p class="muted">No active revealable owner link. Generate one below.</p>')+
      '<div class="row"><button class="btn primary" id="regenerateAccess">Generate fresh owner access link</button><button class="btn danger" id="deleteUnpaid">Delete unpaid customer</button></div><p id="accessStatus" class="muted">The link remains here until it is used or expires. Delete is blocked automatically after any verified payment or AI usage.</p></div>'+
      '<h3>User controls</h3><div class="card">'+(members.length?members.map(m=>'<div class="assistant-item spread"><div><strong>'+esc(m.email)+'</strong><div class="muted">'+esc(m.role)+' · '+esc(m.control_state||'active')+(m.control_reason?' · '+esc(m.control_reason):'')+'</div></div><span>'+(m.control_state&&m.control_state!=='active'?'<button class="btn" data-ops-user-control="'+m.id+'" data-state="active">Restore</button>':'<button class="btn" data-ops-user-control="'+m.id+'" data-state="paused">Pause</button> <button class="btn" data-ops-user-control="'+m.id+'" data-state="suspended">Suspend</button> <button class="btn danger" data-ops-user-control="'+m.id+'" data-state="banned">Ban</button>')+'</span></div>').join(''):'<div class="empty">No users.</div>')+'</div>'+
      '<h3>Commercial agreement</h3><div class="two">'+
        '<div class="field"><label>Monthly price (USD)</label><input class="input" id="pPrice" inputmode="decimal" value="'+(Number(p.subscription_amount_minor||0)/100).toFixed(2)+'"></div>'+
        '<div class="field"><label>Included MKredit per billing period</label><input class="input" id="pCredits" type="number" value="'+esc(p.included_credits||0)+'"></div>'+
        '<div class="field"><label>Credit allocation mode</label><select class="input" id="pAutoCredits"><option value="yes">Automatic — recommended</option><option value="no">Manual override</option></select><small class="muted">Automatic allocation uses the plan price, cost envelope and reserve. Rate multipliers affect charges only.</small></div>'+
        '<div class="field"><label>Funding mode</label><select class="input" id="pFundingMode"><option value="full_period">Full monthly payment</option><option value="prepaid_partial">Prepaid partial funding / top-ups</option></select></div>'+
        '<div class="field"><label>Minimum funding / top-up (USD)</label><input class="input" id="pMinimumFunding" inputmode="decimal" value="'+(Number(p.minimum_funding_minor||p.subscription_amount_minor||0)/100).toFixed(2)+'"></div>'+
        '<div class="field"><label>Setup fee (USD)</label><input class="input" id="pSetupFee" inputmode="decimal" value="'+(Number(p.setup_fee_minor||0)/100).toFixed(2)+'"></div>'+
        '<div class="field"><label>Managed AI cost envelope % <span class="muted">(internal only)</span></label><input class="input" id="pEnvelope" type="number" step="0.01" value="'+(Number(p.provider_envelope_bps||1500)/100).toFixed(2)+'"></div>'+
        '<div class="field"><label>Max assistants</label><input class="input" id="pMax" type="number" value="'+esc(f.max_assistants||5)+'"></div>'+
      '</div>'+
      '<details class="card" style="margin-top:12px"><summary style="cursor:pointer;font-weight:700">Internal pricing policy — never customer-visible</summary><div class="two" style="margin-top:10px">'+
        '<div class="field"><label>Operations / safety reserve %</label><input class="input" id="pReserve" type="number" min="0" max="99.99" step="0.01" value="'+(Number(p.operations_reserve_bps||1000)/100).toFixed(2)+'"></div>'+
        '<div class="field"><label>Text rate multiplier %</label><input class="input" id="pMultiplier" type="number" min="1" max="1000" step="0.01" value="'+(Number(p.rate_multiplier_bps||10000)/100).toFixed(2)+'"><small class="muted">Changes text usage charges only. Automatic included MKredit uses the plan price, cost envelope and reserve.</small></div>'+
      '<div class="field"><label>Media/voice rate multiplier %</label><input class="input" id="pMediaMultiplier" type="number" min="1" max="1000" step="0.01" value="'+(Number(p.media_rate_multiplier_bps||p.rate_multiplier_bps||10000)/100).toFixed(2)+'"><small class="muted">Changes image and voice charges only. Missing provider prices use a 20 MKredit base.</small></div>'+
      '</div></details>'+
      '<div class="row" style="margin-top:10px"><button class="btn" id="calcCredits">Recalculate included credits</button></div>'+
      '<h3>Features</h3><div class="two"><label><input id="fTelegram" type="checkbox" '+(f.telegram_enabled?'checked':'')+'> Telegram</label><label><input id="fVision" type="checkbox" '+(f.vision_enabled?'checked':'')+'> Vision</label><label><input id="fVoice" type="checkbox" '+(f.voice_enabled?'checked':'')+'> Voice</label><label><input id="fKnowledge" type="checkbox" '+(f.knowledge_enabled?'checked':'')+'> Knowledge</label><label><input id="fReminders" type="checkbox" '+(f.reminders_enabled?'checked':'')+'> Reminders</label><label><input id="fHandoff" type="checkbox" '+(f.human_handoff_enabled?'checked':'')+'> Human handoff</label><label><input id="fTools" type="checkbox" '+(f.tools_enabled?'checked':'')+'> Tools</label><label><input id="fConversationFollowups" type="checkbox" '+(f.conversation_followups_enabled?'checked':'')+'> Conversation follow-ups (customer opt-in required)</label></div>'+
      '<div class="card"><h3>Growth &amp; Campaigns</h3><label><input id="fGrowth" type="checkbox" '+(f.growth_campaigns_enabled?'checked':'')+'> Grant customer entitlement (owner must enable each assistant)</label><div class="field"><label>Maximum Growth-enabled assistants</label><input class="input" type="number" id="fGrowthLimit" min="1" max="1000" step="1" value="'+esc(f.max_growth_assistants??1)+'"><small class="muted">Currently '+esc(f.growth_enabled_count??0)+' enabled. Lowering below usage is blocked unless revoking entitlement. Does not change ordinary assistant limits.</small></div><div class="row"><button class="btn" id="saveGrowthEntitlement">Save Growth entitlement only</button></div></div>'+
      '<div class="card"><h3>Growth analytics</h3><label><input id="fGrowthAnalytics" type="checkbox" '+(f.growth_analytics_enabled?'checked':'')+'> Grant analytics entitlement (Growth and assistant opt-in still required)</label><p><button class="btn" id="saveGrowthAnalytics">Save analytics entitlement only</button></p><label><input type="checkbox" id="analyticsOpsPause" '+(f.growth_analytics_paused?'checked':'')+'> Pause analytics collection</label><label><input type="checkbox" id="analyticsOpsWallet" '+(f.growth_analytics_wallet_enabled?'checked':'')+'> Allow owner to buy with available MKredit</label><div class="field"><label>Monthly included events</label><input type="number" class="input" id="analyticsOpsLimit" min="0" max="1000000000" value="'+esc(f.growth_analytics_monthly_limit??0)+'"></div><div class="field"><label>USD per million events</label><input type="number" class="input" id="analyticsOpsRate" min="0.01" step="0.01" value="'+esc((Number(f.growth_analytics_price_minor??500)/100).toFixed(2))+'"></div><div class="field"><label>Maximum issued named links per campaign (0 disables)</label><input type="number" class="input" id="analyticsOpsSourceLimit" min="0" max="50" value="'+esc(f.growth_analytics_source_limit??0)+'"></div><button class="btn" id="saveAnalyticsPolicy">Save allowance policy</button> <button class="btn" id="loadAnalyticsUsage">Load current usage</button><div id="analyticsOpsUsage"></div><div class="field"><label>One-time additional events (current month)</label><input class="input" type="number" id="analyticsOpsGrant" min="1" placeholder="1000000"><input class="input" id="analyticsOpsReason" placeholder="Reason for grant"><button class="btn" id="grantAnalyticsAllowance">Grant allowance</button></div></div>'+
      '<h3>Funding / ledger</h3><div class="two"><div class="field"><label>Credit adjustment (+ add / − remove)</label><input class="input" id="creditDelta" type="number" value="0"><small class="muted">A removal lowers available MKredit and adds the same amount to Used.</small></div><div class="field"><label>Reason</label><input class="input" id="creditReason" placeholder="Goodwill / support adjustment"></div></div>'+
      '<div class="row"><button class="btn" id="adjustCredits">Apply adjustment</button><button class="btn" id="showLedger">View full credits &amp; charges</button></div>'+
      '<h3>Domains</h3><p class="muted">Customer DNS uses one CNAME. Mkety handles the Cloudflare Custom Hostname, SSL and Worker route.</p><div id="opsDomains">'+domains.map(x=>{let v={};try{v=x.validation_json?JSON.parse(x.validation_json):{}}catch{}return '<div class="card" style="margin-bottom:8px"><div class="spread"><div><strong>'+esc(x.hostname)+'</strong><div class="muted">'+esc(x.kind)+' · '+esc(x.status)+' · SSL '+esc(x.ssl_status||'pending')+(x.is_primary?' · primary':'')+'</div></div>'+(x.kind==='custom'?'<button class="btn" data-refresh-domain="'+esc(x.hostname)+'">Refresh status</button>':'')+'</div>'+(x.kind==='custom'?'<p class="muted">Customer DNS: CNAME <strong>'+esc(x.hostname)+'</strong> → <strong>'+esc(v.cname_target||'mkety-assist.mkety.app')+'</strong><br>Worker route: <code>'+esc(v.worker_route||x.hostname+'/*')+'</code></p>':'')+'</div>'}).join('')+'</div><div class="two"><input class="input" id="newDomain" placeholder="ai.customer.com"><button class="btn" id="addDomain">Configure custom domain</button></div>'+
      '<div class="row" style="margin-top:16px"><button class="btn primary" id="savePolicy">Save amended commercial policy</button><button class="btn" id="closeCustomer">Close</button></div>');
    const closeCustomer=byId('closeCustomer'),calcCredits=byId('calcCredits'),pPrice=byId('pPrice'),pCredits=byId('pCredits'),
      pAutoCredits=byId('pAutoCredits'),pFundingMode=byId('pFundingMode'),pMinimumFunding=byId('pMinimumFunding'),pSetupFee=byId('pSetupFee'),
      pEnvelope=byId('pEnvelope'),pReserve=byId('pReserve'),pMultiplier=byId('pMultiplier'),pMediaMultiplier=byId('pMediaMultiplier'),pMax=byId('pMax'),
      fTelegram=byId('fTelegram'),fVision=byId('fVision'),fVoice=byId('fVoice'),fKnowledge=byId('fKnowledge'),
      fReminders=byId('fReminders'),fHandoff=byId('fHandoff'),fTools=byId('fTools'),fConversationFollowups=byId('fConversationFollowups'),
      creditDelta=byId('creditDelta'),creditReason=byId('creditReason'),adjustCredits=byId('adjustCredits'),
      showLedger=byId('showLedger'),newDomain=byId('newDomain'),addDomain=byId('addDomain'),savePolicy=byId('savePolicy'),
      regenerateAccess=byId('regenerateAccess'),deleteUnpaid=byId('deleteUnpaid'),ownerAccessUrl=byId('ownerAccessUrl'),
      copyOwnerAccess=byId('copyOwnerAccess'),accessStatus=byId('accessStatus');
    const fGrowth=byId('fGrowth'),saveGrowthEntitlement=byId('saveGrowthEntitlement');
    saveGrowthEntitlement.onclick=async()=>{const maxGrowthAssistants=Number(byId('fGrowthLimit').value);if(!Number.isSafeInteger(maxGrowthAssistants)||maxGrowthAssistants<1||maxGrowthAssistants>1000)return alert('Enter a whole number from 1 to 1000');try{await api('/api/ops/growth-entitlement',{method:'PATCH',headers:{'content-type':'application/json'},body:JSON.stringify({customerId:id,enabled:fGrowth.checked,maxGrowthAssistants})});alert('Growth entitlement and assistant limit saved. No commercial settings changed.')}catch(e){alert(e.message==='growth_assistant_limit_below_usage'?'Disable enough Growth assistants before lowering this limit.':e.message)}};
    byId('saveGrowthAnalytics').onclick=async()=>{try{await api('/api/ops/growth-analytics-entitlement',{method:'PATCH',headers:{'content-type':'application/json'},body:JSON.stringify({customerId:id,enabled:byId('fGrowthAnalytics').checked})});alert('Analytics entitlement saved.')}catch(e){alert(e.message)}};
    byId('saveAnalyticsPolicy').onclick=async()=>{try{const monthlyLimit=Number(byId('analyticsOpsLimit').value),rate=byId('analyticsOpsRate').value;if(!/^\\d+(?:\\.\\d{1,2})?$/.test(rate))return alert('Enter a USD rate with up to two decimals');const parts=rate.split('.'),rateMinor=Number(parts[0])*100+Number((parts[1]||'').padEnd(2,'0'));await api('/api/ops/growth-analytics-policy',{method:'PATCH',headers:{'content-type':'application/json'},body:JSON.stringify({customerId:id,monthlyLimit,rateMinor,paused:byId('analyticsOpsPause').checked,walletEnabled:byId('analyticsOpsWallet').checked,sourceLimit:Number(byId('analyticsOpsSourceLimit').value)})});alert('Analytics policy saved.')}catch(e){alert(e.message)}};
    byId('loadAnalyticsUsage').onclick=async()=>{try{const d=await api('/api/ops/growth-analytics-policy?customerId='+encodeURIComponent(id));byId('analyticsOpsUsage').textContent=d.usage.period+' · '+d.usage.used+' / '+d.usage.total+' events · '+d.usage.state}catch(e){alert(e.message)}};
    let analyticsGrantRequest=null;byId('grantAnalyticsAllowance').onclick=async()=>{const btn=byId('grantAnalyticsAllowance'),events=Number(byId('analyticsOpsGrant').value),reason=byId('analyticsOpsReason').value;if(!analyticsGrantRequest||analyticsGrantRequest.events!==events||analyticsGrantRequest.reason!==reason)analyticsGrantRequest={events,reason,requestId:crypto.randomUUID()};btn.disabled=true;try{await api('/api/ops/growth-analytics-grant',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({customerId:id,...analyticsGrantRequest})});analyticsGrantRequest=null;alert('Allowance granted.');byId('loadAnalyticsUsage').click()}catch(e){alert(e.message)}finally{btn.disabled=false}};
    pFundingMode.value=p.funding_mode||'full_period';
    pFundingMode.onchange=()=>{pMinimumFunding.disabled=pFundingMode.value!=='prepaid_partial'};pFundingMode.onchange();
    pAutoCredits.value='yes';pAutoCredits.onchange=()=>{pCredits.disabled=pAutoCredits.value==='yes'};pAutoCredits.onchange();
    closeCustomer.onclick=closeModal;
    if(copyOwnerAccess&&ownerAccessUrl)copyOwnerAccess.onclick=async()=>{try{
      if(navigator.clipboard?.writeText)await navigator.clipboard.writeText(ownerAccessUrl.value);
      else{ownerAccessUrl.focus();ownerAccessUrl.select();document.execCommand('copy')}
      accessStatus.textContent='Owner access link copied.';
    }catch(e){accessStatus.textContent='Could not copy automatically. Select the link field and copy it manually.'}};
    dialog.querySelectorAll('[data-ops-user-control]').forEach(btn=>btn.onclick=async()=>{try{
      const state=btn.dataset.state,userId=btn.dataset.opsUserControl;
      const reason=state==='active'?null:(prompt((state==='banned'?'Ban':state==='suspended'?'Suspend':'Pause')+' this user — optional reason')||null);
      await api('/api/ops/user-control',{method:'POST',body:JSON.stringify({customerId:id,userId,state,reason})});
      closeModal();await manageCustomer(id);
    }catch(e){alert(e.message)}});
    regenerateAccess.onclick=async()=>{try{
      regenerateAccess.disabled=true;accessStatus.textContent='Generating a fresh owner access link…';
      await api('/api/ops/customer/access-link',{method:'POST',body:JSON.stringify({customerId:id})});
      closeModal();await manageCustomer(id);
    }catch(e){regenerateAccess.disabled=false;accessStatus.textContent=e.message}};
    deleteUnpaid.onclick=async()=>{try{
      const phrase=prompt('This permanently deletes the unpaid/unused customer and any custom-domain Cloudflare routing. Type DELETE '+c.slug+' to continue.');
      if(phrase!=='DELETE '+c.slug)return;
      const x=await api('/api/ops/customer?id='+encodeURIComponent(id),{method:'DELETE'});
      alert('Deleted unpaid customer '+x.slug+'. You can recreate the contract cleanly now.');
      closeModal();await loadCustomers();
    }catch(e){alert(e.message)}};
    calcCredits.onclick=async()=>{try{
      const x=await api('/api/ops/pricing/calculate',{method:'POST',body:JSON.stringify({
        monthlyPriceUsd:pPrice.value,managedCostSharePercent:pEnvelope.value,operationsReservePercent:pReserve.value
      })});
      pCredits.value=x.includedCredits;
      alert('Managed provider-cost ceiling: $'+(x.providerEnvelopeUsdMicros/1000000).toFixed(2)+'\\nUsable provider capacity after reserve: $'+(x.usableProviderUsdMicros/1000000).toFixed(2)+'\\nIncluded MKredit: '+x.includedCredits);
    }catch(e){alert(e.message)}};
    savePolicy.onclick=async()=>{try{
      await api('/api/ops/policy',{method:'PATCH',body:JSON.stringify({
        customerId:id,monthlyPriceUsd:pPrice.value,includedCredits:Number(pCredits.value),autoCalculateCredits:pAutoCredits.value==='yes',
        fundingMode:pFundingMode.value,minimumFundingUsd:pMinimumFunding.value||pPrice.value,setupFeeUsd:pSetupFee.value||'0',
        managedCostSharePercent:pEnvelope.value,operationsReservePercent:pReserve.value,customerRateMultiplierPercent:pMultiplier.value,customerMediaRateMultiplierPercent:pMediaMultiplier.value,
        creditRollover:true,maxAssistants:Number(pMax.value),telegramEnabled:fTelegram.checked,visionEnabled:fVision.checked,voiceEnabled:fVoice.checked,
        knowledgeEnabled:fKnowledge.checked,remindersEnabled:fReminders.checked,humanHandoffEnabled:fHandoff.checked,toolsEnabled:fTools.checked,
        conversationFollowupsEnabled:fConversationFollowups.checked
      })});
      alert('Commercial policy saved');
    }catch(e){alert(e.message)}};
    adjustCredits.onclick=async()=>{try{const x=await api('/api/ops/credits',{method:'POST',body:JSON.stringify({customerId:id,delta:Number(creditDelta.value),reason:creditReason.value})});alert('Available: '+x.balance+' MKredit · Used: '+x.used+' MKredit');closeModal();await manageCustomer(id)}catch(e){alert(e.message)}};
    showLedger.onclick=async()=>{try{const x=await api('/api/ops/ledger?customerId='+encodeURIComponent(id));alert((x.entries||[]).slice(0,20).map(e=>new Date(e.created_at*1000).toLocaleString()+' | '+e.kind+' | '+e.delta+' | balance '+e.balance_after).join('\\n')||'No ledger entries.')}catch(e){alert(e.message)}};
    addDomain.onclick=async()=>{try{const x=await api('/api/ops/domains',{method:'POST',body:JSON.stringify({customerId:id,hostname:newDomain.value})});alert('Configured. Customer CNAME: '+newDomain.value+' -> '+x.cnameTarget+'\\nWorker route: '+x.workerRoute);closeModal();await manageCustomer(id)}catch(e){alert(e.message)}};
    dialog.querySelectorAll('[data-refresh-domain]').forEach(btn=>btn.onclick=async()=>{try{btn.disabled=true;const x=await api('/api/ops/domains/status?hostname='+encodeURIComponent(btn.dataset.refreshDomain));alert(x.status==='active'?'Domain verified and active.':'Domain is still waiting for public DNS/HTTPS verification.');closeModal();await manageCustomer(id)}catch(e){btn.disabled=false;alert(e.message)}});
  }catch(e){alert(e.message)}
}
async function loadOps(){
  try{const [h,a]=await Promise.all([api('/api/ops/health'),api('/api/ops/audit')]);healthBox.innerHTML='<p>Status: <strong>'+esc(h.status)+'</strong></p><p>Active customers: '+esc(h.activeCustomers)+' · Assistants: '+esc(h.activeAssistants)+'</p><p>Webhook errors (24h): '+esc(h.webhookErrors24h)+' · Overdue reminders: '+esc(h.overdueReminders)+' · Open handoffs: '+esc(h.openHandoffs)+'</p>';auditBox.innerHTML=(a.events||[]).slice(0,14).map(e=>'<div style="padding:7px 0;border-bottom:1px solid var(--l)"><strong>'+esc(e.action)+'</strong><div class="muted">'+new Date(e.created_at*1000).toLocaleString()+' · '+esc(e.target_type||'')+' '+esc(e.target_id||'')+'</div></div>').join('')||'No audit events.'}catch(e){healthBox.textContent=e.message}
}
async function boot(){
  try{await Promise.all([loadCustomers(),loadProviders(),loadModels(),loadOps()])}
  catch(e){if(String(e.message).includes('unauthorized')) location.reload(); else rows.innerHTML='<tr><td colspan="5">'+esc(e.message)+'</td></tr>'}
}
try{
  if(!modal||!dialog||!metrics||!rows||!newCustomer||!opsLogout) throw new Error('Operator UI controls failed to initialize');
  newCustomer.onclick=newCustomerDialog;
  refreshCustomers.onclick=loadCustomers;
  refreshProviders.onclick=loadProviders;
  newProvider.onclick=addProvider;
  refreshModels.onclick=loadModels;
  refreshOps.onclick=loadOps;
  refreshAttempts.onclick=()=>loadAttempts(false);
  nextAttempts.onclick=()=>loadAttempts(true);
  refreshDispositions.onclick=loadOps;
  attemptCustomer.onchange=()=>loadAttempts(false);
  refreshCreditActivity.onclick=()=>loadCreditActivity(false);
  loadOlderActivity.onclick=()=>loadCreditActivity(true);
  activityCustomer.onchange=()=>loadCreditActivity(false);
  activityType.onchange=()=>loadCreditActivity(false);
  activityFrom.onchange=()=>loadCreditActivity(false);
  activityTo.onchange=()=>loadCreditActivity(false);
  opsLogout.onclick=async()=>{await fetch('/api/ops/auth/logout',{method:'POST'});location.reload()};
  renderCustomers();
  boot();
}catch(e){
  document.body.insertAdjacentHTML('afterbegin','<div style="padding:12px;background:#5a1f2b;color:white;font:14px system-ui">Operator UI failed to initialize: '+esc(e.message)+'</div>');
}
</script>
</body>
</html>`;
}

function escapeHtml(value: string) {
  return value.replace(/[&<>"']/g, (c) => ({ "&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;","'":"&#039;" }[c] || c));
}
