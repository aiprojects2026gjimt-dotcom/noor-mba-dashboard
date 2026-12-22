// The sole password login endpoint; apply the Vercel WAF rate limit here.
import {protectedRequest,login,handleError} from "../lib/admin-auth.js";
export default async function handler(req,res){
  try{return login(req,res,protectedRequest(req,res));}
  catch(e){return handleError(res,e);}
}
