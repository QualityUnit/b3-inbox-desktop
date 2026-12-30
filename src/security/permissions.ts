import type { Policy } from './index'
// This file is generated on the owner's offline computer. Only public enrollment data is included.
export function permissionsPage(p: Policy) {
  const roster = JSON.stringify(
    p.members.map((m) => ({
      name: m.device.name,
      id: m.device.id,
      departments: m.departments,
      access: m.access,
    })),
  ).replaceAll('<', '\\u003c')
  return `<!doctype html><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'"><title>b3.inbox · Knowledge permissions</title>
<style>
*{box-sizing:border-box}body{max-width:980px;margin:6vh auto;padding:0 24px;color:#213531;background:#f6f9fa;font:15px/1.5 system-ui}h1{letter-spacing:-.04em;margin:8px 0}strong{color:#08685e}article{background:white;border:1px solid #dae5e6;border-radius:16px;padding:20px;margin:20px 0}label{display:flex;align-items:center;justify-content:space-between;gap:14px;padding:9px 0;border-top:1px solid #edf1f2;overflow-wrap:anywhere}select,input,button{font:inherit;border:1px solid #cddadc;border-radius:8px;padding:8px;background:white;width:200px}button{background:#08685e;color:white;font-weight:600;cursor:pointer;width:auto}small{display:block;color:#56706b;margin:5px 0 16px;word-break:break-all}output{color:#973c16;margin-left:12px}
</style><strong>b3.inbox / Organization owner</strong><h1>Knowledge permissions</h1>
<p>Give each person a unique user ID. Reuse it for all their devices. Leave unassigned devices blank for read-only access. Company and department permissions are independent.</p>
<p>Readers can use approved guides. Contributors can submit private suggestions. Publishers can share guides and review other people's suggestions.</p>
<div id="rows"></div><button id="save">Download permissions file</button><output></output>
<p>Review the downloaded file and sign the policy using the offline owner tool. No changes take effect until you distribute the signed policy.</p>
<h2>Chat channels</h2>
<p>Choose devices allowed to read and write each channel. General and ticket conversations are department-wide.</p>
<div id="channels"></div><button id="addChannel">Add channel</button> <button id="saveChannels">Download channels</button><output id="channelNotice"></output>
<script>
const members=${roster}
function element(parent,tag,text){const e=document.createElement(tag);parent.append(e);if(text)e.textContent=text;return e}
function choose(card,caption,value){
 const select=element(element(card,'label',caption),'select')
 for(const role of ['reader','contributor','publisher'])element(select,'option',role)
 select.value=value||'reader'
 return select
}
const cards=members.map(m=>{
 const card=element(document.getElementById('rows'),'article')
 element(card,'strong',m.name)
 element(card,'small',m.id)
 const user=element(element(card,'label','User ID'),'input')
 user.value=m.access?.user||''
 user.placeholder='e.g. alex'
 const company=choose(card,'Company guides',m.access?.company)
 const departments=m.departments.map(s=>{
 let scope
 try{scope=JSON.parse(s)}catch{return null}
 if(!Array.isArray(scope)||scope.length!==3)return null
 const select=choose(card,scope.slice().reverse().join(' · '),m.access?.departments.find(x=>x.scope===s)?.role)
 return {scope,select}
 }).filter(Boolean)
 return {m,user,company,departments}
})
document.getElementById('save').onclick=()=>{
 const users=new Map(),output=document.querySelector('output')
 for(const c of cards){
 const user=c.user.value.trim(),company=c.company.value
 const departments=c.departments.filter(x=>x.select.value!=='reader').map(x=>({scope:x.scope,role:x.select.value})).sort((a,b)=>JSON.stringify(a).localeCompare(JSON.stringify(b)))
 if(!user&&company==='reader'&&!departments.length)continue
 if(!/^[a-z0-9][a-z0-9._-]{0,79}$/.test(user)){output.textContent='Enter a lowercase user ID for '+c.m.name;return}
 const prior=users.get(user)
 if(prior&&(prior.company!==company||JSON.stringify(prior.departments)!==JSON.stringify(departments))){output.textContent='Match the roles for all devices of '+user;return}
 users.set(user,{user,company,departments,devices:[...(prior?.devices||[]),c.m.id]})
 }
 const a=document.createElement('a')
 a.href=URL.createObjectURL(new Blob([JSON.stringify([...users.values()],null,2)],{type:'application/json'}))
 a.download='permissions.json';a.click();setTimeout(()=>URL.revokeObjectURL(a.href),1000)
 output.textContent='Prepared assignments for '+users.size+' users'
}
const channelRows=document.getElementById('channels')
const scopes=[...new Set(members.flatMap(m=>m.departments))]
function channelRow(row){
 const card=element(channelRows,'article')
 const name=element(element(card,'label','Channel name'),'input')
 name.placeholder='billing'
 name.maxLength=60
 name.value=row?.room||''
 const scope=element(element(card,'label','Department'),'select')
 for(const s of scopes){let title=s;try{title=JSON.parse(s).reverse().join(' · ')}catch{};element(scope,'option',title).value=s}
 if(row)scope.value=row.scope
 const list=element(card,'div')
 function fill(){
  list.replaceChildren()
  for(const m of members.filter(m=>m.departments.includes(scope.value))){
   const box=element(element(list,'label',m.name+' · '+m.id),'input')
   box.type='checkbox'
   box.style.width='auto'
   box.value=m.id
   box.checked=!!row&&row.scope===scope.value&&row.members.includes(m.id)
  }
 }
 scope.onchange=fill;fill()
 element(card,'button','Remove channel').onclick=()=>card.remove()
}
for(const r of ${JSON.stringify(p.chatChannels ?? []).replaceAll('<', '\\u003c')})channelRow(r)
document.getElementById('addChannel').onclick=()=>channelRow()
document.getElementById('saveChannels').onclick=()=>{
 const output=document.getElementById('channelNotice')
 const chatChannels=[...channelRows.children].map(c=>({room:c.querySelector('input').value.trim(),scope:c.querySelector('select').value,members:[...c.querySelectorAll('input:checked')].map(b=>b.value).sort()}))
 if(chatChannels.some(c=>!c.scope||!c.members.length||c.members.length>64||!/^[a-z0-9][a-z0-9._-]{0,59}$/.test(c.room)||['general','direct'].includes(c.room)||c.room.startsWith('ticket-')) || new Set(chatChannels.map(c=>JSON.stringify([c.room,c.scope]))).size!==chatChannels.length){output.textContent='Use unique lowercase names and select 1 to 64 enrolled devices per channel.';return}
 const a=document.createElement('a')
 a.href=URL.createObjectURL(new Blob([JSON.stringify({chatChannels},null,2)],{type:'application/json'}))
 a.download='channels.json';a.click();setTimeout(()=>URL.revokeObjectURL(a.href),1000)
 output.textContent='Prepared '+chatChannels.length+' channels for signing.'
}
</script>`
}
