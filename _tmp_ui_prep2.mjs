import fs from 'fs';
const APP='http://localhost:3000'; const API='http://localhost:5000/api';
async function signIn(email){
  const r=await fetch(`${APP}/api/auth/sign-in/email`,{method:'POST',headers:{'content-type':'application/json','origin':'http://localhost:3000'},body:JSON.stringify({email,password:'TestPass123!'})});
  const cookie=(r.headers.getSetCookie?.()||[]).map(c=>c.split(';')[0]).join('; ');
  const t=await fetch(`${APP}/api/auth/token`,{headers: cookie?{cookie}:{}}); const tj=await t.json();
  return tj.token;
}
const adminToken = await signIn('e2e.admin.20260508@example.com');
const saRes = await fetch(`${API}/service-areas/active`); const sa=await saRes.json();
console.log(JSON.stringify({active: sa?.data?.serviceAreas?.map(a=>({id:a.id,name:a.name}))}));
