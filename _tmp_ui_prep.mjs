import fs from 'fs';
import mongoose from 'mongoose';
const APP='http://localhost:3000'; const API='http://localhost:5000/api';
async function signIn(email){
  const r=await fetch(`${APP}/api/auth/sign-in/email`,{method:'POST',headers:{'content-type':'application/json','origin':'http://localhost:3000'},body:JSON.stringify({email,password:'TestPass123!'})});
  const cookie=(r.headers.getSetCookie?.()||[]).map(c=>c.split(';')[0]).join('; ');
  const t=await fetch(`${APP}/api/auth/token`,{headers: cookie?{cookie}:{}}); const tj=await t.json();
  return tj.token;
}
const adminToken = await signIn('e2e.admin.20260508@example.com');
const catRes = await fetch(`${API}/categories/active`); const cat=await catRes.json();
const saRes = await fetch(`${API}/service-areas/active`); const sa=await saRes.json();
let area = sa?.data?.serviceAreas?.[0];
let createdAreaId=null;
if(!area){
  const r = await fetch(`${API}/admin/service-areas`,{method:'POST',headers:{'content-type':'application/json',authorization:`Bearer ${adminToken}`},body:JSON.stringify({name:`E2E UI Temp Area ${Date.now()}`,cityOrDistrict:'Test City',isActive:true,description:'temp ui e2e'})});
  const j=await r.json();
  area = j?.data?.serviceArea;
  createdAreaId = area?.id || area?._id;
  fs.writeFileSync('C:/Users/FAHIMM~1/AppData/Local/Temp/ecocycle-ui-area.txt', createdAreaId||'');
}
console.log(JSON.stringify({catId:cat?.data?.categories?.[0]?.id, catName:cat?.data?.categories?.[0]?.name, areaId:area?.id||area?._id, areaName:area?.name, createdAreaId}));
