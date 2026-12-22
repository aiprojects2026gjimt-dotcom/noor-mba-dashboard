import test from "node:test";
import assert from "node:assert/strict";
import {randomBytes} from "node:crypto";
const origin="https://noor-mba-dashboard.vercel.app";
const auth={password:"test-only-sample-password",secret:randomBytes(32).toString("base64")};
const base=x=>Buffer.from(JSON.stringify(x)).toString("base64url");
Object.assign(process.env,{VERCEL_ENV:"production",DASHBOARD_AUTH:JSON.stringify(auth),GCP_PROJECT_ID:"noor-mba-dashboard",GCP_PROJECT_NUMBER:"20717963794",GCP_WORKLOAD_IDENTITY_POOL_ID:"vercel-dashboard",GCP_WORKLOAD_IDENTITY_POOL_PROVIDER_ID:"vercel",GCP_SERVICE_ACCOUNT_EMAIL:"gjimt-chatbot-dashboard@noor-mba-dashboard.iam.gserviceaccount.com",VERCEL_OIDC_TOKEN:base({alg:"RS256",typ:"JWT"})+"."+base({exp:Math.floor(Date.now()/1000)+3600,sub:"test"})+".ZmFrZQ"});
const {default:dashboard}=await import("../api/dashboard.js");
const {default:login}=await import("../api/login.js");
const originalFetch=globalThis.fetch;
const upstream=[];
globalThis.fetch=async(url,opts)=>{
 upstream.push({url,opts});
 if(url==="https://sts.googleapis.com/v1/token")return Response.json({access_token:"federated"});
 if(url.includes("iamcredentials.googleapis.com"))return Response.json({accessToken:"read-only",expireTime:new Date(Date.now()+3600000).toISOString()});
 if(url.includes("sheets.googleapis.com"))return Response.json(url.includes("batchGet")?{valueRanges:[{values:[["Name"],["Sample"]]}]}:{properties:{title:"Test"},sheets:[]});
 throw Error("Unexpected URL");
};
async function call(handler,body,{cookie="",originValue=origin,method="POST",ip="192.0.2.10"}={}){
 const req={method,body,headers:{origin:originValue,cookie,"content-type":"application/json","sec-fetch-site":"same-origin","x-vercel-forwarded-for":ip}};
 const res={code:200,headers:{},setHeader(k,v){this.headers[k]=v},status(n){this.code=n;return this},json(data){this.data=data;return this}};
 await handler(req,res);return res;
}
const id="ABCDEFGHIJKLMNOPQRST123";
test("Admin credential verification, session protection and retained read-only federation",async()=>{
 try{
  let r=await call(dashboard,{action:"meta",sheetId:id});assert.equal(r.code,401);assert.equal(upstream.length,0);
  r=await call(login,{username:"admin",password:auth.password},{originValue:"https://untrusted.example"});assert.equal(r.code,403);
  r=await call(dashboard,{action:"login",username:"admin",password:auth.password});assert.equal(r.code,401);
  r=await call(dashboard,{action:"session"});assert.equal(r.data.authenticated,false);
  r=await call(login,{username:"admin",password:"wrong"});assert.equal(r.code,401);
  r=await call(login,{username:"wrong",password:auth.password});assert.equal(r.code,401);
  r=await call(login,{username:"admin",password:auth.password});assert.equal(r.code,200);
  assert.equal(r.data.authenticated,true);assert.equal(r.data.password,undefined);
  assert.ok(r.data.expiresAt>Date.now()+7*3600000);assert.match(r.headers["Set-Cookie"][0],/Secure; HttpOnly; SameSite=Strict/);
  const cookie=r.headers["Set-Cookie"][0].split(";")[0];
  r=await call(dashboard,{action:"session"},{cookie});assert.equal(r.data.authenticated,true);
  r=await call(dashboard,{action:"meta",sheetId:id},{cookie:cookie.slice(0,-1)+(cookie.endsWith("A")?"B":"A")});assert.equal(r.code,401);assert.equal(upstream.length,0);
  r=await call(dashboard,{action:"meta",sheetId:"https://example.com"},{cookie});assert.equal(r.code,400);
  r=await call(dashboard,{action:"meta",sheetId:id},{cookie});assert.equal(r.code,200);assert.equal(upstream.length,3);assert.equal(upstream[2].opts.headers.Authorization,"Bearer read-only");
  assert.equal(JSON.parse(upstream[1].opts.body).scope[0],"https://www.googleapis.com/auth/spreadsheets.readonly");
  r=await call(dashboard,{action:"values",sheetId:id,format:"generic",tab:"A'B"},{cookie});assert.equal(r.code,200);assert.equal(new URL(upstream.at(-1).url).searchParams.get("ranges"),"'A''B'");
  r=await call(dashboard,{action:"values",sheetId:id,format:"campaign"},{cookie});assert.equal(r.code,200);assert.equal(new URL(upstream.at(-1).url).searchParams.getAll("ranges").length,3);
  r=await call(dashboard,{action:"write",sheetId:id},{cookie});assert.equal(r.code,400);
  for(let i=0;i<5;i++){r=await call(login,{username:"admin",password:"wrong"},{ip:"192.0.2.20"});assert.equal(r.code,401);}
  r=await call(login,{username:"admin",password:auth.password},{ip:"192.0.2.20"});assert.equal(r.code,429);
  r=await call(dashboard,{action:"logout"},{cookie});assert.equal(r.code,200);assert.match(r.headers["Set-Cookie"][0],/Max-Age=0/);
  process.env.DASHBOARD_AUTH=JSON.stringify({...auth,password:"changed"});r=await call(dashboard,{action:"meta",sheetId:id},{cookie});assert.equal(r.code,401);
  delete process.env.DASHBOARD_AUTH;r=await call(login,{username:"admin",password:auth.password});assert.equal(r.code,503);
  process.env.DASHBOARD_AUTH=JSON.stringify(auth);process.env.VERCEL_ENV="preview";r=await call(dashboard,{action:"meta",sheetId:id},{cookie});assert.equal(r.code,503);
 }finally{globalThis.fetch=originalFetch;}
});
