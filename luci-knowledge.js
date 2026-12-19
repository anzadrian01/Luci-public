import { isOwner, isAdmin } from "./owner-lock.js";
const json=(data,status=200)=>new Response(JSON.stringify(data),{status,headers:{"content-type":"application/json; charset=utf-8","cache-control":"no-store"}});
const clean=(v,max=500)=>String(v??"").trim().slice(0,max);
const makeId=()=>crypto.randomUUID();
const timestamp=()=>new Date().toISOString();
const allowedKinds=new Set(["skill","wiki","faq","index"]);
const protectedCoreSlugs=new Set(["luci-identity","permanent-instructions"]);
const isProtectedCore=(slug,metadata={})=>protectedCoreSlugs.has(String(slug||""))||metadata?.protected_core===true;
const slugTag=v=>String(v||"").toLowerCase().replace(/[^a-z0-9]+/g,"-").replace(/^-+|-+$/g,"").slice(0,80);
async function sha256(value){
 const bytes=new TextEncoder().encode(String(value||""));
 const hash=await crypto.subtle.digest("SHA-256",bytes);
 return Array.from(new Uint8Array(hash),x=>x.toString(16).padStart(2,"0")).join("");
}
function sectionChunks(content,max=1800){
 const lines=String(content||"").replace(/\r\n/g,"\n").split("\n");
 const sections=[];let headings=[],body=[];
 const flush=()=>{if(body.length){sections.push({headings:[...headings],body:body.join("\n").trim()});body=[];}};
 for(const line of lines){
  const match=line.match(/^(#{1,4})\s+(.+)$/);
  if(match){flush();headings=headings.slice(0,match[1].length-1);headings[match[1].length-1]=match[2].trim();}
  else body.push(line);
 }
 flush();
 const chunks=[];
 for(const section of sections){
  const prefix=section.headings.map((h,i)=>"#".repeat(i+1)+" "+h).join("\n")+(section.headings.length?"\n\n":"");
  let current=prefix;
  const paragraphs=section.body.split(/\n{2,}/);
  for(const raw of paragraphs){
   const paragraph=raw.trim();if(!paragraph)continue;
   const separator=current===prefix?"":"\n\n";
   if((current+separator+paragraph).length<=max){current+=separator+paragraph;continue;}
   if(current!==prefix&&current.trim())chunks.push(current.trim());
   current=prefix;
   if(paragraph.length<=max-prefix.length){current+=paragraph;continue;}
   let part=prefix;
   for(const line of paragraph.split("\n")){
    if((part+line+"\n").length>max&&part!==prefix){chunks.push(part.trim());part=prefix;}
    part+=line+"\n";
   }
   if(part!==prefix&&part.trim())chunks.push(part.trim());
   current=prefix;
  }
  if(current!==prefix&&current.trim())chunks.push(current.trim());
 }
 return chunks.length?chunks:[String(content||"").slice(0,max)];
}
function inferTags(item){
 const text=(String(item.title||"")+" "+String(item.slug||"")).toLowerCase();
 const tags=new Set(["skill","luci-core"]);
 const domain=clean(item.metadata?.domain||item.slug,100).replace(/^skill-/,"");
 if(domain)tags.add(domain.replace(/-/g," "));
 const rules=[
  [/\b(video|film|motion|animation)\b/,["video production","video editing","motion graphics","animation","rendering","audio synchronization"]],
  [/\b(image|photo|visual|retouch|inpaint|generation)\b/,["image generation","photo editing","image retouching","inpainting","compositing","visual quality control"]],
  [/\b(document|ocr|pdf|office|extraction)\b/,["document processing","ocr","knowledge extraction","pdf","office documents","structured data","document search"]]
 ];
 for(const [pattern,values] of rules)if(pattern.test(text))values.forEach(x=>tags.add(x));
 for(const tag of Array.isArray(item.metadata?.custom_tags)?item.metadata.custom_tags:[])if(clean(tag,80))tags.add(clean(tag,80).toLowerCase());
 return [...tags].slice(0,40);
}
function inferCategory(item){
 const text=(String(item.slug||"")+" "+String(item.title||"")+" "+String(item.description||"")).toLowerCase();
 if(/\b(video|film|motion|animation)\b/.test(text))return "video-production";
 if(/\b(image|photo|visual|retouch)\b/.test(text))return "image-creation";
 if(/\b(document|ocr|pdf|office|extraction)\b/.test(text))return "document-intelligence";
 return clean(item.metadata?.domain||item.kind||"general",80).toLowerCase();
}
async function replaceChunks(db,itemId,content){
 const parts=sectionChunks(content);
 const statements=[db.prepare("DELETE FROM knowledge_chunks WHERE item_id=?").bind(itemId)];
 for(let i=0;i<parts.length;i++)statements.push(db.prepare("INSERT INTO knowledge_chunks(id,item_id,chunk_index,content,created_at) VALUES(?,?,?,?,?)").bind(itemId+"-section-"+String(i).padStart(3,"0"),itemId,i,parts[i],timestamp()));
 await db.batch(statements);
 return parts.length;
}
async function applyTags(db,itemId,tags){
 const statements=[db.prepare("DELETE FROM knowledge_item_tags WHERE item_id=?").bind(itemId)];
 for(const tag of tags){
  const tagId="tag-"+slugTag(tag);
  statements.push(db.prepare("INSERT OR IGNORE INTO knowledge_tags(id,name) VALUES(?,?)").bind(tagId,tag));
  statements.push(db.prepare("INSERT OR IGNORE INTO knowledge_item_tags(item_id,tag_id) VALUES(?,?)").bind(itemId,tagId));
 }
 if(statements.length)await db.batch(statements);
}
async function indexItem(db,item){
 let metadata={};try{metadata=JSON.parse(item.metadata_json||"{}")}catch{}
 const enriched={...item,metadata};
 const chunks=await replaceChunks(db,item.id,item.content);
 const tags=inferTags(enriched),category=inferCategory(enriched),checksum=await sha256(item.content);
 await applyTags(db,item.id,tags);
 metadata.categories=[category,"knowledge-skill"];
 metadata.tags=tags;
 metadata.indexing={status:"indexed",strategy:"markdown-heading-and-paragraph-v4",chunk_count:chunks,checksum_sha256:checksum,indexed_at:timestamp(),preserves_original_content:true};
 await db.prepare("UPDATE knowledge_items SET metadata_json=?,updated_at=? WHERE id=?").bind(JSON.stringify(metadata),timestamp(),item.id).run();
 return {id:item.id,slug:item.slug,title:item.title,category,chunks,tags:tags.length,checksum};
}
async function reindex(db,itemId){
 const rows=itemId
  ? await db.prepare("SELECT * FROM knowledge_items WHERE (id=? OR slug=?) AND status='active'").bind(itemId,itemId).all()
  : await db.prepare("SELECT * FROM knowledge_items WHERE status='active' ORDER BY updated_at").all();
 const results=[];
 for(const item of rows.results||[])results.push(await indexItem(db,item));
 return {ok:true,indexed:results.length,items:results};
}
async function listItems(db,url){
 const kind=clean(url.searchParams.get("kind"),20),status=clean(url.searchParams.get("status"),20)||"active",q=clean(url.searchParams.get("q"),160),limit=Math.min(100,Math.max(1,Number(url.searchParams.get("limit"))||30));
 let sql="SELECT id,kind,slug,title,description,source_type,source_uri,version,status,metadata_json,created_at,updated_at FROM knowledge_items WHERE status=?";
 const args=[status];
 if(kind){if(!allowedKinds.has(kind))return {error:"Invalid knowledge kind."};sql+=" AND kind=?";args.push(kind);}
 if(q){sql+=" AND (lower(title) LIKE ? OR lower(description) LIKE ? OR lower(content) LIKE ? OR id IN (SELECT item_id FROM knowledge_chunks WHERE lower(content) LIKE ?) OR id IN (SELECT kit.item_id FROM knowledge_item_tags kit JOIN knowledge_tags t ON t.id=kit.tag_id WHERE lower(t.name) LIKE ?))";const term="%"+q.toLowerCase()+"%";args.push(term,term,term,term,term);}
 sql+=" ORDER BY updated_at DESC LIMIT ?";args.push(limit);
 return {items:(await db.prepare(sql).bind(...args).all()).results||[]};
}
export async function knowledgeRoute(req,env,url,internal=false){
 const db=env.KNOWLEDGE_DB;if(!db)return json({error:"LUCI Knowledge Base binding is not configured yet."},503);
 if(!internal){const who=await isOwner(req,env);if(!who)return json({error:"Sign in to LUCI first."},401);if(req.method!=="GET"&&!url.pathname.endsWith("/knowledge/search")&&who.role!=="admin")return json({error:"Only an admin can change the shared skill library."},403);}
 const path=url.pathname,method=req.method;
 try{
  if(path==="/api/knowledge/status"&&method==="GET"){
   const rows=await db.prepare("SELECT kind,COUNT(*) AS count FROM knowledge_items WHERE status='active' GROUP BY kind").all();
   const total=await db.prepare("SELECT COUNT(*) AS count FROM knowledge_items WHERE status='active'").first();
   const chunks=await db.prepare("SELECT COUNT(*) AS count FROM knowledge_chunks c JOIN knowledge_items i ON i.id=c.item_id WHERE i.status='active'").first();
   const tags=await db.prepare("SELECT COUNT(*) AS count FROM knowledge_tags").first();
   return json({ok:true,connected:true,total:total?.count||0,chunks:chunks?.count||0,tags:tags?.count||0,byKind:Object.fromEntries((rows.results||[]).map(x=>[x.kind,x.count]))});
  }
  if(path==="/api/knowledge/librarian/status"&&method==="GET"){
   const total=await db.prepare("SELECT COUNT(*) AS count FROM knowledge_items WHERE status='active'").first();
   const indexed=await db.prepare("SELECT COUNT(*) AS count FROM knowledge_items WHERE status='active' AND json_extract(metadata_json,'$.indexing.status')='indexed'").first();
   const chunks=await db.prepare("SELECT COUNT(*) AS count FROM knowledge_chunks c JOIN knowledge_items i ON i.id=c.item_id WHERE i.status='active'").first();
   const tags=await db.prepare("SELECT COUNT(*) AS count FROM knowledge_tags").first();
   return json({ok:true,role:"Knowledge Librarian",automaticIndexing:"on-create-and-update",sectionChunking:"markdown-aware",automaticTags:true,activeItems:total?.count||0,indexedItems:indexed?.count||0,chunks:chunks?.count||0,tags:tags?.count||0});
  }
  if(path==="/api/knowledge/librarian/reindex"&&method==="POST"){
   const b=await req.json().catch(()=>({}));return json(await reindex(db,clean(b.id,180)||null));
  }
  if(path==="/api/knowledge/items"&&method==="GET")return json(await listItems(db,url));
  if(path==="/api/knowledge/search"&&(method==="GET"||method==="POST")){
   const b=method==="POST"?await req.json():{},q=clean(b.query||url.searchParams.get("q"),160);
   if(!q)return json({error:"Search query is required."},400);
   const kind=clean(b.kind||url.searchParams.get("kind"),20),limit=Math.min(50,Math.max(1,Number(b.limit||url.searchParams.get("limit"))||10)),term="%"+q.toLowerCase()+"%";
   let sql="SELECT DISTINCT i.id,i.kind,i.slug,i.title,i.description,i.version,i.source_uri,i.metadata_json FROM knowledge_items i LEFT JOIN knowledge_chunks c ON c.item_id=i.id WHERE i.status='active' AND (lower(i.title) LIKE ? OR lower(i.description) LIKE ? OR lower(i.content) LIKE ? OR lower(c.content) LIKE ? OR i.id IN (SELECT kit.item_id FROM knowledge_item_tags kit JOIN knowledge_tags t ON t.id=kit.tag_id WHERE lower(t.name) LIKE ?))";
   const args=[term,term,term,term,term];if(kind){if(!allowedKinds.has(kind))return json({error:"Invalid knowledge kind."},400);sql+=" AND i.kind=?";args.push(kind);}sql+=" ORDER BY i.updated_at DESC LIMIT ?";args.push(limit);
   return json({query:q,items:(await db.prepare(sql).bind(...args).all()).results||[]});
  }

  if((path==="/api/knowledge/sync/setup"||path==="/api/knowledge/sync/rotate")&&method==="POST"){
   await db.prepare("CREATE TABLE IF NOT EXISTS knowledge_sync_tokens (id TEXT PRIMARY KEY,token_hash TEXT NOT NULL,created_at TEXT NOT NULL)").run();
   const existing=await db.prepare("SELECT id FROM knowledge_sync_tokens WHERE id='portable'").first();
   if(existing&&path.endsWith("/setup"))return json({error:"A Portable sync token already exists. Use the rotate endpoint to replace it."},409);
   const bytes=crypto.getRandomValues(new Uint8Array(32));
   const token=Array.from(bytes,x=>x.toString(16).padStart(2,"0")).join("");
   const tokenHash=await sha256(token),at=timestamp();
   await db.prepare("INSERT INTO knowledge_sync_tokens(id,token_hash,created_at) VALUES('portable',?,?) ON CONFLICT(id) DO UPDATE SET token_hash=excluded.token_hash,created_at=excluded.created_at").bind(tokenHash,at).run();
   return json({ok:true,token,created_at:at,warning:"Copy this token into LUCI Portable Config/portable.config.json now. It will not be displayed again."});
  }
  if(path==="/api/knowledge/sync/manifest"&&method==="GET"){
   const rows=await db.prepare("SELECT id,kind,slug,title,description,version,status,metadata_json,updated_at,content FROM knowledge_items WHERE status='active' ORDER BY kind,slug LIMIT 500").all();
   const items=[];
   for(const item of rows.results||[])items.push({id:item.id,kind:item.kind,slug:item.slug,title:item.title,description:item.description,version:item.version,updated_at:item.updated_at,checksum_sha256:await sha256(item.content),metadata:JSON.parse(item.metadata_json||"{}"),content_bytes:new TextEncoder().encode(item.content).length});
   return json({ok:true,source:"LUCI Core D1",generated_at:timestamp(),count:items.length,items});
  }
  const syncMatch=path.match(/^\/api\/knowledge\/sync\/items\/([^/]+)$/);
  if(syncMatch&&method==="GET"){
   const id=decodeURIComponent(syncMatch[1]),item=await db.prepare("SELECT * FROM knowledge_items WHERE (id=? OR slug=?) AND status='active'").bind(id,id).first();
   if(!item)return json({error:"Knowledge item not found."},404);
   const chunks=await db.prepare("SELECT chunk_index,content FROM knowledge_chunks WHERE item_id=? ORDER BY chunk_index").bind(item.id).all();
   return json({ok:true,item,checksum_sha256:await sha256(item.content),chunks:chunks.results||[]});
  }
  const itemMatch=path.match(/^\/api\/knowledge\/items\/([^/]+)$/);
  if(itemMatch&&method==="GET"){
   const item=await db.prepare("SELECT * FROM knowledge_items WHERE id=? OR slug=?").bind(decodeURIComponent(itemMatch[1]),decodeURIComponent(itemMatch[1])).first();
   if(!item)return json({error:"Knowledge item not found."},404);
   const parts=await db.prepare("SELECT chunk_index,content FROM knowledge_chunks WHERE item_id=? ORDER BY chunk_index").bind(item.id).all();
   return json({item,chunks:parts.results||[],checksum_sha256:await sha256(item.content)});
  }
  if(path==="/api/knowledge/items"&&method==="POST"){
   const b=await req.json(),kind=clean(b.kind,20),title=clean(b.title,240),slug=clean(b.slug,180).toLowerCase().replace(/[^a-z0-9-]+/g,"-").replace(/^-+|-+$/g,""),content=String(b.content||"");
   if(!allowedKinds.has(kind)||!title||!slug)return json({error:"kind, title and slug are required; kind must be skill, wiki, faq or index."},400);
   if(isProtectedCore(slug,b.metadata))return json({error:"Protected LUCI identity and permanent instructions must be changed through /instructions so revision approval and history cannot be bypassed."},409);
   if(content.length>200000)return json({error:"Content exceeds the 200 KB item limit."},413);
   const id=makeId(),at=timestamp(),metadata=JSON.stringify(b.metadata&&typeof b.metadata==="object"?b.metadata:{}),description=clean(b.description,1000);
   await db.prepare("INSERT INTO knowledge_items(id,kind,slug,title,description,content,source_type,source_uri,version,status,metadata_json,created_at,updated_at) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?)").bind(id,kind,slug,title,description,content,clean(b.source_type,40)||"manual",clean(b.source_uri,1000)||null,clean(b.version,40)||"1",clean(b.status,20)||"active",metadata,at,at).run();
   const item={id,kind,slug,title,description,content,metadata_json:metadata};
   const indexed=await indexItem(db,item);
   return json({ok:true,id,slug,kind,...indexed},201);
  }
  if(itemMatch&&method==="PUT"){
   const id=decodeURIComponent(itemMatch[1]),old=await db.prepare("SELECT * FROM knowledge_items WHERE id=? OR slug=?").bind(id,id).first();if(!old)return json({error:"Knowledge item not found."},404);
   const b=await req.json(),kind=clean(b.kind||old.kind,20),title=clean(b.title||old.title,240),slug=clean(b.slug||old.slug,180).toLowerCase().replace(/[^a-z0-9-]+/g,"-").replace(/^-+|-+$/g,""),content=b.content===undefined?old.content:String(b.content);
   if(!allowedKinds.has(kind)||!title||!slug)return json({error:"Invalid knowledge item fields."},400);if(content.length>200000)return json({error:"Content exceeds the 200 KB item limit."},413);let oldProtection={};try{oldProtection=JSON.parse(old.metadata_json||"{}")}catch{}if(isProtectedCore(old.slug,oldProtection)||isProtectedCore(slug,b.metadata))return json({error:"Protected LUCI identity and permanent instructions must be changed through /instructions so revision approval and history cannot be bypassed."},409);
   let oldMeta={};try{oldMeta=JSON.parse(old.metadata_json||"{}")}catch{}
   const newMeta={...oldMeta,...(b.metadata&&typeof b.metadata==="object"?b.metadata:{})};
   await db.prepare("UPDATE knowledge_items SET kind=?,slug=?,title=?,description=?,content=?,source_type=?,source_uri=?,version=?,status=?,metadata_json=?,updated_at=? WHERE id=?").bind(kind,slug,title,clean(b.description??old.description,1000),content,clean(b.source_type??old.source_type,40),clean(b.source_uri??old.source_uri,1000)||null,clean(b.version??old.version,40),clean(b.status??old.status,20),JSON.stringify(newMeta),timestamp(),old.id).run();
   const item={...old,kind,slug,title,description:clean(b.description??old.description,1000),content,metadata_json:JSON.stringify(newMeta)};
   const indexed=await indexItem(db,item);return json({ok:true,id:old.id,...indexed});
  }
  if(itemMatch&&method==="DELETE"){
   const id=decodeURIComponent(itemMatch[1]),existing=await db.prepare("SELECT id,slug,metadata_json FROM knowledge_items WHERE id=? OR slug=?").bind(id,id).first();
   if(!existing)return json({error:"Knowledge item not found."},404);let protection={};try{protection=JSON.parse(existing.metadata_json||"{}")}catch{}if(isProtectedCore(existing.slug,protection))return json({error:"Protected LUCI identity and permanent instructions must be archived through /instructions so approval and revision history are preserved."},409);
   const row=await db.prepare("UPDATE knowledge_items SET status='archived',updated_at=? WHERE id=? RETURNING id").bind(timestamp(),existing.id).first();
   return row?json({ok:true,id:row.id,archived:true}):json({error:"Knowledge item not found."},404);
  }
  return json({error:"Knowledge endpoint not found."},404);
 }catch(e){return json({error:"Knowledge Base operation failed.",detail:clean(e.message,400)},500);}
}

export async function runKnowledgeLibrarian(env){
 const db=env.KNOWLEDGE_DB;if(!db)return {ok:false,skipped:true,reason:"KNOWLEDGE_DB binding unavailable"};
 const rows=await db.prepare("SELECT * FROM knowledge_items WHERE status='active'").all();
 let checked=0,indexed=0;
 for(const item of rows.results||[]){
  checked++;
  let metadata={};try{metadata=JSON.parse(item.metadata_json||"{}")}catch{}
  const checksum=await sha256(item.content);
  if(metadata.indexing?.status==="indexed"&&metadata.indexing?.strategy==="markdown-heading-and-paragraph-v4"&&metadata.indexing?.checksum_sha256===checksum)continue;
  await indexItem(db,item);indexed++;
 }
 return {ok:true,checked,indexed};
}
