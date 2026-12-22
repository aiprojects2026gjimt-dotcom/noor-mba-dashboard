import test from "node:test";
import assert from "node:assert/strict";
import {generateKeyPairSync,sign} from "node:crypto";
import {OAuth2Client} from "google-auth-library";
const client="20717963794-j49h74shmgvrm0oh8fbm33sijjoceo5k.apps.googleusercontent.com";
const origin="https://noor-mba-dashboard.vercel.app";
const staff="aiprojects2026gjimt@gmail.com";
const {publicKey,privateKey}=generateKeyPairSync("rsa",{modulusLength:2048});
const originalCerts=OAuth2Client.prototype.getFederatedSignonCertsAsync;
OAuth2Client.prototype.getFederatedSignonCertsAsync=async()=>({certs:{test:publicKey.export({type:"spki",format:"pem"})},format:"PEM"});
const base=x=>Buffer.from(JSON.stringify(x)).toString("base64url");
const now=()=>Math.floor(Date.now()/1000);
function jwt(overrides={}){
 const input=base({alg:"RS256",typ:"JWT",kid:"test"})+"."+base({iss:"https://accounts.google.com",aud:client,sub:"12345",email:staff,email_verified:true,iat:now()-5,exp:now()+3500,...overrides});
 return input+"."+sign("RSA-SHA256",Buffer.from(input),privateKey).toString("base64url");
}
Object.assign(process.env,{VERCEL_ENV:"production",GCP_PROJECT_ID:"noor-mba-dashboard",GCP_PROJECT_NUMBER:"20717963794",GCP_WORKLOAD_IDENTITY_POOL_ID:"vercel-dashboard",GCP_WORKLOAD_IDENTITY_POOL_PROVIDER_ID:"vercel",GCP_SERVICE_ACCOUNT_EMAIL:"gjimt-chatbot-dashboard@noor-mba-dashboard.iam.gserviceaccount.com",VERCEL_OIDC_TOKEN:base({alg:"RS256",typ:"JWT"})+"."+base({exp:now()+3600,sub:"test"})+".ZmFrZQ"});
const {default:handler}=await import("../api/dashboard.js");
const originalFetch=globalThis.fetch;
const upstream=[];
globalThis.fetch=async(url,opts)=>{
 upstream.push({url,opts});
 if(url==="https://sts.googleapis.com/v1/token")return Response.json({access_token:"federated"});
 if(url.includes("iamcredentials.googleapis.com"))return Response.json({accessToken:"read-only",expireTime:new Date(Date.now()+3600000).toISOString()});
 if(url.includes("sheets.googleapis.com"))return Response.json(url.includes("batchGet")?{valueRanges:[{values:[["Name"],["Sample"]]}]}:{properties:{title:"Test"},sheets:[]});
 throw Error("Unexpected URL");
};
async function call(body,{cookie="",originValue=origin,method="POST"}={}){
 const req={method,body,headers:{origin:originValue,cookie,"content-type":"application/json","sec-fetch-site":"same-origin"}};
 const res={code:200,headers:{},setHeader(k,v){this.headers[k]=v},status(n){this.code=n;return this},json(data){this.data=data;return this}};
 await handler(req,res);return res;
}
const id="ABCDEFGHIJKLMNOPQRST123";
test("production staff access, nonce, verified identity and read-only federation",async()=>{
 try{
  let r=await call({action:"meta",sheetId:id});assert.equal(r.code,401);assert.equal(upstream.length,0);
  r=await call({action:"session"},{originValue:"https://untrusted.example"});assert.equal(r.code,403);
  r=await call({action:"session"},{method:"GET"});assert.equal(r.code,405);
  r=await call({action:"session"});assert.equal(r.code,200);assert.equal(r.data.authenticated,false);assert.ok(r.data.nonce);
  const nonce=r.data.nonce;
  const nonceCookie="__Host-gjimt_signin_nonce="+nonce;
  r=await call({action:"login",credential:jwt({nonce,email:"other@gmail.com"})},{cookie:nonceCookie});assert.equal(r.code,403);
  r=await call({action:"login",credential:jwt({nonce:"wrong"})},{cookie:nonceCookie});assert.equal(r.code,401);
  r=await call({action:"login",credential:jwt({nonce,exp:now()-1})},{cookie:nonceCookie});assert.equal(r.code,401);
  r=await call({action:"login",credential:jwt({nonce,aud:"wrong-client"})},{cookie:nonceCookie});assert.equal(r.code,401);
  r=await call({action:"login",credential:jwt({nonce})},{cookie:nonceCookie});assert.equal(r.code,200);assert.equal(r.data.authenticated,true);
  assert.match(r.headers["Set-Cookie"][0],/Secure; HttpOnly; SameSite=Strict/);assert.equal(r.data.credential,undefined);
  const cookie=r.headers["Set-Cookie"][0].split(";")[0];
  r=await call({action:"session"},{cookie});assert.equal(r.data.authenticated,true);
  r=await call({action:"meta",sheetId:"https://example.com"},{cookie});assert.equal(r.code,400);assert.equal(upstream.length,0);
  r=await call({action:"meta",sheetId:id},{cookie});assert.equal(r.code,200);assert.equal(upstream.length,3);assert.equal(upstream[2].opts.headers.Authorization,"Bearer read-only");
  assert.equal(JSON.parse(upstream[1].opts.body).scope[0],"https://www.googleapis.com/auth/spreadsheets.readonly");
  r=await call({action:"values",sheetId:id,format:"generic",tab:"A'B"},{cookie});assert.equal(r.code,200);
  assert.equal(new URL(upstream.at(-1).url).searchParams.get("ranges"),"'A''B'");
  r=await call({action:"values",sheetId:id,format:"campaign"},{cookie});assert.equal(r.code,200);
  assert.equal(new URL(upstream.at(-1).url).searchParams.getAll("ranges").length,3);
  const count=upstream.length;
  r=await call({action:"write",sheetId:id},{cookie});assert.equal(r.code,400);assert.equal(upstream.length,count);
  r=await call({action:"logout"},{cookie});assert.equal(r.code,200);assert.match(r.headers["Set-Cookie"][0],/Max-Age=0/);
  process.env.VERCEL_ENV="preview";r=await call({action:"meta",sheetId:id},{cookie});assert.equal(r.code,503);
 }finally{globalThis.fetch=originalFetch;OAuth2Client.prototype.getFederatedSignonCertsAsync=originalCerts;}
});
