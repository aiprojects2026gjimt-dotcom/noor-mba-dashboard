"use strict";

// ===== EDIT ONLY THESE TWO PUBLIC CONFIGURATION VALUES =====
// OAuth Client ID is public; NEVER add a client secret or Meta token here.
// Spreadsheet ID is an identifier, not an access key. Keep sheet sharing Restricted.
const CONFIG = {
  GOOGLE_CLIENT_ID: "20717963794-j49h74shmgvrm0oh8fbm33sijjoceo5k.apps.googleusercontent.com",
  SPREADSHEET_ID: "1TY5VsU7ZgwgO8jRNjThjP4_fSR8vrMJGls-cms0Tajw"
};
// ===========================================================
const SHEETS_SCOPE = "https://www.googleapis.com/auth/spreadsheets.readonly";
let accessToken = "";
let expiresAt = 0;
let tokenClient = null;
let sheetTimeZone = "Asia/Kolkata";
let generation = 0;
let expiryTimer = null;

// Convert Google Sheets serial date (local sheet wall-clock) into a real instant.
// Two passes handle timezone offset changes near DST boundaries.
function serialDate_(serial, timezone){
  const ms = Math.round((serial-25569)*86400000);
  let instant = ms;
  try {
    const fmt = new Intl.DateTimeFormat("en-GB",{timeZone:timezone,year:"numeric",month:"2-digit",day:"2-digit",hour:"2-digit",minute:"2-digit",second:"2-digit",hourCycle:"h23"});
    for(let i=0;i<3;i++){
      const parts=Object.fromEntries(fmt.formatToParts(new Date(instant)).filter(p=>p.type!=="literal").map(p=>[p.type,Number(p.value)]));
      const wall=Date.UTC(parts.year,parts.month-1,parts.day,parts.hour,parts.minute,parts.second);
      const offset=wall-Math.floor(instant/1000)*1000;
      instant=ms-offset;
    }
    return new Date(instant);
  }catch(e){return new Date(NaN);}
}
function noorStr_(v) { return String(v == null ? "" : v).trim(); }
function noorMobile_(v) {
  let s = noorStr_(v).replace(/^'/,"").replace(/[\s()-]/g,"").replace(/^\+/,"");
  if (/^\d{10}$/.test(s)) s = "91" + s;
  return /^\d{10,15}$/.test(s) ? s : "";
}
function noorDate_(v) {
  if (!v) return "";
  const date = typeof v === "number" ? serialDate_(v, sheetTimeZone) : v instanceof Date ? v : new Date(v);
  return Number.isFinite(date.getTime()) ? date.toISOString() : "";
}
function noorTrue_(v) {
  return v === true || ["yes","true","requested","granted"].includes(noorStr_(v).toLowerCase());
}
function noorTable_(values, name, required) {
  if (!Array.isArray(values)) throw new Error(name+" sheet not found.");
  const headers = (values[0] || []).map(noorStr_);
  for (const h of required) if (!headers.includes(h)) throw new Error("Missing column in "+name+": "+h);
  return values.slice(1).filter(r=>r.some(v=>v!==""&&v!==null)).map(r=>{
    const record = {};
    headers.forEach((h,i)=>{if(h) record[h]=r[i];});
    return record;
  });
}
function noorEvents_(events) {
  const status = new Map(), replies = new Map();
  for (const e of events) {
    const id=noorStr_(e["WhatsApp Message ID"]), ref=noorStr_(e["Related Message ID"]);
    const mobile=noorMobile_(e["WhatsApp Number"]), time=noorDate_(e["Event Timestamp"]);
    const type=noorStr_(e["Event Type"]).toLowerCase(), state=noorStr_(e["Event Status"]).toLowerCase();
    if (!id || !time) continue;
    if (type==="status" && ["sent","delivered","read","failed"].includes(state)) {
      if (!status.has(id)) status.set(id,[]);
      status.get(id).push({mobile,time,state,error:noorStr_(e["Error Details"])});
    }
    if (type==="response" && ref && mobile) {
      if (!replies.has(ref)) replies.set(ref,[]);
      replies.get(ref).push({mobile,time,state});
    }
  }
  return {status,replies};
}
function noorDelivery_(idx,id,mobile,existing) {
  const e=(idx.status.get(id)||[]).filter(x=>!x.mobile||x.mobile===mobile);
  const latest={};
  for (const x of e) {
    if (!latest[x.state] || (x.state==="failed" ? x.time>latest[x.state].time : x.time<latest[x.state].time)) latest[x.state]=x;
  }
  let state=latest.read?"Read":latest.delivered?"Delivered":
    latest.failed&&(!latest.sent||latest.failed.time>=latest.sent.time)?"Failed":
    latest.sent?"Sent":latest.failed?"Failed":"";
  existing=noorStr_(existing);
  if (existing.toLowerCase()==="read") state="Read";
  if (existing.toLowerCase()==="delivered" && state!=="Read") state="Delivered";
  return {state:state||existing, latest};
}
function noorProfile_(session) {
  if (!session) return {};
  try { const obj=JSON.parse(noorStr_(session["Student Responses JSON"])||"{}");return obj && typeof obj==="object"?obj:{}; }
  catch(e) { return {}; }
}

function buildDashboardData(valueRanges) {
  if (!Array.isArray(valueRanges) || valueRanges.length !== 3) throw new Error("Expected three Google Sheets ranges.");
  const recipients=noorTable_(valueRanges[0].values || [],"Campaign_Recipients",["Campaign ID","Student Name","WhatsApp Number","Opt-in Status","WhatsApp Message ID","API Submission Status","Delivery Status"]);
  const sessions=noorTable_(valueRanges[1].values || [],"Chatbot_Sessions",["WhatsApp Number","Current Node","Session Status","Student Responses JSON","Last Updated","Report ID","PDF Delivery Status"]);
  const events=noorTable_(valueRanges[2].values || [],"WhatsApp_Events",["WhatsApp Message ID","WhatsApp Number","Event Type","Event Status","Event Timestamp","Related Message ID"]);
  const idx=noorEvents_(events);
  const byMobile=new Map();
  for (const s of sessions) {
    const mobile=noorMobile_(s["WhatsApp Number"]);
    if (!mobile) continue;
    const old=byMobile.get(mobile);
    if (!old || noorDate_(s["Last Updated"])>noorDate_(old["Last Updated"])) byMobile.set(mobile,s);
  }
  const warnings=[];
  const rows=[];
  const seen=new Set();
  let invalid=0,duplicate=0;
  for (const r of recipients.slice().sort((a,b)=>Number(!!noorStr_(b["WhatsApp Message ID"]))-Number(!!noorStr_(a["WhatsApp Message ID"])))) {
    const campaign=noorStr_(r["Campaign ID"]);
    const mobile=noorMobile_(r["WhatsApp Number"]);
    if (!campaign || !mobile) {invalid++;continue;}
    const key=campaign+"|"+mobile;
    // Keep one record per campaign and recipient, prefer a submitted message.
    if(seen.has(key)){duplicate++;continue;}
    seen.add(key);
    const id=noorStr_(r["WhatsApp Message ID"]);
    const submitted=noorDate_(r["Submitted At"]);
    const api=noorStr_(r["API Submission Status"])||"Pending";
    const delivery=noorDelivery_(idx,id,mobile,r["Delivery Status"]);
    const status=delivery.state||(api==="Accepted"?"Awaiting webhook":api==="Pending"?"Not sent":"—");
    const direct=(idx.replies.get(id)||[]).filter(x=>x.mobile===mobile&&(!submitted||x.time>=submitted)).sort((a,b)=>a.time.localeCompare(b.time))[0];
    let firstResponse=noorDate_(r["First Response At"]);
    if (firstResponse&&submitted&&firstResponse<submitted) firstResponse="";
    if(direct&&(!firstResponse||direct.time<firstResponse))firstResponse=direct.time;
    // Session snapshots are current, never proof of a newly generated report.
    const session=byMobile.get(mobile), updated=noorDate_(session?.["Last Updated"]);
    const response=noorProfile_(session), p=response.profile||{};
    const linked=!!(firstResponse&&updated&&updated>=firstResponse);
    const reportAvailable=!!noorStr_(session?.["Report ID"]);
    const pdfId=noorStr_(response.whatsappMessageId);
    const pdfDelivery=noorDelivery_(idx,pdfId,mobile,session?.["PDF Delivery Status"]);
    const profilePdf=reportAvailable?(pdfDelivery.state||"Pending"):"Not generated";
    let engagement=linked?"Session linked":firstResponse?"Replied":session?"Previous session":"Not started";
    if(linked&&reportAvailable)engagement="Report available";
    const firstStatus=direct?.state||noorStr_(r["Student Response"]);
    rows.push({
      campaign,mobile,name:noorStr_(r["Student Name"])||noorStr_(session?.["Student Name"])||"Student",
      optIn:noorStr_(r["Opt-in Status"]),api,delivery:status,submitted,
      sentAt:delivery.latest.sent?.time||noorDate_(r["Sent At"]),
      deliveredAt:delivery.latest.delivered?.time||noorDate_(r["Delivered At"]),
      readAt:delivery.latest.read?.time||noorDate_(r["Read At"]),
      failedAt:delivery.latest.failed?.time||noorDate_(r["Failed At"]),
      firstResponse,response:firstStatus,linked,engagement,
      hasSession:!!session,
      sessionStatus:noorStr_(session?.["Session Status"]),
      node:noorStr_(session?.["Current Node"]),updated,
      exam:noorStr_(p.otherExam||p.exam),examMonth:noorStr_(p.examMonth),
      score:noorStr_(p.score),scoreType:noorStr_(p.scoreType),
      class10:noorStr_(p.class10),class12:noorStr_(p.class12),graduation:noorStr_(p.graduation),
      category:noorStr_(p.category),work:noorStr_(p.workExperience),location:noorStr_(p.location||p.preferredCity),
      budget:noorStr_(p.budget),roi:noorStr_(p.roi),
      reportAvailable,pdf:profilePdf,counselling:noorTrue_(response.counsellingRequested),
      error:status==="Failed"?(delivery.latest.failed?.error||noorStr_(r["Error Details"])):noorStr_(r["Error Details"])
    });
  }
  if(invalid)warnings.push(invalid+" recipient row(s) skipped because campaign ID or mobile was invalid.");
  if(duplicate)warnings.push(duplicate+" duplicate recipient row(s) excluded. Keep one row per campaign and mobile.");
  return {rows,campaigns:[...new Set(rows.map(r=>r.campaign))].sort(),warnings,generatedAt:new Date().toISOString(),demo:false};
}

// Access token is held in memory only. No storage, public CSV link or API key.
function configured(){
 return /^[A-Za-z0-9_-]+\.apps\.googleusercontent\.com$/.test(CONFIG.GOOGLE_CLIENT_ID) &&
 /^[A-Za-z0-9_-]{20,}$/.test(CONFIG.SPREADSHEET_ID) &&
 !CONFIG.SPREADSHEET_ID.startsWith("PASTE_");
}
function resetDashboard(message=""){
 state.rows=[];state.filtered=[];state.campaigns=[];state.warnings=[];
 state.ready=false;state.demo=false;state.page=1;
 $("campaign").replaceChildren(new Option("All campaigns",""));
 loadOptions();
 filters.forEach(id=>$(id).value=id==="matchMode"?"certain":"");
 $("tbody").replaceChildren();$("thead").replaceChildren();$("kpis").replaceChildren();
 $("funnel").replaceChildren();$("engagement").replaceChildren();
 $("overview").hidden=true;$("students").hidden=true;$("accessPanel").hidden=false;
 $("disconnect").hidden=true;$("connectTop").hidden=false;
 $("connection").innerHTML='<span class="dot off"></span>Not connected';
 $("refresh").disabled=true;$("topExport").disabled=$("export").disabled=true;
 notice(message);
}
function clearToken(){
 accessToken="";expiresAt=0;generation++;
 if(expiryTimer!==null){clearTimeout(expiryTimer);expiryTimer=null;}
}
function disconnectGoogle(){
 clearToken();resetDashboard("Disconnected. Student data has been cleared from this dashboard. Your Google account remains signed in.");
}
function connectGoogle(){
 if(!configured()){
  resetDashboard("Setup needed: enter your Google OAuth Web Client ID and Chatbot_Sessions spreadsheet ID at the top of script.js.");
  return;
 }
 if(!window.google?.accounts?.oauth2){
  notice("Google sign-in hasn't loaded. Check your internet connection and try again.",true);return;
 }
 clearToken();resetDashboard();
 const requestGeneration=generation;
 $("connection").textContent="Waiting for Google sign-in…";
 tokenClient=google.accounts.oauth2.initTokenClient({
  client_id:CONFIG.GOOGLE_CLIENT_ID,
  scope:SHEETS_SCOPE,
  include_granted_scopes:false,
  callback: async response=>{
   if(requestGeneration!==generation)return;
   if(response.error||!response.access_token){
    resetDashboard("Google authorization was not completed. Select an authorized staff account and grant read-only access.");
    return;
   }
   if(!google.accounts.oauth2.hasGrantedAllScopes(response,SHEETS_SCOPE)){
    resetDashboard("Read-only Sheets permission was not granted. Connect again and approve the requested permission.");
    return;
   }
   accessToken=response.access_token;
   expiresAt=Date.now()+Math.max(0,Number(response.expires_in)||0)*1000;
   expiryTimer=setTimeout(()=>{
    clearToken();resetDashboard("Google access expired. Connect again to continue using the live dashboard.");
   },Math.max(0,expiresAt-Date.now()-1000));
   await load();
  },
  error_callback:()=>{
   if(requestGeneration===generation)resetDashboard("Google sign-in was closed or blocked. Allow the sign-in popup and try again.");
  }
 });
 // A direct user click initiates account selection and consent.
 tokenClient.requestAccessToken({prompt:"select_account"});
}
async function sheetsGet(path,token){
 const result=await fetch("https://sheets.googleapis.com/v4/spreadsheets/"+encodeURIComponent(CONFIG.SPREADSHEET_ID)+path,{
  headers:{Authorization:"Bearer "+token},
  method:"GET",cache:"no-store",credentials:"omit"
 });
 if(!result.ok){const e=new Error("Google Sheets API HTTP "+result.status);e.status=result.status;throw e;}
 return result.json();
}
async function load(){
 if(!accessToken||Date.now()>=expiresAt){clearToken();resetDashboard("Connect Google account to read live student records.");return;}
 const requestGeneration=generation,token=accessToken;
 state.ready=false;
 $("refresh").disabled=true;$("export").disabled=$("topExport").disabled=true;
 $("connection").textContent="Loading live data…";
 try {
  const params=new URLSearchParams({majorDimension:"ROWS",valueRenderOption:"UNFORMATTED_VALUE",dateTimeRenderOption:"SERIAL_NUMBER"});
  ["'Campaign_Recipients'!A:V","'Chatbot_Sessions'!A:L","'WhatsApp_Events'!A:L"].forEach(range=>params.append("ranges",range));
  const [meta,values]=await Promise.all([
   sheetsGet("?fields=properties(timeZone)",token),
   sheetsGet("/values:batchGet?"+params.toString(),token)
  ]);
  if(requestGeneration!==generation)return;
  sheetTimeZone=meta.properties?.timeZone||"Asia/Kolkata";
  const payload=buildDashboardData(values.valueRanges);
  hydrate(payload);
 }catch(e){
  if(requestGeneration!==generation)return;
  const message=e.status===401?"Google authorization expired. Connect again.":
    e.status===403?"Google denied access. Confirm the Sheets API is enabled, you granted read-only permission, and your Google account can open this spreadsheet.":
    e.status===404?"Spreadsheet unavailable. Check the spreadsheet ID and direct sharing permissions.":
    e.status===429?"Google Sheets is temporarily rate-limiting requests. Wait briefly and reconnect.":
    "Unable to load campaign data. "+String(e.message||"Check the three required sheet tabs.");
  clearToken();resetDashboard(message);
  $("notice").className="notice error";
 }
}



const $=id=>document.getElementById(id);
const number=n=>Number(n).toLocaleString("en-IN");
const esc=v=>String(v??"").replace(/[&<>"']/g,m=>({"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;","'":"&#39;"}[m]));
const state={rows:[],filtered:[],campaigns:[],warnings:[],page:1,size:25,sort:"name",dir:1,ready:false,demo:false};
const filters=["search","exam","delivery","engage","pdf","counsel","optIn","location","budget","work","scoreType","scoreOp","scoreVal","class10Op","class10Val","class12Op","class12Val","graduationOp","graduationVal","matchMode"];
const columnDefs=[
 ["name","Student / WhatsApp"],["campaign","Campaign"],["delivery","Delivery"],["api","API submission"],
 ["engagement","Engagement"],["optIn","Opt-in"],["exam","Exam"],["score","Score / type"],["class10","Class 10 %"],["class12","Class 12 %"],["graduation","Graduation %"],["pdf","PDF status"],["counselling","Counselling"],["location","Location"],["budget","Budget"],["work","Experience"],["roi","Expected ROI"],["node","Current node"],["sessionStatus","Session status"],["firstResponse","First response"],["updated","Last session update"]
];
const fmtDate=s=>s?new Date(s).toLocaleString("en-IN",{timeZone:"Asia/Kolkata",dateStyle:"medium",timeStyle:"short"}):"—";
const unique=(rows,pred)=>new Set(rows.filter(pred).map(r=>r.mobile)).size;
const isDelivered=r=>["Delivered","Read"].includes(r.delivery);
const isSent=r=>["Sent","Delivered","Read"].includes(r.delivery);
const scope=()=>state.rows.filter(r=>!$("campaign").value||r.campaign===$("campaign").value);
function notice(text,err=false){$("notice").hidden=!text;$("notice").className="notice"+(err?" error":"");$("notice").textContent=text||"";}
function overview(){
 const rows=scope(),n=rows.length,total=unique(rows,()=>true),accepted=rows.filter(r=>r.api==="Accepted").length,sent=rows.filter(isSent).length,delivered=rows.filter(isDelivered).length,read=rows.filter(r=>r.delivery==="Read").length,failed=rows.filter(r=>r.delivery==="Failed").length;
 const replied=unique(rows,r=>!!r.firstResponse),linked=unique(rows,r=>r.linked),reports=unique(rows,r=>r.linked&&r.reportAvailable),pdf=unique(rows,r=>r.linked&&["Delivered","Read"].includes(r.pdf)),counsel=unique(rows,r=>r.linked&&r.counselling);
 const cards=[
 ["Registered students",total,number(n)+" campaign recipient records","ST"],
 ["API accepted",accepted,"Submitted successfully to Meta","API"],
 ["Sent confirmed",sent,"Sent, delivered or read","→"],
 ["Delivered",delivered,pct(delivered,accepted)+" of accepted","✓"],
 ["Read",read,pct(read,delivered)+" of delivered","RD"],
 ["Students responded",replied,"Unique attributed replies","RP"],
 ["Chatbot sessions linked",linked,"Updated after attributed reply","CH"],
 ["Counselling leads",counsel,"Requested in linked sessions","LE"]
 ];
 $("kpis").innerHTML=cards.map(c=>'<article class="kpi"><span class="label">'+esc(c[0])+'</span><span class="accent">'+esc(c[3])+'</span><div class="number">'+number(c[1])+'</div><span class="info">'+esc(c[2])+'</span></article>').join("");
 const stages=[["Accepted",accepted,"#547fa8"],["Sent",sent,"#397c9e"],["Delivered",delivered,"#138c79"],["Read",read,"#54a68b"],["Delivery failed",failed,"#cb6961"]];
 $("funnel").innerHTML=stages.map(([label,val,color])=>'<div class="bar-row"><span>'+esc(label)+'</span><div class="track"><div class="fill" style="width:'+Math.min(100,n?val/n*100:0)+'%;background:'+color+'"></div></div><b>'+number(val)+'</b></div>').join("");
 const extra=[["Responded",replied],["Chatbot sessions linked",linked],["Students with saved sessions (any time)",unique(rows,r=>r.hasSession)],["Reports available",reports],["PDF delivered / read",pdf],["Counselling requested",counsel],["Submission rejected",rows.filter(r=>r.api==="Rejected").length]];
 $("engagement").innerHTML=extra.map(([label,v])=>'<div class="small-stat"><span>'+esc(label)+'</span><b>'+number(v)+'</b></div>').join("");
}
function pct(a,b){return b?Math.round(a/b*100)+"%":"—";}
function options(id,values){const el=$(id),old=el.value,first=el.options[0].text;el.replaceChildren(new Option(first,""));[...new Set(values.filter(Boolean))].sort().forEach(v=>el.add(new Option(v,v)));if([...el.options].some(o=>o.value===old))el.value=old;}
function loadOptions(){const rows=scope();for(const k of ["exam","delivery","pdf","optIn","location","budget","work","scoreType"])options(k,rows.map(r=>r[k]));}
// Numeric ranges are never converted to a guessed midpoint. l/h are inclusive
// unless loOpen/hiOpen says otherwise. Unknown/awaited remains unknown.
function interval(value,max=100){
 let s=String(value??"").trim().toLowerCase().replace(/%/g,"").replace(/percentile|percentage/g,"").replace(/[–—]/g,"-").replace(/\s+/g," ").trim(),m;
 if(!s||/result|await|not sure|not applicable|unknown|^na$/.test(s))return null;
 let lo=0,hi=max,loOpen=false,hiOpen=false;
 if(/^\d+(?:\.\d+)?$/.test(s))lo=hi=Number(s);
 else if((m=s.match(/^(?:below|less than)\s*(\d+(?:\.\d+)?)$/))){hi=Number(m[1]);hiOpen=true;}
 else if((m=s.match(/^(?:above|more than|greater than)\s*(\d+(?:\.\d+)?)$/))){lo=Number(m[1]);loOpen=true;}
 else if((m=s.match(/^(\d+(?:\.\d+)?)\s*(?:\+|and above|or above)$/))){lo=Number(m[1]);}
 else if((m=s.match(/^(\d+(?:\.\d+)?)\s*(?:-|to)\s*(?:(below|less than)\s*)?(\d+(?:\.\d+)?)$/))){lo=Number(m[1]);hi=Number(m[3]);hiOpen=!!m[2];}
 else return null;
 if(!Number.isFinite(lo)||!Number.isFinite(hi)||lo<0||hi>max||lo>hi||(lo===hi&&(loOpen||hiOpen)))return null;
 return {lo,hi,loOpen,hiOpen};
}
function matchesInterval(x,op,n,possible){
 if(!x||!Number.isFinite(n))return false;
 if(possible){
  if(op==="gt")return x.hi>n;
  if(op==="gte")return x.hi>n||(x.hi===n&&!x.hiOpen);
  if(op==="lt")return x.lo<n;
  if(op==="lte")return x.lo<n||(x.lo===n&&!x.loOpen);
  if(op==="eq")return (x.lo<n||(x.lo===n&&!x.loOpen))&&(x.hi>n||(x.hi===n&&!x.hiOpen));
 }else{
  if(op==="gt")return x.lo>n||(x.lo===n&&x.loOpen);
  if(op==="gte")return x.lo>=n;
  if(op==="lt")return x.hi<n||(x.hi===n&&x.hiOpen);
  if(op==="lte")return x.hi<=n;
  if(op==="eq")return x.lo===n&&x.hi===n&&!x.loOpen&&!x.hiOpen;
 }
 return false;
}
function apply(reset=true){
 if(reset)state.page=1;
 const possible=$("matchMode").value==="possible",search=$("search").value.trim().toLowerCase();
 const numeric=["class10","class12","graduation","score"];
 // An active threshold without a value is incomplete, never silently ignored.
 const invalid=numeric.filter(k=>$(k+"Op").value&&($(k+"Val").value===""||!$(k+"Val").checkValidity()));
 $("filterError").hidden=!invalid.length;
 $("filterError").textContent="Enter a valid numeric threshold for each selected comparison.";
 let rows=invalid.length?[]:scope().filter(r=>{
  if(search&&!([r.name,r.mobile].join(" ").toLowerCase().includes(search)))return false;
  for(const k of ["exam","delivery","pdf","optIn","location","budget","work","scoreType"])if($(k).value&&r[k]!==$(k).value)return false;
  const e=$("engage").value;
  if(e==="replied"&&!r.firstResponse||e==="linked"&&!r.linked||e==="report"&&!r.reportAvailable||e==="notstarted"&&r.hasSession||e==="noreply"&&r.firstResponse)return false;
  if($("counsel").value==="yes"&&!r.counselling||$("counsel").value==="no"&&r.counselling)return false;
  for(const k of numeric){
   const op=$(k+"Op").value;if(!op)continue;
   // Non-percentile examinations use their own score scale. Do not mix units.
   if(k==="score"&&!$("scoreType").value)return false;
   const max=k==="score"&&String(r.scoreType).toLowerCase()!=="percentile"?10000:100;
   if(!matchesInterval(interval(r[k],max),op,Number($(k+"Val").value),possible))return false;
  }
  return true;
 });
 if($("scoreOp").value&&!$("scoreType").value){$("filterError").hidden=false;$("filterError").textContent="Choose the exam score type before applying a numeric score comparison.";rows=[];}
 rows.sort((a,b)=>{
  const key=state.sort;
  if(["class10","class12","graduation","score"].includes(key)){
   const max=key==="score"?10000:100;
   const av=interval(a[key],max)?.lo,bv=interval(b[key],max)?.lo;
   if(av!==undefined&&bv!==undefined)return state.dir*(av-bv);
   if(av!==undefined)return -1;if(bv!==undefined)return 1;
  }
  return state.dir*String(a[key]??"").localeCompare(String(b[key]??""),undefined,{numeric:true});
 });
 state.filtered=rows;renderTable();
}
function badge(v){const s=String(v||"—");let cls=["Delivered","Read","Accepted","Report available","Completed","Yes"].includes(s)?"good":["Sent","Session linked","Replied","Submitted to Meta"].includes(s)?"blue":["Awaiting webhook","Pending","Previous session","Claimed","Uncertain"].includes(s)?"warn":["Failed","Rejected","Send failed"].includes(s)?"bad":"";return '<span class="pill '+cls+'">'+esc(s)+'</span>';}
function cell(r,k){
 if(k==="name")return '<span class="student">'+esc(r.name)+'</span><span class="secondary">+'+esc(r.mobile)+'</span>';
 if(k==="score")return esc(r.score||"—")+'<span class="secondary">'+esc(r.scoreType||"")+'</span>';
 if(["delivery","api","engagement","pdf","sessionStatus"].includes(k))return badge(r[k]);
 if(k==="counselling")return badge(r.counselling?"Yes":"Not recorded");
 if(["firstResponse","updated"].includes(k))return esc(fmtDate(r[k]));
 return esc(r[k]||"—");
}
function renderTable(){
 const total=state.filtered.length,last=Math.max(1,Math.ceil(total/state.size));state.page=Math.min(state.page,last);
 const start=(state.page-1)*state.size;
 $("matches").innerHTML=number(unique(state.filtered,()=>true))+' students match <small>'+number(total)+' recipient records · '+(state.demo?'Sample preview':'Current data')+'</small>';
 $("thead").innerHTML=columnDefs.map(([k,label])=>'<th><button class="sort" data-sort="'+k+'">'+esc(label)+(state.sort===k?(state.dir===1?" ↑":" ↓"):"")+'</button></th>').join("");
 $("tbody").innerHTML=state.filtered.slice(start,start+state.size).map(r=>'<tr>'+columnDefs.map(([k])=>'<td>'+cell(r,k)+'</td>').join("")+'</tr>').join("");
 $("empty").classList.toggle("hidden",total>0);
 $("pageInfo").textContent=total?number(start+1)+"–"+number(Math.min(start+state.size,total))+" of "+number(total)+" records":"0 records";
 $("prev").disabled=state.page<=1;$("next").disabled=state.page>=last;
 $("export").disabled=$("topExport").disabled=!state.ready||!total;
}
function hydrate(data){
 $("overview").hidden=false;$("students").hidden=false;$("accessPanel").hidden=!data.demo;
 $("disconnect").hidden=!!data.demo;$("connectTop").hidden=!data.demo;
 state.rows=data.rows||[];state.campaigns=data.campaigns||[];state.demo=!!data.demo;state.ready=true;
 options("campaign",state.campaigns);loadOptions();overview();apply();
 $("connection").innerHTML='<span class="dot"></span>'+esc(state.demo?"Sample preview":"Live · "+fmtDate(data.generatedAt));
 notice(state.demo?"DEMO MODE — sample data only. Connect your authorized Google account to see real Google Sheets data.":(data.warnings||[]).join(" "));
 $("refresh").disabled=!!data.demo;
}
function demoData(){
 const names=["Sample Student A","Sample Student B","Sample Student C","Sample Student D","Sample Student E","Sample Student F","Sample Student G","Sample Student H","Sample Student I","Sample Student J","Sample Student K","Sample Student L"];
 const marks=["92%","90%+","89%","95%","80%–Below 90%","91%","Result awaited","70%–Below 80%","94%","90%","","82%"];
 const now=new Date().toISOString();
 const rows=names.map((name,i)=>({name,mobile:"9100000000"+String(i+1).padStart(2,"0"),campaign:i<10?"DEMO_001":"DEMO_002",optIn:"Granted",api:i===8?"Rejected":i===9?"Pending":"Accepted",delivery:["Read","Delivered","Read","Read","Sent","Delivered","Read","Failed","—","Not sent","Read","Sent"][i],submitted:i===9?"":now,firstResponse:i<6||i===10?now:"",linked:i<5||i===10,hasSession:i<7||i===10,engagement:i<4?"Report available":i<5||i===10?"Session linked":i===5?"Replied":i===6?"Previous session":"Not started",sessionStatus:i<4?"Completed":i<7?"Active":"",node:i<4?"COMPLETE":i<7?"ENTRANCE_EXAM":"",updated:i<7||i===10?now:"",exam:i<7||i===10?["CAT","MAT","CMAT","CAT","XAT","NMAT","CAT",""][i%8]:"",score:i<7?["95–100","90–Below 95","80–Below 90","98","85","230","Not sure"][i]:"",scoreType:i===5?"Scaled Score":i<7?"Percentile":"",class10:marks[i],class12:i<7?"85%":"",graduation:i<7?"75%":"",reportAvailable:i<4,pdf:i<3?"Delivered":i===3?"Submitted to Meta":"Not generated",counselling:i===0||i===3,location:i<5?"Chandigarh Tricity":"",budget:i<5?"₹3–5 Lakh":"",work:i<5?"Fresher":"",roi:i<5?"₹6–8 LPA":"",category:"",examMonth:"",response:i<6?"mba_start":""}));
 return {rows,campaigns:["DEMO_001","DEMO_002"],generatedAt:now,demo:true,warnings:[]};
}
// Self-contained XLSX exporter: ZIP store + OOXML inline strings.
// Inline string cells preserve WhatsApp numbers and cannot execute formulas.
const encoder=new TextEncoder();
const xml=v=>String(v??"").replace(/[\x00-\x08\x0B\x0C\x0E-\x1F]/g,"").replace(/[&<>"']/g,m=>({"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;","'":"&apos;"}[m]));
const crcTable=Uint32Array.from({length:256},(_,n)=>{let c=n;for(let i=0;i<8;i++)c=(c&1)?0xedb88320^(c>>>1):c>>>1;return c>>>0;});
function crc32(bytes){let c=0xffffffff;for(const b of bytes)c=crcTable[(c^b)&255]^(c>>>8);return (c^0xffffffff)>>>0;}
function zipStore(files){
 const local=[],central=[];let offset=0,size=0,count=0;
 const part=n=>{const b=new Uint8Array(n);return [b,new DataView(b.buffer)];};
 for(const [name,value] of Object.entries(files)){
  const path=encoder.encode(name),data=encoder.encode(value),crc=crc32(data);
  let [h,v]=part(30);v.setUint32(0,0x04034b50,true);v.setUint16(4,20,true);v.setUint16(6,0x800,true);v.setUint16(12,33,true);v.setUint32(14,crc,true);v.setUint32(18,data.length,true);v.setUint32(22,data.length,true);v.setUint16(26,path.length,true);
  local.push(h,path,data);
  let [ch,cv]=part(46);cv.setUint32(0,0x02014b50,true);cv.setUint16(4,20,true);cv.setUint16(6,20,true);cv.setUint16(8,0x800,true);cv.setUint16(14,33,true);cv.setUint32(16,crc,true);cv.setUint32(20,data.length,true);cv.setUint32(24,data.length,true);cv.setUint16(28,path.length,true);cv.setUint32(42,offset,true);
  central.push(ch,path);size+=ch.length+path.length;offset+=h.length+path.length+data.length;count++;
 }
 let [end,ev]=part(22);ev.setUint32(0,0x06054b50,true);ev.setUint16(8,count,true);ev.setUint16(10,count,true);ev.setUint32(12,size,true);ev.setUint32(16,offset,true);
 return new Blob([...local,...central,end],{type:"application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"});
}
function colLetter(n){let s="";for(n++;n;n=Math.floor((n-1)/26))s=String.fromCharCode(65+(n-1)%26)+s;return s;}
function sheetXml(rows){
 const widthXML='<cols>'+rows[0].map((h,j)=>'<col min="'+(j+1)+'" max="'+(j+1)+'" width="'+Math.max(15,Math.min(38,String(h).length+5))+'" customWidth="1"/>').join("")+'</cols>';
 return '<?xml version="1.0" encoding="UTF-8" standalone="yes"?><worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><sheetViews><sheetView workbookViewId="0"><pane ySplit="1" topLeftCell="A2" activePane="bottomLeft" state="frozen"/></sheetView></sheetViews>'+widthXML+'<sheetData>'+rows.map((row,i)=>'<row r="'+(i+1)+'">'+row.map((v,j)=>typeof v==='number'&&Number.isFinite(v)?'<c r="'+colLetter(j)+(i+1)+'"><v>'+v+'</v></c>':'<c r="'+colLetter(j)+(i+1)+'" t="inlineStr"'+(i===0?' s="1"':'')+'><is><t xml:space="preserve">'+xml(v)+'</t></is></c>').join("")+'</row>').join("")+'</sheetData><autoFilter ref="A1:'+colLetter(rows[0].length-1)+rows.length+'"/></worksheet>';
}
const exportColumns=[["campaign","Campaign ID"],["name","Student name"],["mobile","WhatsApp number"],["optIn","Opt-in status"],["api","API submission"],["delivery","Delivery status"],["submitted","Submitted at"],["sentAt","Sent at"],["deliveredAt","Delivered at"],["readAt","Read at"],["failedAt","Failed at"],["firstResponse","First response at"],["response","Student response"],["engagement","Engagement"],["linked","Linked session"],["sessionStatus","Session status"],["node","Current node"],["updated","Last session update"],["exam","Entrance exam"],["examMonth","Exam month"],["score","Exam score"],["scoreType","Score type"],["class10","Class 10 percentage"],["class12","Class 12 percentage"],["graduation","Graduation percentage"],["category","Category"],["work","Work experience"],["location","Preferred location"],["budget","MBA budget"],["roi","Expected ROI"],["reportAvailable","Report available"],["pdf","PDF status"],["counselling","Counselling requested"]];
function makeWorkbook(records){
 const data=[exportColumns.map(x=>x[1]),...records.map(r=>exportColumns.map(([k])=>{
  if(typeof r[k]==="boolean")return r[k]?"Yes":"No";
  if(["class10","class12","graduation","score"].includes(k)){
   const x=interval(r[k],k==="score"?10000:100);
   if(x&&x.lo===x.hi&&!x.loOpen&&!x.hiOpen)return x.lo;
  }
  return r[k]??"";
 }))];
 const files={
 "[Content_Types].xml":'<?xml version="1.0" encoding="UTF-8"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/><Override PartName="/xl/worksheets/sheet1.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/><Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/></Types>',
 "_rels/.rels":'<?xml version="1.0" encoding="UTF-8"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/></Relationships>',
 "xl/workbook.xml":'<?xml version="1.0" encoding="UTF-8"?><workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheets><sheet name="Filtered Students" sheetId="1" r:id="rId1"/></sheets></workbook>',
 "xl/_rels/workbook.xml.rels":'<?xml version="1.0" encoding="UTF-8"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet1.xml"/><Relationship Id="rId2" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/></Relationships>',
 "xl/styles.xml":'<?xml version="1.0" encoding="UTF-8"?><styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><fonts count="2"><font><sz val="11"/><name val="Calibri"/></font><font><b/><color rgb="FFFFFFFF"/><sz val="11"/><name val="Calibri"/></font></fonts><fills count="3"><fill><patternFill patternType="none"/></fill><fill><patternFill patternType="gray125"/></fill><fill><patternFill patternType="solid"><fgColor rgb="FF137F70"/><bgColor indexed="64"/></patternFill></fill></fills><borders count="1"><border><left/><right/><top/><bottom/><diagonal/></border></borders><cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs><cellXfs count="2"><xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0"/><xf numFmtId="0" fontId="1" fillId="2" borderId="0" xfId="0" applyFont="1" applyFill="1"/></cellXfs><cellStyles count="1"><cellStyle name="Normal" xfId="0" builtinId="0"/></cellStyles></styleSheet>',
 "xl/worksheets/sheet1.xml":sheetXml(data)
 };
 return zipStore(files);
}
function exportData(){
 if(!state.ready||!state.filtered.length)return;
 const url=URL.createObjectURL(makeWorkbook(state.filtered)),a=document.createElement("a");
 a.href=url;a.download=(state.demo?"DEMO_":"")+"Noor_Filtered_Students_"+new Date().toISOString().slice(0,10)+".xlsx";document.body.append(a);a.click();a.remove();setTimeout(()=>URL.revokeObjectURL(url),30000);
}
$("refresh").addEventListener("click",load);
$("connect").addEventListener("click",connectGoogle);
$("connectTop").addEventListener("click",connectGoogle);
$("disconnect").addEventListener("click",disconnectGoogle);
$("demo").addEventListener("click",()=>{if(!accessToken)hydrate(demoData());});
$("campaign").addEventListener("change",()=>{loadOptions();overview();apply();});
filters.forEach(id=>$(id).addEventListener(id==="search"||id.endsWith("Val")?"input":"change",()=>apply()));
$("clear").addEventListener("click",()=>{filters.forEach(id=>$(id).value=id==="matchMode"?"certain":"");apply();});
$("thead").addEventListener("click",e=>{const k=e.target.dataset.sort;if(!k)return;state.dir=state.sort===k?-state.dir:1;state.sort=k;apply();});
$("prev").addEventListener("click",()=>{state.page--;renderTable();});
$("next").addEventListener("click",()=>{state.page++;renderTable();});
$("pageSize").addEventListener("change",()=>{state.size=Number($("pageSize").value);state.page=1;renderTable();});
$("export").addEventListener("click",exportData);$("topExport").addEventListener("click",exportData);
document.querySelectorAll("nav a").forEach(a=>a.addEventListener("click",()=>{document.querySelectorAll("nav a").forEach(x=>x.classList.remove("active"));a.classList.add("active");}));
resetDashboard();

