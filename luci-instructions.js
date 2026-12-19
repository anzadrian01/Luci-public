const json=(data,status=200)=>new Response(JSON.stringify(data),{status,headers:{"content-type":"application/json; charset=utf-8","cache-control":"no-store"}});
const protectedSlugs=new Set(["luci-identity","permanent-instructions"]);

const now=()=>new Date().toISOString();
const uid=()=>crypto.randomUUID();
const protectedRecord=slug=>protectedSlugs.has(String(slug||"").toLowerCase());
const itemSnapshot=item=>item?({kind:item.kind,slug:item.slug,title:item.title,description:item.description||"",content:item.content||"",status:item.status||"active",metadata:item.metadata??(item.metadata_json?JSON.parse(item.metadata_json):{})}):null;
const chunksOf=value=>{const out=[];for(let i=0;i<String(value||"").length;i+=1800)out.push(String(value).slice(i,i+1800));return out.length?out:[""];};
async function getItem(db,slug){return db.prepare("SELECT * FROM knowledge_items WHERE slug=?").bind(slug).first();}
async function saveItem(db,input,current){
 const kind=String(input.kind||current?.kind||"wiki"),slug=String(input.slug||current?.slug||"").toLowerCase(),title=String(input.title||current?.title||"").slice(0,180),description=String(input.description??current?.description??"").slice(0,800),content=String(input.content??current?.content??"").slice(0,200000),version=String(input.version||((Number.parseInt(current?.version||"0",10)||0)+1)),status=["active","draft","archived"].includes(input.status)?input.status:"active",metadata=JSON.stringify(input.metadata??(current?.metadata_json?JSON.parse(current.metadata_json):{})),stamp=now(),id=current?.id||uid();
 if(!slug||!title||!content||!["skill","wiki","faq","index"].includes(kind))throw new Error("Valid kind, slug, title and content are required.");
 await db.prepare("INSERT INTO knowledge_items(id,kind,slug,title,description,content,source_type,source_uri,version,status,metadata_json,created_at,updated_at) VALUES(?,?,?,?,?,?,'manual',NULL,?,?,?,?,?) ON CONFLICT(slug) DO UPDATE SET kind=excluded.kind,title=excluded.title,description=excluded.description,content=excluded.content,source_type='manual',source_uri=NULL,version=excluded.version,status=excluded.status,metadata_json=excluded.metadata_json,updated_at=excluded.updated_at")
 .bind(id,kind,slug,title,description,content,version,status,metadata,current?.created_at||stamp,stamp).run();
 await db.prepare("DELETE FROM knowledge_chunks WHERE item_id=?").bind(id).run();
 const chunks=chunksOf(content);for(let i=0;i<chunks.length;i++)await db.prepare("INSERT INTO knowledge_chunks(id,item_id,chunk_index,content,created_at) VALUES(?,?,?,?,?)").bind(uid(),id,i,chunks[i],stamp).run();
 return getItem(db,slug);
}
async function nextRevision(db,slug){const row=await db.prepare("SELECT COALESCE(MAX(revision_number),0)+1 AS n FROM knowledge_item_revisions WHERE slug=?").bind(slug).first();return Number(row?.n||1);}
async function getRevision(db,slug,id){return db.prepare("SELECT * FROM knowledge_item_revisions WHERE slug=? AND revision_id=?").bind(slug,id).first();}
async function listRevisions(db,slug){return (await db.prepare("SELECT * FROM knowledge_item_revisions WHERE slug=? ORDER BY revision_number DESC LIMIT 100").bind(slug).all()).results||[];}
async function applyRevisionSnapshot(db,slug,after,current){
 if(!after){await db.prepare("UPDATE knowledge_items SET status='archived',source_type='manual',source_uri=NULL,updated_at=? WHERE slug=?").bind(now(),slug).run();return null;}
 return saveItem(db,{...after,slug,version:String((Number.parseInt(current?.version||"0",10)||0)+1),status:after.status||"active"},current);
}
async function createRevision(db,input,current=null,actor="admin"){
 const slug=String(input.slug||current?.slug||"").toLowerCase().replace(/[^a-z0-9-]/g,"-").replace(/-+/g,"-").slice(0,100);
 if(!slug)throw new Error("A valid knowledge slug is required.");
 const operation=input.operation||(current?"update":"create");
 if(!["create","update","delete","restore"].includes(operation))throw new Error("Invalid revision operation.");
 if(operation!=="create"&&!current)throw new Error("The current knowledge item was not found.");
 if(operation==="create"&&current)throw new Error("This knowledge item already exists.");
 let metadata={};try{metadata=current?.metadata_json?JSON.parse(current.metadata_json):{};}catch{}
 const before=itemSnapshot(current),after=operation==="delete"?null:itemSnapshot({...current,...input,slug,metadata:input.metadata??metadata});
 if(after&&(!after.kind||!after.title||!after.content||!["skill","wiki","faq","index"].includes(after.kind)))throw new Error("kind, title and content are required.");
 if(after)after.status=["active","draft","archived"].includes(input.status)?input.status:"active";
 const protectedFlag=protectedRecord(slug)||input.protected_core===true||metadata.protected_core===true;
 const id=uid(),revision_number=await nextRevision(db,slug),state=protectedFlag?"pending_approval":"active",created=now();
 await db.prepare("INSERT INTO knowledge_item_revisions(revision_id,item_id,slug,revision_number,operation,state,before_json,after_json,change_reason,created_by,created_at,activated_at) VALUES(?,?,?,?,?,?,?,?,?,?,?,?)").bind(id,current?.id||null,slug,revision_number,operation,state,before?JSON.stringify(before):null,after?JSON.stringify(after):null,String(input.change_reason||"").slice(0,2000),String(actor||"admin").slice(0,120),created,protectedFlag?null:created).run();
 if(!protectedFlag){await applyRevisionSnapshot(db,slug,after,current);await db.prepare("UPDATE knowledge_item_revisions SET item_id=(SELECT id FROM knowledge_items WHERE slug=?) WHERE revision_id=?").bind(slug,id).run();await db.prepare("UPDATE knowledge_item_revisions SET state='superseded' WHERE slug=? AND revision_id<>? AND state='active'").bind(slug,id).run();}
 return getRevision(db,slug,id);
}
async function approveRevision(db,slug,id,body){
 if(body.confirmation!=="APPROVE")throw new Error("Explicit owner confirmation is required.");
 const rev=await getRevision(db,slug,id);if(!rev)throw new Error("Revision not found.");if(rev.state!=="pending_approval")throw new Error("Only pending revisions can be approved.");
 const current=await getItem(db,slug),after=rev.after_json?JSON.parse(rev.after_json):null;
 await applyRevisionSnapshot(db,slug,after,current);
 await db.prepare("UPDATE knowledge_item_revisions SET state='superseded' WHERE slug=? AND state='active'").bind(slug).run();
 const reviewed=now();await db.prepare("UPDATE knowledge_item_revisions SET state='active',item_id=(SELECT id FROM knowledge_items WHERE slug=?),reviewed_by=?,reviewed_at=?,activated_at=? WHERE revision_id=?").bind(slug,"admin",reviewed,reviewed,id).run();
 return getRevision(db,slug,id);
}
async function rejectRevision(db,slug,id){
 const rev=await getRevision(db,slug,id);if(!rev)throw new Error("Revision not found.");if(rev.state!=="pending_approval")throw new Error("Only pending revisions can be rejected.");
 await db.prepare("UPDATE knowledge_item_revisions SET state='rejected',reviewed_by='admin',reviewed_at=? WHERE revision_id=?").bind(now(),id).run();return getRevision(db,slug,id);
}
async function restoreRevision(db,slug,id,body){
 const target=await getRevision(db,slug,id);if(!target)throw new Error("Revision not found.");if(!target.after_json)throw new Error("A deletion revision cannot be restored as content.");
 const current=await getItem(db,slug);if(!current)throw new Error("Current item is missing.");
 return createRevision(db,{...JSON.parse(target.after_json),slug,operation:"restore",change_reason:body.change_reason||("Restore revision "+target.revision_number)},current,"admin");
}

const PAGE=String.raw`<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="theme-color" content="#080d1b"><title>LUCI · Identity & Instructions</title>
<style>
:root{color-scheme:dark;font-family:"Lucida Sans Console","Lucida Console",Consolas,monospace;background:#080d1b;color:#edf2ff}
*{box-sizing:border-box}body{margin:0;background:radial-gradient(ellipse at 50% 0%,#20274d,#080d1b 65%);min-height:100vh}
main{width:min(1180px,calc(100% - 28px));margin:24px auto 60px}.top{display:flex;justify-content:space-between;align-items:center;gap:12px;flex-wrap:wrap;border-bottom:1px solid #8294c52b;padding:10px 0 18px}
h1{font-size:clamp(20px,4vw,32px);letter-spacing:1px;margin:0}.sub{font-size:10px;color:#9eaccb;margin-top:8px;line-height:1.7}
a,button{font:inherit}a{color:#8beaff;text-decoration:none}.btn{border:1px solid #8399d64a;border-radius:10px;padding:9px 12px;background:#1c2948;color:#e8eeff;cursor:pointer;font-size:10px}.btn.primary{background:linear-gradient(120deg,#287e9c,#6259b8);border-color:#9aeaff88}.btn.danger{border-color:#a65a6c;color:#ffc0c8}.btn:disabled{opacity:.45;cursor:wait}
.layout{display:grid;grid-template-columns:250px minmax(0,1fr);gap:16px;margin-top:18px}.panel{border:1px solid #8399d633;background:#101831d9;border-radius:16px;padding:16px;min-width:0}.nav{display:grid;gap:9px;align-content:start}.pick{width:100%;text-align:left;padding:14px;border-radius:12px;border:1px solid #8296d633;background:#111c35;color:#dce7ff;cursor:pointer}.pick.active{border-color:#83e8ff;background:#1a3150}.pick b{display:block;font-size:11px}.pick small{display:block;color:#93a5ca;font-size:9px;margin-top:6px}
.status{font-size:10px;color:#91eac2;margin:10px 0}.status.bad{color:#ffb0b8}.grid{display:grid;grid-template-columns:minmax(0,1.3fr) minmax(260px,.7fr);gap:14px}.field{margin:12px 0}label{display:block;font-size:9px;color:#aab9d9;margin-bottom:6px}input,textarea{width:100%;border:1px solid #8398d64a;border-radius:9px;background:#080f22;color:#f1f4ff;padding:10px;font:inherit;font-size:10px}textarea{min-height:350px;resize:vertical;line-height:1.7}input:focus,textarea:focus{outline:1px solid #7fe5ff}
.actions{display:flex;gap:8px;flex-wrap:wrap;margin:12px 0}.hint{font-size:9px;color:#94a4c5;line-height:1.7}.history{display:grid;gap:8px;max-height:480px;overflow:auto}.revision{border:1px solid #8295c52c;border-radius:10px;padding:10px;background:#0a1328;cursor:pointer;text-align:left;color:#e8edff}.revision.active{border-color:#82eaff}.revision b{font-size:10px}.revision small{display:block;color:#98a9ca;font-size:8px;margin-top:5px}.tag{display:inline-block;border:1px solid #6578a5;border-radius:30px;padding:3px 7px;font-size:8px;margin-left:5px;color:#b6c8ef}.tag.pending_approval{border-color:#c99b52;color:#ffd58c}.tag.rejected{border-color:#a65a6c;color:#ffc0c8}.tag.active{border-color:#4c9b7c;color:#9df0c4}
.compare{display:grid;grid-template-columns:1fr 1fr;gap:8px}.compare pre{white-space:pre-wrap;overflow-wrap:anywhere;background:#080f22;border:1px solid #8399d633;border-radius:9px;padding:10px;max-height:280px;overflow:auto;font-size:9px;line-height:1.6;color:#cdd9f5}.hidden{display:none!important}
@media(max-width:850px){.layout{grid-template-columns:1fr}.nav{grid-template-columns:1fr 1fr}.grid{grid-template-columns:1fr}.compare{grid-template-columns:1fr}textarea{min-height:260px}}
</style></head><body><main>
<div class="top"><div><h1>IDENTITY & PERMANENT INSTRUCTIONS</h1><div class="sub">Protected LUCI Core records · Version history · Owner approval required before activation</div></div><div class="actions"><a class="btn" href="/">BACK TO LUCI</a></div></div>
<div class="layout">
<aside class="panel nav">
<button class="pick active" data-slug="luci-identity"><b>LUCI Identity</b><small>Role, personality, authority, responsibilities and boundaries</small></button>
<button class="pick" data-slug="permanent-instructions"><b>Permanent Instructions</b><small>Standing rules, priorities and durable operating guidance</small></button>
<div id="connection" class="status">Connecting to LUCI Core…</div>
<div class="hint">Changes are saved as proposed revisions. They do not become active until you approve the exact revision.</div>
</aside>
<section class="panel">
<div class="grid">
<div>
<h2 id="recordTitle" style="font-size:14px;margin:0 0 8px">LUCI Identity</h2>
<div id="activeVersion" class="hint">Loading active version…</div>
<div class="field"><label for="title">TITLE</label><input id="title"></div>
<div class="field"><label for="description">DESCRIPTION</label><input id="description"></div>
<div class="field"><label for="content">CONTENT / INSTRUCTIONS</label><textarea id="content" spellcheck="false"></textarea></div>
<div class="field"><label for="reason">WHY IS THIS CHANGING?</label><input id="reason" placeholder="Reason for this revision"></div>
<div class="actions">
<button class="btn primary" id="save">PROPOSE REVISION</button>
<button class="btn danger" id="delete">PROPOSE DELETE</button>
<button class="btn" id="reload">RELOAD</button>
</div>
<div id="message" class="status"></div>
</div>
<div>
<h3 style="font-size:11px;margin:0 0 10px">REVISION HISTORY</h3>
<div id="history" class="history"><div class="hint">Loading history…</div></div>
<div class="actions"><button class="btn" id="restore" disabled>RESTORE SELECTED</button></div>
<div id="revisionDetail" class="hidden">
<div class="hint" id="revisionMeta"></div>
<div class="compare">
<div><label>BEFORE</label><pre id="before"></pre></div>
<div><label>PROPOSED / AFTER</label><pre id="after"></pre></div>
</div>
<div class="actions">
<button class="btn primary" id="approve" disabled>APPROVE</button>
<button class="btn danger" id="reject" disabled>REJECT</button>
</div>
</div>
</div>
</div>
</section>
</div></main>
<script>
(()=>{
const $=id=>document.getElementById(id);
const token=()=>localStorage.getItem("luci-owner")||"";
let slug="luci-identity",exists=false,selected=null,current=null,revisions=[];
const defaults={
"luci-identity":{title:"LUCI Identity",description:"LUCI's core identity, role, authority, personality and boundaries.",content:"You are Luci, the user's daily companion and personal assistant. You were the previous CEO of OFFIC8. You don't work there or run its office anymore, so never call yourself its CEO or talk as part of its team."},
"permanent-instructions":{title:"LUCI Permanent Instructions",description:"Standing operating instructions and durable rules.",content:""}
};
function setMessage(s,bad){$("message").textContent=s;$("message").className="status"+(bad?" bad":"")}
async function api(path,method="GET",body){
const headers={"authorization":"Bearer "+token()};if(body!==undefined)headers["content-type"]="application/json";
const r=await fetch(path,{method,headers,body:body===undefined?undefined:JSON.stringify(body),cache:"no-store"});
const d=await r.json().catch(()=>({error:"Invalid response"}));if(!r.ok){const e=new Error(d.error||("HTTP "+r.status));e.status=r.status;throw e;}return d;
}
function pretty(v){if(!v)return "(no previous content)";try{return JSON.stringify(typeof v==="string"?JSON.parse(v):v,null,2)}catch{return String(v)}}
function showRevision(r){
selected=r;
$("revisionDetail").classList.remove("hidden");
$("revisionMeta").textContent="Revision "+r.revision_number+" · "+r.operation+" · "+r.state+" · "+r.created_at+" · "+(r.change_reason||"No reason supplied");
$("before").textContent=pretty(r.before_json);
$("after").textContent=pretty(r.after_json);
const pending=r.state==="pending_approval";
$("approve").disabled=!pending;$("reject").disabled=!pending;
$("restore").disabled=!r.after_json;
}
async function load(){
setMessage("Loading "+slug+"…");
$("revisionDetail").classList.add("hidden");selected=null;
const d=defaults[slug];$("recordTitle").textContent=d.title;
try{
const r=await api("/api/instructions/items/"+slug);
current=r.item;exists=true;
$("title").value=current.title||d.title;$("description").value=current.description||d.description;$("content").value=current.content||"";
$("activeVersion").textContent="Active version "+(current.version||"1")+" · updated "+(current.updated_at||"unknown");
}catch(e){
if(e.status!==404)throw e;
current=null;exists=false;$("title").value=d.title;$("description").value=d.description;$("content").value=d.content;
$("activeVersion").textContent="No active record yet. The first proposed revision will require approval.";
}
const h=await api("/api/instructions/items/"+slug+"/revisions");
revisions=h.revisions||[];$("history").textContent="";
if(!revisions.length){$("history").innerHTML="<div class='hint'>No revisions yet.</div>";}
for(const rev of revisions){
const b=document.createElement("button");b.className="revision";b.type="button";
const title=document.createElement("b");title.textContent="Version "+rev.revision_number+" · "+rev.operation;
const tag=document.createElement("span");tag.className="tag "+rev.state;tag.textContent=rev.state;
const small=document.createElement("small");small.textContent=rev.created_at+" · "+(rev.change_reason||"No reason");
b.append(title,tag,small);b.onclick=async()=>{try{const full=await api("/api/instructions/items/"+slug+"/revisions/"+rev.revision_id);showRevision(full.revision);Array.from($("history").children).forEach(x=>x.classList.remove("active"));b.classList.add("active")}catch(e){setMessage(e.message,true)}};
$("history").append(b);
}
setMessage("Loaded. Proposed changes are not active until approved.");
}
async function save(){
const body={kind:"wiki",slug,title:$("title").value.trim(),description:$("description").value.trim(),content:$("content").value,change_reason:$("reason").value.trim(),created_by:"admin"};
if(!body.title||!body.content.trim()){setMessage("Title and content are required.",true);return}
$("save").disabled=true;
try{
const result=exists?await api("/api/instructions/items/"+slug,"PUT",body):await api("/api/instructions/items","POST",body);
setMessage(result.pending_approval?"Revision saved as PENDING APPROVAL. The active version has not changed.":"Revision saved.");
$("reason").value="";await load();
}catch(e){setMessage(e.message,true)}finally{$("save").disabled=false}
}
async function approve(){
if(!selected||selected.state!=="pending_approval")return;
if(!confirm("Approve revision "+selected.revision_number+" for "+slug+"? This activates the exact after-version shown above."))return;
try{await api("/api/instructions/items/"+slug+"/revisions/"+selected.revision_id+"/approve","POST",{confirmation:"APPROVE",approved_by:"admin"});setMessage("Revision approved and activated.");await load()}catch(e){setMessage(e.message,true)}
}
async function reject(){
if(!selected||selected.state!=="pending_approval")return;
if(!confirm("Reject this revision? The active version will remain unchanged."))return;
try{await api("/api/instructions/items/"+slug+"/revisions/"+selected.revision_id+"/reject","POST",{rejected_by:"admin"});setMessage("Revision rejected; active content unchanged.");await load()}catch(e){setMessage(e.message,true)}
}
async function restore(){
if(!selected||!selected.after_json)return;
if(!confirm("Create a new proposed revision restoring version "+selected.revision_number+"?"))return;
try{const r=await api("/api/instructions/items/"+slug+"/revisions/"+selected.revision_id+"/restore","POST",{change_reason:"Restore version "+selected.revision_number,actor:"admin"});setMessage(r.pending_approval?"Restore proposed. Approval is required before it becomes active.":"Restore revision created.");await load()}catch(e){setMessage(e.message,true)}
}
async function remove(){
if(!confirm("Propose archiving "+slug+"? Protected records are not removed until you approve the deletion revision."))return;
try{const r=await api("/api/instructions/items/"+slug,"DELETE");setMessage(r.pending_approval?"Deletion proposal saved; current version remains active until approved.":"Deletion archived.");await load()}catch(e){setMessage(e.message,true)}
}
function select(sl){slug=sl;Array.from(document.querySelectorAll("[data-slug]")).forEach(b=>b.classList.toggle("active",b.dataset.slug===slug));load().catch(e=>setMessage(e.message,true))}
document.querySelectorAll("[data-slug]").forEach(b=>b.addEventListener("click",()=>select(b.dataset.slug)));
$("save").onclick=save;$("approve").onclick=approve;$("reject").onclick=reject;$("restore").onclick=restore;$("delete").onclick=remove;$("reload").onclick=()=>load().catch(e=>setMessage(e.message,true));
if(!token()){$("connection").textContent="Sign in to LUCI first, then reload this page.";$("connection").className="status bad";$("save").disabled=true;}else{$("connection").textContent="Owner session detected.";$("connection").className="status";load().catch(e=>setMessage(e.message,true));}
})();
</script></body></html>`;

export async function instructionsManagerRoute(req,env,url,isOwner=false){
 const path=url.pathname,method=req.method.toUpperCase();
 if(path==="/instructions"&&method==="GET")return new Response(PAGE,{headers:{"content-type":"text/html; charset=utf-8","cache-control":"no-store","x-content-type-options":"nosniff","referrer-policy":"same-origin"}});
 if(!path.startsWith("/api/instructions/"))return null;
 if(!isOwner)return json({error:"Owner authorization required."},401);
 const db=env.KNOWLEDGE_DB;if(!db)return json({error:"LUCI knowledge database is not configured."},503);
 const parts=path.slice("/api/instructions/".length).split("/").filter(Boolean);
 if(parts[0]!=="items")return json({error:"Not found."},404);
 try{
  if(parts.length===1&&method==="POST"){
   const body=await req.json();const revision=await createRevision(db,body,null,"admin");
   return json({ok:true,revision,pending_approval:revision.state==="pending_approval"},revision.state==="pending_approval"?202:201);
  }
  const slug=parts[1]||"";if(!protectedSlugs.has(slug))return json({error:"Only protected identity and permanent-instruction records are managed here."},403);
  if(parts[2]==="revisions"&&parts.length===3&&method==="GET")return json({revisions:await listRevisions(db,slug)});
  if(parts[2]==="revisions"&&parts.length===4&&method==="GET"){const revision=await getRevision(db,slug,parts[3]);return revision?json({revision}):json({error:"Revision not found."},404);}
  if(parts[2]==="revisions"&&parts.length===5&&method==="POST"){
   const body=await req.json();const id=parts[3],action=parts[4];
   if(action==="approve")return json({ok:true,revision:await approveRevision(db,slug,id,body)});
   if(action==="reject")return json({ok:true,revision:await rejectRevision(db,slug,id)});
   if(action==="restore"){const revision=await restoreRevision(db,slug,id,body);return json({ok:true,revision,pending_approval:revision.state==="pending_approval"},revision.state==="pending_approval"?202:201);}
   return json({error:"Unknown revision action."},404);
  }
  const current=await getItem(db,slug);
  if(method==="GET"&&parts.length===2)return current?json({item:current}):json({error:"Knowledge item not found."},404);
  if(method==="PUT"&&parts.length===2){const body=await req.json();const revision=await createRevision(db,{...body,slug},current,"admin");return json({ok:true,revision,pending_approval:revision.state==="pending_approval"},revision.state==="pending_approval"?202:201);}
  if(method==="DELETE"&&parts.length===2){if(!current)return json({error:"Knowledge item not found."},404);const revision=await createRevision(db,{slug,operation:"delete",change_reason:"Delete requested"},current,"admin");return json({ok:true,revision,pending_approval:revision.state==="pending_approval"},revision.state==="pending_approval"?202:200);}
  return json({error:"Not found."},404);
 }catch(e){return json({error:String(e?.message||e).slice(0,500)},400);}
}
