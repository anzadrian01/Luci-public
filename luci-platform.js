import { knowledgeRoute } from "./luci-knowledge.js";
import { shopifyRoute } from "./left-out.js";
import { facebookPageRoute, pictureBytes, graphUpload } from "./left-out.js";
import { officeLinkRoute } from "./left-out.js";
import { ollamaRoute } from "./left-out.js";
import { isOwner, isAdmin, ownerPin, pinLogin } from "./owner-lock.js";
import { websiteLiveRoute } from "./left-out.js";
import { clockTool } from "./luci-clock.js";
import { todoTool } from "./luci-todo.js";
import { notifyTool } from "./left-out.js";
const j=(v,s=200)=>new Response(JSON.stringify(v),{status:s,headers:{"content-type":"application/json; charset=utf-8","cache-control":"no-store"}});
const str=(v,n=500)=>String(v??"").trim().slice(0,n);
const id=()=>crypto.randomUUID();
const now=()=>new Date().toISOString();
async function luciCharacterReferenceRows(env){
 // Only explicitly registered canonical identity assets are used as LUCI's own identity.
 // Temporary uploads under offic8/luci/references/ are never auto-promoted or scanned here.
 if(!env.KNOWLEDGE_DB)return [];
 const canonical=await env.KNOWLEDGE_DB.prepare(
  "SELECT asset_id,title,category,description,bucket_name,object_key FROM luci_reference_assets WHERE is_canonical=1 AND status='active' AND category IN ('identity-face','identity-view','identity-body') ORDER BY CASE asset_id WHEN 'luci-canonical-face' THEN 0 WHEN 'luci-front-view' THEN 1 WHEN 'luci-back-view' THEN 2 WHEN 'luci-side-view' THEN 3 WHEN 'luci-top-view' THEN 4 WHEN 'luci-full-body' THEN 5 ELSE 99 END"
 ).all().catch(()=>({results:[]}));
 return (canonical.results||[]).map((x,i)=>({name:x.title,object_key:x.object_key,bucket_name:x.bucket_name,category:x.category,description:x.description||"",sort_order:i,asset_id:x.asset_id}));
}
async function getCharacterReferenceObject(env,row){
 const obj=row?.bucket_name==="offic8-luci-files"
  ? await env.LEGACY_FILES?.get(row.object_key)
  : await env.FILES?.get(row.object_key);
 if(!obj||!String(row?.object_key||"").endsWith(".b64"))return obj;
 const encoded=(await obj.text()).trim(),binary=atob(encoded),bytes=Uint8Array.from(binary,ch=>ch.charCodeAt(0));
 return {httpMetadata:{contentType:"image/jpeg"},customMetadata:{originalName:"luci-canonical-face.jpg"},arrayBuffer:async()=>bytes.buffer};
}

async function luciCoreProxy(env,path,method="GET",body=null){
 if(!env.LUCI_CORE)return j({error:"LUCI Core service binding is not configured yet."},503);
 if(!env.LUCI_CORE_TOKEN)return j({error:"LUCI_CORE_TOKEN is missing from the main LUCI Worker."},503);
 const headers=new Headers({authorization:"Bearer "+env.LUCI_CORE_TOKEN});
 if(body!==null)headers.set("content-type","application/json");
 const request=new Request("https://luci-core"+path,{method,headers,body:body===null?undefined:JSON.stringify(body)});
 const response=await env.LUCI_CORE.fetch(request);
 const outHeaders=new Headers({"cache-control":"no-store"});
 if(response.headers.get("content-type"))outHeaders.set("content-type",response.headers.get("content-type"));
 return new Response(await response.arrayBuffer(),{status:response.status,headers:outHeaders});
}

const schemaReady=new WeakSet(); // one schema check per Worker instance (D1 reads)
async function init(env){
 if(schemaReady.has(env.DB))return;
 const sql=[
 "CREATE TABLE IF NOT EXISTS luci_tasks(id TEXT PRIMARY KEY,agent_id TEXT,skill TEXT,task TEXT NOT NULL,status TEXT NOT NULL,result TEXT,error TEXT,created_at TEXT NOT NULL,updated_at TEXT NOT NULL)",
 "CREATE TABLE IF NOT EXISTS luci_pages(id TEXT PRIMARY KEY,name TEXT NOT NULL,page_id TEXT NOT NULL,token_binding TEXT NOT NULL,active INTEGER NOT NULL DEFAULT 1,created_at TEXT NOT NULL,updated_at TEXT NOT NULL)",
 "CREATE TABLE IF NOT EXISTS luci_call_sessions(id TEXT PRIMARY KEY,status TEXT NOT NULL,started_at TEXT NOT NULL,ended_at TEXT,recording_key TEXT,transcript TEXT,metadata TEXT)",
 "CREATE TABLE IF NOT EXISTS luci_drive_items(id TEXT PRIMARY KEY,drive_id TEXT,name TEXT,mime_type TEXT,web_url TEXT,created_at TEXT NOT NULL)",
 "CREATE TABLE IF NOT EXISTS luci_skill_runs(id TEXT PRIMARY KEY,skill TEXT NOT NULL,task_id TEXT,result TEXT,status TEXT NOT NULL,created_at TEXT NOT NULL)",
 "CREATE TABLE IF NOT EXISTS luci_character_references(name TEXT PRIMARY KEY,object_key TEXT NOT NULL,sort_order INTEGER NOT NULL DEFAULT 0,active INTEGER NOT NULL DEFAULT 1,created_at TEXT NOT NULL)"
 ];
 for(const q of sql) await env.DB.prepare(q).run();
 schemaReady.add(env.DB);
}
const authorized=(req,env)=>isOwner(req,env);
async function providerTest(env,p,model){
 const map={CLOUDFLARE_GATEWAY:["",""],GROQ:["GROQ_API_KEY","https://api.groq.com/openai/v1/chat/completions"],GEMINI:["GEMINI_API_KEY","https://generativelanguage.googleapis.com/v1beta/models/"+encodeURIComponent(model||env.LUCI_GEMINI_MODEL||"gemini-2.5-flash")+":generateContent"],OPENAI:["OPENAI_API_KEY","https://api.openai.com/v1/chat/completions"],ANTHROPIC:["ANTHROPIC_API_KEY","https://api.anthropic.com/v1/messages"],MISTRAL:["MISTRAL_API_KEY","https://api.mistral.ai/v1/chat/completions"],DEEPSEEK:["DEEPSEEK_API_KEY","https://api.deepseek.com/chat/completions"],HUGGINGFACE:["HF_TOKEN","https://router.huggingface.co/v1/chat/completions"]};
 const x=map[p];if(!x)return{ok:false,error:"Unknown provider"};if(p==="CLOUDFLARE_GATEWAY")return{ok:false,configured:false,error:"AI Gateway is disconnected from LUCI."};const key=env[x[0]];if(!key)return{ok:false,configured:false,error:"Secret not configured"};
 try{let r,d;
 if(p==="GEMINI"){r=await fetch(x[1]+"?key="+encodeURIComponent(key),{method:"POST",headers:{"content-type":"application/json"},body:JSON.stringify({contents:[{parts:[{text:"Reply with exactly LUCI_API_OK"}]}],generationConfig:{maxOutputTokens:20}}),signal:AbortSignal.timeout(25000)});d=await r.json();if(!r.ok)throw Error(d.error?.message||"HTTP "+r.status);return{ok:true,configured:true,model:model||"gemini-2.5-flash",response:(d.candidates?.[0]?.content?.parts||[]).map(z=>z.text||"").join("")};}
 if(p==="ANTHROPIC"){r=await fetch(x[1],{method:"POST",headers:{"x-api-key":key,"anthropic-version":"2023-06-01","content-type":"application/json"},body:JSON.stringify({model:model||"claude-3-5-haiku-latest",max_tokens:20,messages:[{role:"user",content:"Reply with exactly LUCI_API_OK"}]}),signal:AbortSignal.timeout(25000)});d=await r.json();if(!r.ok)throw Error(d.error?.message||"HTTP "+r.status);return{ok:true,configured:true,response:(d.content||[]).map(z=>z.text||"").join("")};}
 r=await fetch(x[1],{method:"POST",headers:{authorization:"Bearer "+key,"content-type":"application/json"},body:JSON.stringify({model:model||({GROQ:"openai/gpt-oss-20b",OPENAI:"gpt-4.1-mini",MISTRAL:"mistral-small-latest",DEEPSEEK:"deepseek-chat",HUGGINGFACE:"deepseek-ai/DeepSeek-V3.2:fastest"}[p]),messages:[{role:"user",content:"Reply with exactly LUCI_API_OK"}],max_tokens:20}),signal:AbortSignal.timeout(25000)});d=await r.json();if(!r.ok)throw Error(d.error?.message||"HTTP "+r.status);return{ok:true,configured:true,model:model||d.model||"",response:d.choices?.[0]?.message?.content||"API accepted"};
 }catch(e){return{ok:false,configured:true,error:str(e.message,240)}}
}
async function saveDocumentResult(env,result,name="luci-document-result.md"){
 const key="luci/generated/documents/"+id()+"-"+str(name,100).replace(/[^a-zA-Z0-9._-]/g,"_");
 await env.FILES.put(key,String(result||""),{httpMetadata:{contentType:"text/markdown; charset=utf-8"},customMetadata:{originalName:name}});
 return{key,name,url:"/files/"+key};
}
async function driveToken(env){
 if(!env.LUCI_GOOGLE_CLIENT_ID||!env.LUCI_GOOGLE_CLIENT_SECRET||!env.LUCI_GOOGLE_REFRESH_TOKEN)throw Error("Configure LUCI_GOOGLE_CLIENT_ID, LUCI_GOOGLE_CLIENT_SECRET and LUCI_GOOGLE_REFRESH_TOKEN.");
 const r=await fetch("https://oauth2.googleapis.com/token",{method:"POST",headers:{"content-type":"application/x-www-form-urlencoded"},body:new URLSearchParams({client_id:env.LUCI_GOOGLE_CLIENT_ID,client_secret:env.LUCI_GOOGLE_CLIENT_SECRET,refresh_token:env.LUCI_GOOGLE_REFRESH_TOKEN,grant_type:"refresh_token"})});
 const d=await r.json();if(!r.ok||!d.access_token)throw Error(d.error_description||d.error||"Google OAuth failed");return d.access_token;
}
async function unzipTextFiles(buffer){
 const bytes=new Uint8Array(buffer),v=new DataView(buffer);let eocd=-1;
 for(let i=bytes.length-22;i>=Math.max(0,bytes.length-65558);i--){if(v.getUint32(i,true)===0x06054b50){eocd=i;break;}}
 if(eocd<0)throw Error("This Office file is not a supported ZIP package.");const count=v.getUint16(eocd+10,true);let pos=v.getUint32(eocd+16,true);const out={};
 for(let n=0;n<count&&pos<bytes.length;n++){if(v.getUint32(pos,true)!==0x02014b50)break;const method=v.getUint16(pos+10,true),size=v.getUint32(pos+20,true),nameLen=v.getUint16(pos+28,true),extraLen=v.getUint16(pos+30,true),commentLen=v.getUint16(pos+32,true),local=v.getUint32(pos+42,true);const name=new TextDecoder().decode(bytes.slice(pos+46,pos+46+nameLen));const localName=v.getUint16(local+26,true),localExtra=v.getUint16(local+28,true),start=local+30+localName+localExtra,part=bytes.slice(start,start+size);let raw=part;if(method===8){const stream=new Blob([part]).stream().pipeThrough(new DecompressionStream("deflate-raw"));raw=new Uint8Array(await new Response(stream).arrayBuffer());}else if(method!==0){pos+=46+nameLen+extraLen+commentLen;continue;}out[name]=new TextDecoder().decode(raw);pos+=46+nameLen+extraLen+commentLen;}
 return out;
}
function xmlPlain(s){return String(s||"").replace(/<w:tab[^>]*\/>/g," ").replace(/<a:br[^>]*\/>/g," ").replace(/<[^>]+>/g," ").replace(/&amp;/g,"&").replace(/&lt;/g,"<").replace(/&gt;/g,">").replace(/&quot;/g,'"').replace(/&apos;/g,"'").replace(/&#(\d+);/g,(_,n)=>String.fromCharCode(Number(n))).replace(/\s+/g," ").trim();}
async function extractOfficeText(bytes,mime){
 const files=await unzipTextFiles(bytes.buffer.slice(bytes.byteOffset,bytes.byteOffset+bytes.byteLength)),parts=[];
 if(mime.includes("wordprocessingml")||files["word/document.xml"]){const x=files["word/document.xml"];if(x)parts.push("DOCUMENT\n"+xmlPlain(x));}
 if(mime.includes("spreadsheetml")||files["xl/workbook.xml"]){const shared=(files["xl/sharedStrings.xml"]||"").match(/<si[ >][\s\S]*?<\/si>/g)||[],strings=shared.map(x=>xmlPlain(x));for(const [name,x] of Object.entries(files)){if(/^xl\/worksheets\/sheet\d+\.xml$/.test(name)){const rows=[];for(const m of x.matchAll(/<c\b([^>]*)>([\s\S]*?)<\/c>/g)){const ref=m[1].match(/r="([^"]+)"/)?.[1]||"",type=m[1].match(/t="([^"]+)"/)?.[1]||"",val=m[2].match(/<v>([\s\S]*?)<\/v>/)?.[1]??xmlPlain(m[2]);const value=type==="s"?(strings[Number(val)]??val):val;rows.push(ref+"="+xmlPlain(value));}parts.push(name+"\n"+rows.join("\n"));}}}
 for(const [name,x] of Object.entries(files)){if(/^ppt\/slides\/slide\d+\.xml$/.test(name))parts.push(name+"\n"+xmlPlain(x));}
 const result=parts.join("\n\n");if(!result)throw Error("No readable Word, Excel, or PowerPoint content was found.");return result.slice(0,60000);
}
async function geminiGenerate(env,model,prompt,inlineData){
 if(!env.GEMINI_API_KEY)throw Error("GEMINI_API_KEY is not configured.");
 const parts=[{text:prompt}];if(inlineData)parts.push({inlineData:{mimeType:inlineData.mime,data:inlineData.data}});
 const r=await fetch("https://generativelanguage.googleapis.com/v1beta/models/"+encodeURIComponent(model)+":generateContent?key="+encodeURIComponent(env.GEMINI_API_KEY),{method:"POST",headers:{"content-type":"application/json"},body:JSON.stringify({contents:[{parts}],generationConfig:{responseModalities:inlineData?.imageOutput?["TEXT","IMAGE"]:["TEXT"]}}),signal:AbortSignal.timeout(90000)});
 const d=await r.json();if(!r.ok)throw Error(d.error?.message||"Gemini request failed "+r.status);return d;
}
export async function platformRoute(req,env,url,ctx,primaryReply,internal=false){
 const p=url.pathname,m=req.method;
 if(p.startsWith("/api/shopify/")){if(!internal&&!(await authorized(req,env)))return j({error:"Enter your PIN first."},401);return await shopifyRoute(req,env,url);}
 if(!p.startsWith("/api/core/")&&!p.startsWith("/api/knowledge/")&&!p.startsWith("/api/platform/")&&!p.startsWith("/api/ollama/")&&!p.startsWith("/api/office-link/")&&!p.startsWith("/api/admin/")&&!p.startsWith("/api/agents/")&&!p.startsWith("/api/skills/")&&!p.startsWith("/api/media/")&&!p.startsWith("/api/documents/")&&!p.startsWith("/api/facebook/pages")&&!p.startsWith("/api/facebook/publish")&&!p.startsWith("/api/facebook/page/")&&!p.startsWith("/api/drive/")&&!p.startsWith("/api/calls/")&&!p.startsWith("/api/tools/")&&!p.startsWith("/api/website/")&&!p.startsWith("/api/gateway/")&&!p.startsWith("/api/character-references")&&p!=="/api/calls")return null;
 try{await init(env); if(p!=="/api/admin/login"&&!internal&&(
  p.startsWith("/api/core/")||p.startsWith("/api/knowledge/")||p.startsWith("/api/admin/")||p.startsWith("/api/office-link/")||p.startsWith("/api/agents/")||p.startsWith("/api/skills/run")||p.startsWith("/api/tools/")||p.startsWith("/api/website/")||p.startsWith("/api/media/")||p.startsWith("/api/character-references")||p.startsWith("/api/documents/")||p.startsWith("/api/facebook/pages")||p.startsWith("/api/facebook/publish")||p.startsWith("/api/facebook/page/")||p.startsWith("/api/drive/")||p==="/api/calls"||p==="/api/gateway/chat"
 )){if(!(await authorized(req,env)))return j({error:ownerPin(env)?"Enter your PIN first.":"Set the LUCI_PIN secret on the Worker first."},ownerPin(env)?401:503);}

 const websiteResponse=await websiteLiveRoute(req,env,url);if(websiteResponse)return websiteResponse;
 if(p.startsWith("/api/core/")){
  if(p==="/api/core/status"&&m==="GET")return await luciCoreProxy(env,"/v1/status");
  if(p==="/api/core/skills"&&m==="GET")return await luciCoreProxy(env,"/v1/skills");
  if(p==="/api/core/skills/run"&&m==="POST"){
   const b=await req.json().catch(()=>({})),skill=str(b.skill,100),task=str(b.task||b.prompt,12000);
   if(!skill||!task)return j({error:"skill and task are required."},400);
   if(b.mode==="consensus"){
    if(!Array.isArray(b.reviewers)||b.reviewers.length!==2||!b.synthesizer)return j({error:"Consensus mode requires two reviewers and one synthesizer model."},400);
   }else if(!Array.isArray(b.providers)||b.providers.length<2||b.providers.length>3){
    return j({error:"Parallel mode requires two or three provider/model selections."},400);
   }
   return await luciCoreProxy(env,"/v1/skills/run","POST",b);
  }
  if(p==="/api/core/ai/panel"&&m==="POST"){
   const b=await req.json().catch(()=>({}));
   if(!Array.isArray(b.providers)||b.providers.length<2||b.providers.length>3)return j({error:"Select two or three providers."},400);
   return await luciCoreProxy(env,"/v1/ai/panel","POST",b);
  }
  if(p==="/api/core/ai/consensus"&&m==="POST"){
   const b=await req.json().catch(()=>({}));
   if(!Array.isArray(b.reviewers)||b.reviewers.length!==2||!b.synthesizer)return j({error:"Select two reviewers and one synthesis model."},400);
   return await luciCoreProxy(env,"/v1/ai/consensus","POST",b);
  }
  if(p==="/api/core/knowledge/search"&&m==="GET"){
   const query=new URLSearchParams();
   if(url.searchParams.has("q"))query.set("q",url.searchParams.get("q"));
   if(url.searchParams.has("kind"))query.set("kind",url.searchParams.get("kind"));
   return await luciCoreProxy(env,"/v1/knowledge/search?"+query.toString());
  }
  if(p==="/api/core/knowledge/items"&&m==="GET"){
   const query=new URLSearchParams();
   if(url.searchParams.has("q"))query.set("q",url.searchParams.get("q"));
   if(url.searchParams.has("kind"))query.set("kind",url.searchParams.get("kind"));
   return await luciCoreProxy(env,"/v1/knowledge/items?"+query.toString());
  }
  if(p==="/api/core/knowledge/items"&&m==="POST")return await luciCoreProxy(env,"/v1/knowledge/items","POST",await req.json());
  if(p.startsWith("/api/core/knowledge/items/")){
   const slug=encodeURIComponent(decodeURIComponent(p.slice("/api/core/knowledge/items/".length)));
   if(m==="GET")return await luciCoreProxy(env,"/v1/knowledge/items/"+slug);
   if(m==="PUT")return await luciCoreProxy(env,"/v1/knowledge/items/"+slug,"PUT",await req.json());
   if(m==="DELETE")return await luciCoreProxy(env,"/v1/knowledge/items/"+slug,"DELETE");
  }
  return j({error:"LUCI Core route not found."},404);
 }
 if(p.startsWith("/api/knowledge/"))return await knowledgeRoute(req,env,url,internal);
 if(p.startsWith("/api/facebook/page/"))return await facebookPageRoute(req,env,url);
 if(p.startsWith("/api/ollama/"))return await ollamaRoute(req,env,url);
 if(p.startsWith("/api/office-link/"))return await officeLinkRoute(req,env,url);
 if(p==="/api/admin/login"&&m==="POST"){const r=await pinLogin(req,env);return j(r.body,r.status);}
 if(p.startsWith("/api/admin/")&&!(await isAdmin(req,env)))return j({error:"Only an admin can open the Control Center."},(await isOwner(req,env))?403:401);
 if(p==="/api/admin/overview"&&m==="GET"){
  const [models,agents,tasks,pages]=await Promise.all([env.DB.prepare("SELECT alias,name,kind,provider,model FROM luci_models ORDER BY kind,name").all(),env.DB.prepare("SELECT id,name,role,active FROM luci_agents ORDER BY name").all().catch(()=>({results:[]})),env.DB.prepare("SELECT id,agent_id,skill,task,status,created_at,updated_at FROM luci_tasks ORDER BY created_at DESC LIMIT 30").all(),env.DB.prepare("SELECT id,name,page_id,active FROM luci_pages ORDER BY name").all()]);
  const providers={GROQ:!!env.GROQ_API_KEY,GEMINI:!!env.GEMINI_API_KEY,ANTHROPIC:!!env.ANTHROPIC_API_KEY,OPENAI:!!env.OPENAI_API_KEY,MISTRAL:!!env.MISTRAL_API_KEY,DEEPSEEK:!!env.DEEPSEEK_API_KEY,HUGGINGFACE:!!env.HF_TOKEN,CF_AI_GATEWAY:!!((env.CF_AI_GATEWAY_ACCOUNT_ID||"")&&(env.CF_AI_GATEWAY_ID||"luci-main")&&env.CF_AI_GATEWAY_TOKEN),GOOGLE_DRIVE:!!(env.LUCI_GOOGLE_CLIENT_ID&&env.LUCI_GOOGLE_CLIENT_SECRET&&env.LUCI_GOOGLE_REFRESH_TOKEN)};
  return j({providers,models:models.results||[],agents:agents.results||[],tasks:tasks.results||[],pages:pages.results||[],features:{agentDelegation:true,modelTesting:true,imageGeneration:!!env.GEMINI_API_KEY,videoGeneration:!!env.GEMINI_API_KEY,documentProcessing:!!env.GEMINI_API_KEY,facebookPublishing:true,googleDrive:providers.GOOGLE_DRIVE,aiGateway:providers.CF_AI_GATEWAY,voiceSessions:true,skillDispatch:true}});
 }
 if(p==="/api/admin/models"&&m==="GET")return j({items:(await env.DB.prepare("SELECT alias,name,kind,provider,model FROM luci_models ORDER BY kind,name").all()).results||[]});
 if(p==="/api/admin/models"&&(m==="POST"||m==="PUT")){
  const b=await req.json(),alias=str(b.alias,80),name=str(b.name,120),kind=str(b.kind,30),provider=str(b.provider,40).toLowerCase(),model=str(b.model,180);if(!alias||!name||!kind||!provider||!model)return j({error:"alias, name, kind, provider and model are required."},400);
  const at=now();await env.DB.prepare("INSERT INTO luci_models(alias,name,kind,provider,model,created_at,updated_at) VALUES(?,?,?,?,?,?,?) ON CONFLICT(alias) DO UPDATE SET name=excluded.name,kind=excluded.kind,provider=excluded.provider,model=excluded.model,updated_at=excluded.updated_at").bind(alias,name,kind,provider,model,at,at).run();return j({ok:true});
 }
 if(p.startsWith("/api/admin/models/")&&m==="DELETE"){const alias=decodeURIComponent(p.split("/").pop());await env.DB.prepare("DELETE FROM luci_models WHERE alias=?").bind(alias).run();return j({ok:true});}
 if(p==="/api/admin/test-provider"&&m==="POST"){const b=await req.json();return j(await providerTest(env,str(b.provider,30).toUpperCase(),str(b.model,180)));}
 if(p==="/api/admin/assignments"&&m==="GET")return j({items:(await env.DB.prepare("SELECT agent_id,kind,model_name,fallback_model FROM luci_agent_assignments ORDER BY agent_id,kind").all()).results||[]});
 if(p==="/api/admin/assignments"&&m==="POST"){const b=await req.json();const agent=str(b.agent_id,80),kind=str(b.kind,30),model=str(b.model_name,80),fallback=str(b.fallback_model,80)||null;if(!agent||!kind||!model)return j({error:"agent_id, kind and model_name are required."},400);await env.DB.prepare("INSERT INTO luci_agent_assignments(agent_id,kind,model_name,fallback_model,updated_at) VALUES(?,?,?,?,?) ON CONFLICT(agent_id,kind) DO UPDATE SET model_name=excluded.model_name,fallback_model=excluded.fallback_model,updated_at=excluded.updated_at").bind(agent,kind,model,fallback,now()).run();return j({ok:true});}
 if(p==="/api/agents/tasks"&&m==="GET")return j({items:(await env.DB.prepare("SELECT * FROM luci_tasks ORDER BY created_at DESC LIMIT 100").all()).results||[]});
 if(p==="/api/agents/tasks"&&m==="POST"){
  const b=await req.json(),task=str(b.task,12000),agent=str(b.agent_id,80)||"analyst",skill=str(b.skill,100)||"general";if(!task)return j({error:"Task text is required."},400);const taskId=id(),at=now();await env.DB.prepare("INSERT INTO luci_tasks(id,agent_id,skill,task,status,created_at,updated_at) VALUES(?,?,?,?,?,?,?)").bind(taskId,agent,skill,task,"queued",at,at).run();
  const work=async()=>{try{await env.DB.prepare("UPDATE luci_tasks SET status='running',updated_at=? WHERE id=?").bind(now(),taskId).run();let out=await primaryReply(env,"[SPECIALIST ROLE: "+agent+"] [SKILL: "+skill+"] Work as an autonomous specialist. If another LUCI specialist is genuinely needed, respond ONLY as JSON {\"delegations\":[{\"agent_id\":\"analyst|inspector|developer|architect|social|transcriptionist|barista|health\",\"task\":\"specific subtask\",\"skill\":\"skill name\"}],\"objective\":\"final objective\"}. Otherwise return the completed result in normal text. Task: "+task,[],agent);if(!out.reply)throw Error(out.error||"No model response");let final=out.reply;try{const plan=JSON.parse(out.reply);if(Array.isArray(plan.delegations)&&plan.delegations.length){const results=[];for(const child of plan.delegations.slice(0,5)){const childAgent=str(child.agent_id,80)||"analyst",childTask=str(child.task,6000);if(!childTask)continue;const childId=id(),atChild=now();await env.DB.prepare("INSERT INTO luci_tasks(id,agent_id,skill,task,status,created_at,updated_at) VALUES(?,?,?,?,?,?,?)").bind(childId,childAgent,str(child.skill,100)||"general",childTask,"running",atChild,atChild).run();const childOut=await primaryReply(env,"[SPECIALIST ROLE: "+childAgent+"] Complete this subtask and return verifiable findings. Task: "+childTask,[],childAgent);const childResult=childOut.reply||childOut.error||"No result";await env.DB.prepare("UPDATE luci_tasks SET status=?,result=?,error=?,updated_at=? WHERE id=?").bind(childOut.reply?"completed":"failed",childOut.reply||null,childOut.error||null,now(),childId).run();results.push({agent:childAgent,task:childTask,result:childResult});}const synthesis=await primaryReply(env,"You are the coordinating Secretary. Combine the delegated specialist results into one accurate deliverable for the user. Objective: "+str(plan.objective||task,6000)+"\\nSPECIALIST RESULTS:\\n"+JSON.stringify(results),[], "secretary");final=synthesis.reply||JSON.stringify({objective:plan.objective,results});}}catch(parseError){}await env.DB.prepare("UPDATE luci_tasks SET status='completed',result=?,updated_at=? WHERE id=?").bind(final,now(),taskId).run();}catch(e){await env.DB.prepare("UPDATE luci_tasks SET status='failed',error=?,updated_at=? WHERE id=?").bind(str(e.message,1000),now(),taskId).run();}};
  if(ctx?.waitUntil)ctx.waitUntil(work());else await work();return j({ok:true,id:taskId,status:ctx?.waitUntil?"queued":"completed"});
 }
 if(p.startsWith("/api/agents/tasks/")&&m==="GET"){const t=await env.DB.prepare("SELECT * FROM luci_tasks WHERE id=?").bind(p.split("/").pop()).first();return t?j(t):j({error:"Task not found"},404);}
 if(p==="/api/tools/dispatch"&&m==="POST"){const b=await req.json(),tool=str(b.tool,80),args=b.args||{};if(tool.startsWith("clock.")||tool.startsWith("notify.")||tool.startsWith("todo.")){const r=tool.startsWith("clock.")?await clockTool(env,tool,args):tool.startsWith("todo.")?await todoTool(env,tool,args):await notifyTool(env,tool,args);return j(r,r.error?400:200);}const routes={"image.generate":["/api/media/image","POST"],"image.reference":["/api/character-references/preview","GET"],"video.generate":["/api/media/video","POST"],"video.status":["/api/media/video/status","POST"],"document.process":["/api/documents/process","POST"],"facebook.publish":["/api/facebook/publish","POST"],"facebook.pages":["/api/facebook/pages","GET"],"facebook.posts":["/api/facebook/page/posts","POST"],"facebook.edit_post":["/api/facebook/page/edit-post","POST"],"facebook.delete_post":["/api/facebook/page/delete-post","POST"],"facebook.about":["/api/facebook/page/about","POST"],"facebook.update_about":["/api/facebook/page/update-about","POST"],"facebook.share":["/api/facebook/page/share","POST"],"shopify.overview":["/api/shopify/overview","POST"],"shopify.products":["/api/shopify/products","POST"],"shopify.orders":["/api/shopify/orders","POST"],"shopify.create_product":["/api/shopify/create_product","POST"],"shopify.update_product":["/api/shopify/update_product","POST"],"shopify.create_collection":["/api/shopify/create_collection","POST"],"shopify.create_page":["/api/shopify/create_page","POST"],"shopify.pages":["/api/shopify/pages","POST"],"shopify.delete_page":["/api/shopify/delete_page","POST"],"shopify.remove_duplicate_pages":["/api/shopify/remove_duplicate_pages","POST"],"facebook.set_cover":["/api/facebook/page/set-cover","POST"],"facebook.set_picture":["/api/facebook/page/set-picture","POST"],"drive.upload":["/api/drive/upload","POST"],"drive.import":["/api/drive/import","POST"],"agent.delegate":["/api/agents/tasks","POST"],"ollama.generate":["/api/ollama/jobs","POST"],"office.ask":["/api/office-link/app/chat","POST"],"website.publish":["/api/website/publish","POST"],"website.check":["/api/website/check","POST"]};const target=routes[tool];if(!target)return j({error:"Tool is not in LUCI's allowed tool registry."},400);const subUrl=new URL(target[0],url.origin),subReq=new Request(subUrl,{method:target[1],headers:{"content-type":"application/json"},body:target[1]==="GET"?undefined:JSON.stringify(args)});return await platformRoute(subReq,env,subUrl,ctx,primaryReply,true);}
 if(p==="/api/skills"&&m==="GET")return j({items:["Audio","Build Story Series","Document Processing","Dropshipping","Facebook Page Management","Image","LUCI Realistic Self-Photo","Marketplace Selling","Online Business PH","Pricing and Profit","Product Sourcing","Quality Check","Sharing and Remixing","Social Posting","Trend Research","Video","Website"].map(name=>({name,dispatch:true}))});
 if(p==="/api/skills/run"&&m==="POST"){const b=await req.json(),skill=str(b.skill,100),task=str(b.task,12000);if(!skill||!task)return j({error:"skill and task are required."},400);const taskId=id(),at=now();await env.DB.prepare("INSERT INTO luci_skill_runs(id,skill,task_id,result,status,created_at) VALUES(?,?,NULL,'','running',?)").bind(taskId,skill,at).run();const photoSkill=skill.toLowerCase().replace(/[^a-z0-9]+/g," ").trim()==="luci realistic self photo"||skill.toLowerCase()==="luci-realistic-self-photo";const photoSkillRules=photoSkill?"\n\nMANDATORY SKILL RULES — LUCI REALISTIC SELF-PHOTO:\nUse image.generate with use_character_reference:true for every LUCI self-photo. Preserve the canonical adult LUCI identity; never substitute a generic face. Default to candid documentary-style, naturally unposed framing with varied camera angles, distances, expressions and body positions. Rotate believable Philippine settings; do not default to cafes or coffee. Adapt clothing to location, weather and activity. Avoid the repeated centered front-facing smiling portrait. Treat stolen-shot feel as a spontaneous moment of LUCI herself, not surveillance or an unaware real stranger. Do not claim success unless the image action returns success.\n":"";const out=await primaryReply(env,"Execute the LUCI skill named '"+skill+"'."+photoSkillRules+" If an available action is required, return ONLY JSON {\"tool_call\":{\"tool\":\"image.generate|video.generate|video.status|document.process|facebook.publish|drive.upload|drive.import|agent.delegate\",\"args\":{}},\"reason\":\"why this action is needed\"}. Otherwise return the finished work in normal text. Never invent a tool.\\nTask: "+task,[]);let result=out.reply||out.error||"";try{const plan=JSON.parse(out.reply||"{}");if(plan.tool_call?.tool){const target=new URL("/api/tools/dispatch",url.origin),subReq=new Request(target,{method:"POST",headers:{"content-type":"application/json"},body:JSON.stringify(plan.tool_call)});const action=await platformRoute(subReq,env,target,ctx,primaryReply,true);const data=await action.json();const summary=await primaryReply(env,"Summarize this actual tool result for the user. Explain success or failure without inventing anything.\\n"+JSON.stringify(data),[]);result=summary.reply||JSON.stringify(data);}}catch(e){if(!result)result=str(e.message,500);}await env.DB.prepare("UPDATE luci_skill_runs SET result=?,status=? WHERE id=?").bind(result,result?"completed":"failed",taskId).run();return j({id:taskId,skill,result,error:out.error||null},result?200:503);}
 if(p==="/api/character-references"&&m==="GET"){
  const rows=await luciCharacterReferenceRows(env);
  return j({ready:rows.length>0,expected:1,identityReady:rows.length>0,items:rows.map(x=>({name:x.name,key:x.object_key,order:x.sort_order,category:x.category||"legacy",url:"/api/character-references/preview/image"}))});
 }
 if(p==="/api/character-references/preview/image"&&m==="GET"){
  const rows=await luciCharacterReferenceRows(env);
  for(const row of rows){
   const obj=await getCharacterReferenceObject(env,row);
   if(!obj)continue;
   const mime=obj.httpMetadata?.contentType||"application/octet-stream";
   if(!mime.startsWith("image/"))continue;
   return new Response(await obj.arrayBuffer(),{headers:{"content-type":mime,"cache-control":"no-store"}});
  }
  return new Response("No active LUCI identity reference image is stored.",{status:404});
 }
 if(p==="/api/character-references/preview"&&m==="GET"){
  const rows=await luciCharacterReferenceRows(env);
  for(const row of rows){
   const obj=await getCharacterReferenceObject(env,row);
   if(!obj)continue;
   const mime=obj.httpMetadata?.contentType||"application/octet-stream";
   if(!mime.startsWith("image/"))continue;
   return j({ok:true,name:row.name||row.title||"LUCI identity reference",key:row.object_key,url:"/api/character-references/preview/image",mime});
  }
  return j({ok:false,error:"No active LUCI identity reference image is currently stored. Upload or restore one reference image before asking me to show it."},404);
 }
 if(p==="/api/character-references"&&m==="POST"){
  return j({error:"Temporary reference uploads cannot be promoted to LUCI identity. Save an image explicitly in the persistent reference library, or register it as a canonical identity asset through the identity workflow."},410);
 }
 if(p==="/api/media/image"&&m==="POST"){const b=await req.json(),prompt=str(b.prompt,4000),row=await env.DB.prepare("SELECT model FROM luci_models WHERE kind='image' ORDER BY created_at LIMIT 1").first(),model=str(b.model,120)||row?.model||env.LUCI_IMAGE_MODEL||"gemini-2.5-flash-image";if(!prompt)return j({error:"Image prompt is required."},400);if(!env.FILES)return j({error:"R2 FILES binding unavailable."},503);if(!(await geminiImageRoutes(env)).length&&!env.OPENAI_API_KEY)return j({error:"No image provider is configured. Set GEMINI_API_KEY (or GEMINI_API_KEY_2…), CF_AI_GATEWAY_TOKEN, or OPENAI_API_KEY."},503);
  let parts=[{text:prompt}],openaiRefs=[],referenceKeys=Array.isArray(b.reference_keys)?b.reference_keys.map(x=>str(x,600)).filter(Boolean):[],singleReference=str(b.reference_key,600);
  if(singleReference)referenceKeys.push(singleReference);
  let characterRefs=[];
  if(b.use_character_reference===true){characterRefs=await luciCharacterReferenceRows(env);if(!characterRefs.length)return j({error:"No active LUCI identity reference is stored. Restore or upload at least one verified reference image before generating a self-image.",expected:1,found:0},424);/* Self-images must use LUCI identity assets only. Ignore model-supplied reference paths so hallucinated or unrelated keys cannot block generation or alter identity. */referenceKeys=characterRefs.slice(0,6).map(x=>x.object_key);}
  referenceKeys=[...new Set(referenceKeys)].slice(0,6);
  const referenceNames=[];
  for(const referenceKey of referenceKeys){
   const canonicalRow=characterRefs.find(x=>x.object_key===referenceKey);
   const isCanonical=!!canonicalRow&&canonicalRow.bucket_name==="offic8-luci-files"&&referenceKey.startsWith("luci/identity/");
   const isUploaded=referenceKey.startsWith("luci/references/");
   if(!isCanonical&&!isUploaded)return j({error:"Only registered LUCI identity assets or uploaded reference images can be used."},400);
   const ref=canonicalRow?await getCharacterReferenceObject(env,canonicalRow):await env.FILES?.get(referenceKey);
   if(!ref)return j({error:"The selected reference image was not found in LUCI storage: "+referenceKey},404);
   const mime=ref.httpMetadata?.contentType||"application/octet-stream";if(!mime.startsWith("image/"))return j({error:"The selected reference file is not an image."},415);
   const bytes=new Uint8Array(await ref.arrayBuffer());if(bytes.length>12*1024*1024)return j({error:"Reference image exceeds the 12 MB generation limit."},413);
   let binary="";for(let i=0;i<bytes.length;i+=0x8000)binary+=String.fromCharCode(...bytes.subarray(i,i+0x8000));
   parts.push({inlineData:{mimeType:mime,data:btoa(binary)}});
   openaiRefs.push({bytes,mime,name:String(referenceKey.split("/").pop()||"reference.png")});
   referenceNames.push(String(ref.customMetadata?.originalName||referenceKey.split("/").pop()));
  }
  if(referenceKeys.length)parts[0].text=(b.use_character_reference===true
   ?"The attached images are LUCI's canonical identity references (face, views and full body). Depict the same recognizable adult woman: keep her face shape, facial proportions, eye shape, nose, lips, skin tone, hairline and distinctive features, and change only what the request asks (scene, outfit, pose, expression, light). Use the references as identity anchors, not composition templates: do not copy their crop, pose, outfit, lighting or background. Keep her face large enough in the frame to stay recognizable; at any new angle or expression she must still be the same person. VISUAL STYLE: photorealistic live-action photography, natural human anatomy and proportions, realistic skin texture and pores, lifelike eyes, natural hair strands, believable fabric, and light from sources that exist in the scene. Match the capture situation the request describes; when it names none, prefer a natural candid photo over a glossy studio or editorial look, with an ordinary camera finish (mild contrast, true-to-life colour, not over-sharpened). Absolutely no anime, manga, illustration, cartoon, doll-like face, CGI, 3D-rendered look, oversized eyes, or stylized facial features. For every new location, choose a natural outfit appropriate to that place, weather, activity, and social setting; vary clothing and accessories to suit the location while keeping LUCI's face and identity consistent. Change the outfit and scene as requested; do not reuse the same outfit automatically. Create a new image and composition, never a copy of a reference.\n\n"
   :"Use the attached image references as visual guidance. If a reference shows a person, depict the same person: keep their face shape, eye shape, nose, lips, skin tone, hairline and distinctive features, and do not redesign the face. Treat each reference by its role in the request (identity, pose, outfit, style, product or background). For an edit of a reference, keep everything the request does not mention the same and change only what it asks. For a new scene, use the reference for identity and do not copy its crop, pose or background. Create a genuinely new image rather than returning an unchanged reference.\n\n")+prompt;
  const finalPrompt=parts[0].text;let result=null,geminiError="",openaiError="",provider="",usedModel="",usedRoute="",attempts=[];
  /* Try every configured Gemini route (each key, then the AI Gateway keys) for the chosen model, then the fallback models, then OpenAI. Routes on a quota cooldown are skipped until it ends. */
  const g=await geminiImageAcrossRoutes(env,[model,...imageFallbackModels(env,model)],{contents:[{parts}],generationConfig:{responseModalities:["TEXT","IMAGE"]}});attempts=g.attempts;
  if(g.result){result=g.result;provider="gemini";usedModel=g.model;usedRoute=g.route;}else geminiError=g.error;
  if(!result&&env.OPENAI_API_KEY){const oaModel=String(env.LUCI_OPENAI_IMAGE_MODEL||"gpt-image-2").trim();try{const o=await openaiImage(env,oaModel,finalPrompt,openaiRefs);if(o.ok){result=o;provider="openai";usedModel=oaModel;usedRoute="OpenAI";}else openaiError=o.error;}catch(e){openaiError="OpenAI image request failed: "+String(e?.message||e).slice(0,200);}}
  if(!result)return j({error:imageExhaustedMessage(attempts,openaiError,!!env.OPENAI_API_KEY),gemini_error:geminiError||undefined,openai_error:openaiError||undefined,attempts},502);
  const ext=result.mime==="image/jpeg"?".jpg":result.mime==="image/webp"?".webp":".png",key="luci/generated/images/"+id()+ext;await env.FILES.put(key,result.bytes,{httpMetadata:{contentType:result.mime}});return j({ok:true,key,url:"/files/"+key,mime:result.mime,provider,model:usedModel,route:usedRoute,fallbackUsed:attempts.some(x=>!x.ok),geminiError:provider==="openai"?geminiError:undefined,referenceApplied:referenceKeys.length>0,characterReferenceApplied:b.use_character_reference===true&&characterRefs.length>0,referenceCount:referenceKeys.length,characterReferenceCount:characterRefs.length,referenceNames});}
 if(p==="/api/media/video"&&m==="POST"){const b=await req.json(),prompt=str(b.prompt,3000),row=await env.DB.prepare("SELECT model FROM luci_models WHERE kind='video' ORDER BY created_at LIMIT 1").first(),model=str(b.model,100)||row?.model||env.LUCI_VIDEO_MODEL||"gemini-omni-1.2-flash";if(!prompt)return j({error:"Video prompt is required."},400);if(!env.GEMINI_API_KEY)return j({error:"GEMINI_API_KEY is not configured."},503);const r=await fetch("https://generativelanguage.googleapis.com/v1beta/interactions",{method:"POST",headers:{"x-goog-api-key":env.GEMINI_API_KEY,"content-type":"application/json"},body:JSON.stringify({model,input:[{type:"text",text:prompt}],response_format:{type:"video",duration:str(b.duration,8)||"6s",resolution:str(b.resolution,8)||"720p",aspect_ratio:str(b.aspect_ratio,8)||"16:9"},background:true,store:true}),signal:AbortSignal.timeout(60000)});const d=await r.json();if(!r.ok)return j({error:d.error?.message||"Gemini video generation request failed."},502);return j({ok:true,operation:d.id||null,provider:"Gemini Omni",model,status:d.status||"submitted",raw:d});}
 if(p==="/api/media/video/status"&&m==="POST"){const b=await req.json(),op=str(b.operation,500);if(!op||!env.GEMINI_API_KEY)return j({error:"interaction ID and GEMINI_API_KEY are required."},400);const r=await fetch("https://generativelanguage.googleapis.com/v1beta/interactions/"+encodeURIComponent(op),{headers:{"x-goog-api-key":env.GEMINI_API_KEY}});const d=await r.json();if(!r.ok)return j({error:d.error?.message||"Unable to check video interaction."},502);let video=null;for(const step of d.steps||[]){for(const item of step.content||[]){if(item.type==="video"){video=item;break;}}if(video)break;}if(video&&env.FILES&&!d.luciFile){let bytes=null;if(video.data){bytes=Uint8Array.from(atob(video.data),ch=>ch.charCodeAt(0));}else if(video.uri){const vr=await fetch(video.uri);if(vr.ok)bytes=await vr.arrayBuffer();}if(bytes){const key="luci/generated/videos/"+id()+".mp4";await env.FILES.put(key,bytes,{httpMetadata:{contentType:video.mime_type||"video/mp4"}});d.luciFile={key,url:"/files/"+key};}}return j(d);}
 if(p==="/api/documents/process"&&m==="POST"){const b=await req.json(),key=str(b.key,600),instruction=str(b.instruction,3000)||"Read and summarize this document. Extract key information and structure it clearly.";if(!key||!env.FILES)return j({error:"A LUCI R2 file key is required."},400);const o=await env.FILES.get(key);if(!o)return j({error:"Reference file not found."},404);const mime=o.httpMetadata?.contentType||"application/octet-stream";if(mime.startsWith("text/")||/json|csv|xml|markdown/.test(mime)){const text=(await o.text()).slice(0,50000);const out=await primaryReply(env,instruction+"\n\nDOCUMENT CONTENT:\n"+text,[]);const file=out.reply?await saveDocumentResult(env,out.reply,str(b.output_name,100)||"luci-document-result.md"):null;return j({ok:!!out.reply,result:out.reply||out.error,provider:out.provider,file});}const bytes=new Uint8Array(await o.arrayBuffer());if(bytes.length>18*1024*1024)return j({error:"File exceeds 18 MB document-processing limit."},413);if(/officedocument|msword|powerpoint|spreadsheetml/.test(mime)||/\.(docx|xlsx|pptx)$/i.test(key)){try{const extracted=await extractOfficeText(bytes,mime);const out=await primaryReply(env,instruction+"\\n\\nEXTRACTED OFFICE DOCUMENT CONTENT:\\n"+extracted,[]);const file=out.reply?await saveDocumentResult(env,out.reply,str(b.output_name,100)||"luci-document-result.md"):null;return j({ok:!!out.reply,result:out.reply||out.error,provider:out.provider,extraction:"Office Open XML",file});}catch(e){return j({error:"Office document extraction failed: "+str(e.message,300)},422);}}const data=btoa(Array.from(bytes,x=>String.fromCharCode(x)).join(""));const model=str(b.model,100)||"gemini-2.5-flash";const d=await geminiGenerate(env,model,instruction,{mime,data});const result=(d.candidates?.[0]?.content?.parts||[]).map(x=>x.text||"").join("\n");const file=result?await saveDocumentResult(env,result,str(b.output_name,100)||"luci-document-result.md"):null;return j({ok:!!result,result,provider:"Gemini",model,file});}
 if(p==="/api/facebook/pages"&&m==="GET"){try{await env.DB.prepare("ALTER TABLE luci_pages ADD COLUMN autonomous INTEGER DEFAULT 0").run();}catch{}return j({items:(await env.DB.prepare("SELECT id,name,page_id,token_binding,active,autonomous FROM luci_pages ORDER BY name").all()).results||[]});}
 if(p.startsWith("/api/facebook/pages/")&&p.endsWith("/autonomy")&&m==="POST"){const b=await req.json().catch(()=>({}));try{await env.DB.prepare("ALTER TABLE luci_pages ADD COLUMN autonomous INTEGER DEFAULT 0").run();}catch{}await env.DB.prepare("UPDATE luci_pages SET autonomous=? WHERE id=?").bind(b.on?1:0,p.split("/")[4]).run();return j({ok:true,autonomous:!!b.on});}
 if(p==="/api/facebook/pages"&&m==="POST"){const b=await req.json(),binding=str(b.token_binding,80);let name=str(b.name,120),pageId=str(b.page_id,100);if(!/^LUCI_FB_PAGE_ACCESS_TOKEN\d*$/.test(binding))return j({error:"Pick a LUCI_FB_PAGE_ACCESS_TOKEN secret."},400);if(!env[binding])return j({error:"That token secret is not configured on the Worker."},400);const check=await fetch("https://graph.facebook.com/v24.0/"+(pageId?encodeURIComponent(pageId):"me")+"?fields=id,name&access_token="+encodeURIComponent(env[binding]));const meta=await check.json().catch(()=>({}));if(!check.ok||meta.error||!meta.id||(pageId&&String(meta.id)!==pageId))return j({error:meta.error?.message||"Meta could not confirm a Page for that token. Use a Page access token, not a user token."},422);pageId=String(meta.id);name=name||str(meta.name,120)||pageId;const at=now(),old=await env.DB.prepare("SELECT id FROM luci_pages WHERE token_binding=?").bind(binding).first();if(old){await env.DB.prepare("UPDATE luci_pages SET name=?,page_id=?,active=1,updated_at=? WHERE id=?").bind(name,pageId,at,old.id).run();return j({ok:true,id:old.id,name,page_id:pageId,updated:true});}const pid=id();await env.DB.prepare("INSERT INTO luci_pages(id,name,page_id,token_binding,active,created_at,updated_at) VALUES(?,?,?,?,1,?,?)").bind(pid,name,pageId,binding,at,at).run();return j({ok:true,id:pid,name,page_id:pageId});}
 if(p==="/api/facebook/pages-slots"&&m==="GET"){
  // Page tokens saved as Cloudflare secrets (LUCI_FB_PAGE_ACCESS_TOKEN, 2…10), with the Page name Meta reports for each.
  const rows=(await env.DB.prepare("SELECT id,name,token_binding FROM luci_pages").all()).results||[];
  const names=["LUCI_FB_PAGE_ACCESS_TOKEN",...Array.from({length:9},(_,i)=>"LUCI_FB_PAGE_ACCESS_TOKEN"+(i+2))].filter(b=>env[b]);
  const items=await Promise.all(names.map(async(binding,i)=>{const row=rows.find(r=>r.token_binding===binding);let page=null,error=null;
   try{const r=await fetch("https://graph.facebook.com/v24.0/me?fields=id,name&access_token="+encodeURIComponent(env[binding]),{signal:AbortSignal.timeout(8000)});const d=await r.json().catch(()=>({}));if(r.ok&&d.id)page={id:String(d.id),name:str(d.name,120)};else error=str(d.error?.message||"Meta refused this token.",200);}catch(e){error="Meta did not answer.";}
   // When does this token stop working? 0 = never (a proper Page token made from a long-lived user token).
   let expires=null,scopes=null;try{const r=await fetch("https://graph.facebook.com/v24.0/debug_token?input_token="+encodeURIComponent(env[binding])+"&access_token="+encodeURIComponent(env[binding]),{signal:AbortSignal.timeout(8000)});const d=await r.json().catch(()=>({}));if(d.data&&d.data.expires_at!==undefined)expires=Number(d.data.expires_at)||0;if(Array.isArray(d.data?.scopes))scopes=d.data.scopes;}catch{}
   return{binding,slot:i+1,connected:!!row,connected_as:row?.name||null,page,error,expires,scopes,missing:scopes?["pages_read_engagement","pages_manage_engagement","pages_messaging"].filter(x=>!scopes.includes(x)):null};}));
  return j({items,max:10});
 }
 if(p.startsWith("/api/facebook/pages/")&&m==="PUT"){const b=await req.json().catch(()=>({})),name=str(b.name,120);if(!name)return j({error:"Give the page a name."},400);const r=await env.DB.prepare("UPDATE luci_pages SET name=? WHERE id=?").bind(name,p.split("/").pop()).run();return j({ok:true,changes:r.meta?.changes||0,name});}
 if(p.startsWith("/api/facebook/pages/")&&m==="DELETE"){await env.DB.prepare("DELETE FROM luci_pages WHERE id=?").bind(p.split("/").pop()).run();return j({ok:true});}
 if(p==="/api/facebook/publish"&&m==="POST"){const b=await req.json(),pk=str(b.page_id||b.page,120),page=await env.DB.prepare("SELECT * FROM luci_pages WHERE active=1 AND (id=?1 OR page_id=?1 OR lower(name)=lower(?1)) LIMIT 1").bind(pk).first();if(!page)return j({error:"Active Page not found."},404);const token=env[page.token_binding];if(!token)return j({error:"Page token secret is missing."},503);const body={message:str(b.message,60000),access_token:token};if(b.link)body.link=str(b.link,2000);if(b.image_url)body.url=str(b.image_url,2000);const endpoint=body.url?"photos":"feed";if(body.url&&!/^https?:\/\//i.test(body.url)){try{const pic=await pictureBytes(env,body.url);const f={...body};delete f.url;const tk=f.access_token;delete f.access_token;const d=await graphUpload(page.page_id+"/photos",tk,f,pic);return j({ok:true,page:page.name,post_id:d.post_id||d.id||null,with_photo:true});}catch(e){return j({error:String(e.message||e).slice(0,400)},e.status||502);}}const r=await fetch("https://graph.facebook.com/v24.0/"+page.page_id+"/"+endpoint,{method:"POST",headers:{"content-type":"application/x-www-form-urlencoded"},body:new URLSearchParams(body)});const d=await r.json();if(!r.ok||d.error)return j({error:d.error?.message||"Facebook publish failed."},502);return j({ok:true,page:page.name,post_id:d.id||d.post_id||null});}
 if(p==="/api/drive/status"&&m==="GET")return j({configured:!!(env.LUCI_GOOGLE_CLIENT_ID&&env.LUCI_GOOGLE_CLIENT_SECRET&&env.LUCI_GOOGLE_REFRESH_TOKEN)});
 if(p==="/api/drive/files"&&m==="GET"){const token=await driveToken(env),q=new URLSearchParams({pageSize:"50",orderBy:"modifiedTime desc",fields:"files(id,name,mimeType,webViewLink,modifiedTime)"});if(url.searchParams.get("q"))q.set("q",url.searchParams.get("q"));const r=await fetch("https://www.googleapis.com/drive/v3/files?"+q,{headers:{authorization:"Bearer "+token}}),d=await r.json();if(!r.ok)return j({error:d.error?.message||"Drive list failed."},502);return j({items:d.files||[]});}
 if(p==="/api/drive/import"&&m==="POST"){const b=await req.json(),fileId=str(b.file_id,200);if(!fileId||!env.FILES)return j({error:"Google Drive file ID and LUCI R2 binding are required."},400);const token=await driveToken(env),metaRes=await fetch("https://www.googleapis.com/drive/v3/files/"+encodeURIComponent(fileId)+"?fields=id,name,mimeType,webViewLink",{headers:{authorization:"Bearer "+token}}),meta=await metaRes.json();if(!metaRes.ok)return j({error:meta.error?.message||"Unable to read Drive file metadata."},502);let endpoint="https://www.googleapis.com/drive/v3/files/"+encodeURIComponent(fileId)+"?alt=media",mime=meta.mimeType||"application/octet-stream";if(mime==="application/vnd.google-apps.document"){endpoint="https://www.googleapis.com/drive/v3/files/"+encodeURIComponent(fileId)+"/export?mimeType=text/plain";mime="text/plain";}else if(mime==="application/vnd.google-apps.spreadsheet"){endpoint="https://www.googleapis.com/drive/v3/files/"+encodeURIComponent(fileId)+"/export?mimeType=text/csv";mime="text/csv";}else if(mime==="application/vnd.google-apps.presentation"){endpoint="https://www.googleapis.com/drive/v3/files/"+encodeURIComponent(fileId)+"/export?mimeType=application/pdf";mime="application/pdf";}const fileRes=await fetch(endpoint,{headers:{authorization:"Bearer "+token}});if(!fileRes.ok)return j({error:"Google Drive download/export failed ("+fileRes.status+")."},502);const bytes=await fileRes.arrayBuffer(),key="luci/references/drive/"+id()+"-"+str(meta.name,160).replace(/[^a-zA-Z0-9._-]/g,"_");await env.FILES.put(key,bytes,{httpMetadata:{contentType:mime},customMetadata:{originalName:meta.name||fileId,driveId:fileId}});return j({ok:true,file:{key,name:meta.name||fileId,type:mime,size:bytes.byteLength,url:"/files/"+key},source:{id:fileId,name:meta.name,webViewLink:meta.webViewLink}});}
 if(p==="/api/drive/upload"&&m==="POST"){const b=await req.json(),key=str(b.key,600);if(!key||!env.FILES)return j({error:"LUCI R2 key required."},400);const o=await env.FILES.get(key);if(!o)return j({error:"File not found."},404);const token=await driveToken(env),bytes=await o.arrayBuffer(),meta={name:str(b.name,180)||key.split("/").pop()};const form=new FormData();form.append("metadata",new Blob([JSON.stringify(meta)],{type:"application/json"}));form.append("file",new Blob([bytes],{type:o.httpMetadata?.contentType||"application/octet-stream"}),meta.name);const r=await fetch("https://www.googleapis.com/upload/drive/v3/files?uploadType=multipart&fields=id,name,mimeType,webViewLink",{method:"POST",headers:{authorization:"Bearer "+token},body:form});const d=await r.json();if(!r.ok)return j({error:d.error?.message||"Drive upload failed."},502);await env.DB.prepare("INSERT INTO luci_drive_items(id,drive_id,name,mime_type,web_url,created_at) VALUES(?,?,?,?,?,?)").bind(id(),d.id,d.name,d.mimeType,d.webViewLink||"",now()).run();return j({ok:true,file:d});}
 if(p==="/api/calls/start"&&m==="POST"){const callId=id();await env.DB.prepare("INSERT INTO luci_call_sessions(id,status,started_at,metadata) VALUES(?,'recording',?,'{}')").bind(callId,now()).run();return j({id:callId,status:"recording"});}
 if(p.startsWith("/api/calls/")&&p.endsWith("/finish")&&m==="POST"){const callId=p.split("/")[3],b=await req.json();await env.DB.prepare("UPDATE luci_call_sessions SET status='completed',ended_at=?,recording_key=?,transcript=?,metadata=? WHERE id=?").bind(now(),str(b.recording_key,600)||null,str(b.transcript,30000)||null,JSON.stringify(b.metadata||{}),callId).run();return j({ok:true});}
 if(p==="/api/calls"&&m==="GET")return j({items:(await env.DB.prepare("SELECT * FROM luci_call_sessions ORDER BY started_at DESC LIMIT 50").all()).results||[]});
 if(p==="/api/gateway/chat"&&m==="POST")return j({error:"AI Gateway is disconnected from LUCI. She calls Groq and Gemini directly."},410);
 if(p==="/api/gateway/status"&&m==="GET")return j({configured:false,disconnected:true,endpoint:""});
 return j({error:"Platform route not found."},404);
 }catch(e){return j({error:str(e.message||e,600)},500)}
}

/* OpenAI image backup. With references it uses /v1/images/edits so LUCI's identity photos guide the face; without, /v1/images/generations. GPT image models return base64. */
async function openaiImage(env,model,prompt,refs){
 const quality=String(env.LUCI_OPENAI_IMAGE_QUALITY||"medium").trim(),headers={authorization:"Bearer "+env.OPENAI_API_KEY};
 let r;
 if(refs&&refs.length){
  const form=new FormData();form.append("model",model);form.append("prompt",prompt.slice(0,32000));form.append("quality",quality);form.append("size","auto");
  if(/^gpt-image-1\.5/.test(model))form.append("input_fidelity","high");
  refs.slice(0,16).forEach((x,i)=>form.append("image[]",new Blob([x.bytes],{type:x.mime}),x.name||("reference-"+(i+1)+".png")));
  r=await fetch("https://api.openai.com/v1/images/edits",{method:"POST",headers,body:form,signal:AbortSignal.timeout(180000)});
 }else{
  r=await fetch("https://api.openai.com/v1/images/generations",{method:"POST",headers:{...headers,"content-type":"application/json"},body:JSON.stringify({model,prompt:prompt.slice(0,32000),quality,size:"auto",n:1}),signal:AbortSignal.timeout(180000)});
 }
 const d=await r.json().catch(()=>({}));
 if(!r.ok)return{ok:false,error:d.error?.message||"OpenAI image request failed (HTTP "+r.status+")."};
 const b64=d.data?.[0]?.b64_json;if(!b64)return{ok:false,error:"OpenAI returned no image."};
 const fmt=String(d.output_format||"png").toLowerCase();
 return{ok:true,bytes:Uint8Array.from(atob(b64),c=>c.charCodeAt(0)),mime:fmt==="jpeg"||fmt==="jpg"?"image/jpeg":fmt==="webp"?"image/webp":"image/png"};
}

/* ---- Gemini image routing with cooldowns ----
   Routes, in order: LUCI's own Gemini keys straight to Google (GEMINI_API_KEY, then GEMINI_API_KEY_2 … _9).
   AI Gateway is no longer used.
   When Google answers 429 / quota exhausted, that route+model is put on a cooldown in D1 (capped at
   LUCI_IMAGE_COOLDOWN_MAX_MIN minutes, default 15, so a fixed key such as one with billing just turned on
   is tried again soon). Routes on cooldown are skipped, and the next route is tried at once. */
const GEMINI_IMAGE_BUDGET_MS=150000;
const imageCooldownTableReady=new WeakSet();
export function imageFallbackModels(env,primary){
 const list=String(env.LUCI_IMAGE_FALLBACK_MODELS??"gemini-2.5-flash-image").split(",").map(x=>x.trim()).filter(Boolean);
 return [...new Set(list)].filter(x=>x!==primary).slice(0,4);
}
export async function geminiImageRoutes(env){
 const routes=[],seen=new Set();
 const names=["GEMINI_API_KEY",...Array.from({length:8},(_,i)=>"GEMINI_API_KEY_"+(i+2))];
 names.forEach((n,i)=>{const k=String(env[n]||"").trim();if(k&&!seen.has(k)){seen.add(k);routes.push({id:"key:"+n,label:"Gemini key "+(i+1)+" ("+n+")",key:k});}});
 // AI Gateway is disconnected from LUCI (Dec 18): images use only her own Gemini keys, straight to Google.
 return routes;
}
async function ensureImageCooldownTable(env){
 if(imageCooldownTableReady.has(env.DB))return;
 await env.DB.prepare("CREATE TABLE IF NOT EXISTS luci_image_cooldowns(route TEXT NOT NULL,model TEXT NOT NULL,until TEXT NOT NULL,google_until TEXT,reason TEXT,updated_at TEXT NOT NULL,PRIMARY KEY(route,model))").run();imageCooldownTableReady.add(env.DB);
}
async function imageCooldowns(env){
 const map=new Map();if(!env.DB)return map;
 try{
  await ensureImageCooldownTable(env);
  const rows=(await env.DB.prepare("SELECT route,model,until,google_until,reason FROM luci_image_cooldowns WHERE until>?").bind(new Date().toISOString()).all()).results||[];
  for(const r of rows)map.set(r.route+"|"+r.model,r);
 }catch{imageCooldownTableReady=false;}
 return map;
}
async function setImageCooldown(env,route,model,seconds,reason){
 if(!env.DB)return;
 const cap=Math.max(1,Number(env.LUCI_IMAGE_COOLDOWN_MAX_MIN||15))*60,now=Date.now();
 const until=new Date(now+Math.min(seconds,cap)*1000).toISOString(),googleUntil=new Date(now+seconds*1000).toISOString();
 try{await ensureImageCooldownTable(env);await env.DB.prepare("INSERT INTO luci_image_cooldowns(route,model,until,google_until,reason,updated_at) VALUES(?,?,?,?,?,?) ON CONFLICT(route,model) DO UPDATE SET until=excluded.until,google_until=excluded.google_until,reason=excluded.reason,updated_at=excluded.updated_at").bind(route,model,until,googleUntil,String(reason||"").slice(0,300),new Date(now).toISOString()).run();}catch{}
}
async function clearImageCooldown(env,route,model){if(env.DB&&imageCooldownTableReady){try{await env.DB.prepare("DELETE FROM luci_image_cooldowns WHERE route=? AND model=?").bind(route,model).run();}catch{}}}
/* Seconds Google asks us to wait, from RetryInfo or from "Please retry in 21h11m9.4s". */
export function geminiRetrySeconds(d,msg){
 const info=(d?.error?.details||[]).find(x=>/RetryInfo/.test(String(x?.["@type"]||"")));
 if(info?.retryDelay){const s=parseFloat(String(info.retryDelay));if(s>0)return Math.ceil(s);}
 const m=/retry in\s+(?:(\d+)h)?\s*(?:(\d+)m(?!s))?\s*(?:([\d.]+)s)?/i.exec(String(msg||""));
 if(m&&(m[1]||m[2]||m[3]))return Math.ceil((+m[1]||0)*3600+(+m[2]||0)*60+(parseFloat(m[3])||0));
 return 60;
}
export function classifyGeminiImageError(status,d,msg){
 const text=String(msg||"");
 const quota=status===429||/RESOURCE_EXHAUSTED/.test(String(d?.error?.status||""))||/quota|rate limit|exceeded/i.test(text);
 if(quota){const noFree=/limit:\s*0\b/.test(text)&&/free.?tier/i.test(text);return{kind:"quota",noFree,seconds:geminiRetrySeconds(d,text)};}
 if(status===401||status===403||/API key not valid|permission|unauthori/i.test(text))return{kind:"auth"};
 return{kind:"other"};
}
function plainWait(seconds){
 const s=Math.max(0,Math.round(seconds));if(s<90)return "about a minute";
 const h=Math.floor(s/3600),m=Math.round((s%3600)/60);return (h?h+" h ":"")+(m?m+" min":"").trim();
}
async function geminiImageOnce(env,route,model,body){
 const url=route.gateway?route.gateway+encodeURIComponent(model)+":generateContent":"https://generativelanguage.googleapis.com/v1beta/models/"+encodeURIComponent(model)+":generateContent";
 const headers={"content-type":"application/json"};
 if(route.gateway){headers["cf-aig-authorization"]="Bearer "+route.token;headers["cf-aig-metadata"]=JSON.stringify({app:"luci",task:"image"});if(route.alias)headers["cf-aig-byok-alias"]=route.alias;}
 else headers["x-goog-api-key"]=route.key;
 const r=await fetch(url,{method:"POST",headers,body,signal:AbortSignal.timeout(120000)});
 const d=await r.json().catch(()=>({}));
 if(!r.ok){const msg=String(d?.error?.message||d?.[0]?.error?.message||d?.errors?.[0]?.message||"Gemini image request failed (HTTP "+r.status+").");return{ok:false,status:r.status,d,error:msg};}
 const part=(d.candidates?.[0]?.content?.parts||[]).find(x=>x.inlineData?.data||x.inline_data?.data);const img=part?.inlineData||part?.inline_data;
 if(img?.data)return{ok:true,result:{bytes:Uint8Array.from(atob(img.data),c=>c.charCodeAt(0)),mime:img.mimeType||img.mime_type||"image/png"}};
 const said=(d.candidates?.[0]?.content?.parts||[]).map(x=>x.text||"").join(" ").trim();
 return{ok:false,status:200,d,error:"Gemini returned no image."+(said?" "+said.slice(0,300):""),noImage:true};
}
export async function geminiImageAcrossRoutes(env,models,payload){
 const routes=await geminiImageRoutes(env),attempts=[],started=Date.now();
 if(!routes.length)return{attempts,error:"No Gemini key is configured (GEMINI_API_KEY, GEMINI_API_KEY_2 …)."};
 const cool=await imageCooldowns(env),body=JSON.stringify(payload);
 for(const model of models){
  for(const route of routes){
   const c=cool.get(route.id+"|"+model);
   if(c){attempts.push({route:route.label,model,ok:false,kind:"cooldown",skipped:true,error:c.reason||"On cooldown.",retry_seconds:Math.max(0,(Date.parse(c.google_until||c.until)-Date.now())/1000),no_free_quota:/limit:\s*0\b/.test(String(c.reason||""))});continue;}
   if(Date.now()-started>GEMINI_IMAGE_BUDGET_MS){attempts.push({route:route.label,model,ok:false,kind:"other",skipped:true,error:"Not tried: the image request ran out of time."});continue;}
   let out;
   try{out=await geminiImageOnce(env,route,model,body);}catch(e){out={ok:false,status:0,error:"Gemini image request failed: "+String(e?.message||e).slice(0,200)};}
   if(out.ok){await clearImageCooldown(env,route.id,model);attempts.push({route:route.label,model,ok:true});return{result:out.result,model,route:route.label,attempts};}
   const k=out.noImage?{kind:"no_image"}:classifyGeminiImageError(out.status,out.d,out.error);
   if(k.kind==="quota")await setImageCooldown(env,route.id,model,k.seconds,out.error);
   attempts.push({route:route.label,model,ok:false,kind:k.kind,error:String(out.error).slice(0,600),retry_seconds:k.seconds,no_free_quota:!!k.noFree});
   /* A refusal of the prompt itself won't change on another key: go straight to the next model or provider. */
   if(k.kind==="no_image")break;
  }
 }
 return{attempts,error:attempts.map(a=>a.route+" / "+a.model+": "+a.error).join(" | ").slice(0,1500)};
}
export function imageExhaustedMessage(attempts,openaiError,hasOpenai){
 const lines=[];const seen=new Set();
 for(const a of attempts){
  const key=a.route+"|"+a.model;if(seen.has(key))continue;seen.add(key);
  let why;
  if(a.kind==="quota"||a.kind==="cooldown"){
   why=a.no_free_quota?"this key's Google project has no free quota for this model (limit 0), so it needs billing turned on in Google AI Studio":"out of quota";
   if(a.retry_seconds)why+="; Google says try again in "+plainWait(a.retry_seconds);
  }else if(a.kind==="auth")why="the key was refused (check that it is valid and allowed to use this model)";
  else if(a.kind==="no_image")why="Gemini answered without an image: "+String(a.error||"").replace(/^Gemini returned no image\.\s*/,"").slice(0,200);
  else why=String(a.error||"failed").slice(0,200);
  lines.push("- "+a.route+", "+a.model+": "+why+".");
 }
 if(hasOpenai)lines.push("- OpenAI backup: "+(openaiError?String(openaiError).slice(0,200):"failed")+".");
 else lines.push("- OpenAI backup: not set up (no OPENAI_API_KEY).");
 const allQuota=attempts.length&&attempts.every(a=>a.kind==="quota"||a.kind==="cooldown");
 const head=allQuota?"Every image route I have is used up right now, so no image was made.":"I tried every image route I have and none made the image.";
 const fix="To get images working again: turn on billing for the Gemini key's Google project, add another Gemini key from a different Google project as the GEMINI_API_KEY_2 secret, or add OpenAI credits.";
 return head+"\n"+lines.join("\n")+"\n"+fix;
}
