import fs from 'fs';
const APP='http://localhost:3000'; const API='http://localhost:5000/api';
async function signIn(email){
  const r=await fetch(`${APP}/api/auth/sign-in/email`,{method:'POST',headers:{'content-type':'application/json','origin':'http://localhost:3000'},body:JSON.stringify({email,password:'TestPass123!'})});
  const cookie=(r.headers.getSetCookie?.()||[]).map(c=>c.split(';')[0]).join('; ');
  const t=await fetch(`${APP}/api/auth/token`,{headers: cookie?{cookie}:{}}); const tj=await t.json();
  return tj.token;
}
const C = await signIn('e2e.customer.20260508@example.com');
const catRes = await fetch(`${API}/categories/active`); const cat=await catRes.json();
const saRes = await fetch(`${API}/service-areas/active`); const sa=await saRes.json();
const category=cat.data.categories[0];
const area=sa.data.serviceAreas[0];
const pickupDate = new Date(Date.now()+2*86400000).toISOString().slice(0,10);
const r = await fetch(`${API}/customer/collection-requests`,{method:'POST',headers:{'content-type':'application/json',authorization:`Bearer ${C}`},body:JSON.stringify({
  items:[{wasteCategory:category.id, quantity:2, unit:'kg'}],
  serviceArea: area.id,
  wasteDetails:'E2E UI admin workflow test - safe to delete',
  pickupAddress:'456 Admin Workflow Lane',
  preferredPickupDate: pickupDate,
  preferredPickupTime:'09:00',
  additionalNotes:'E2E UI workflow request - safe to delete'
})});
const j=await r.json();
const id=j?.data?.request?._id;
const existing = fs.existsSync('C:/Users/FAHIMM~1/AppData/Local/Temp/ecocycle-ui-created.json') ? JSON.parse(fs.readFileSync('C:/Users/FAHIMM~1/AppData/Local/Temp/ecocycle-ui-created.json','utf8')) : {requestIds:[],serviceAreaIds:[]};
if(id) existing.requestIds.push(id);
fs.writeFileSync('C:/Users/FAHIMM~1/AppData/Local/Temp/ecocycle-ui-created.json', JSON.stringify(existing));
console.log(JSON.stringify({status:r.status, id, msg:j?.message}));
