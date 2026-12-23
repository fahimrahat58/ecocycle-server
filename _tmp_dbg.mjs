const APP="http://localhost:3000"; const API="http://localhost:5000/api";
async function signIn(email){
  const r=await fetch(`${APP}/api/auth/sign-in/email`,{method:"POST",headers:{"content-type":"application/json",origin:"http://localhost:3000"},body:JSON.stringify({email,password:"TestPass123!"})});
  const cookie=(r.headers.getSetCookie?.()||[]).map(c=>c.split(";")[0]).join("; ");
  const t=await fetch(`${APP}/api/auth/token`,{headers:cookie?{cookie}:{}});
  const tj=await t.json();
  return {cookie,token:tj.token};
}
async function api(method,path,token,body){
  const r=await fetch(`${API}${path}`,{method,headers:{...(token?{authorization:`Bearer ${token}`}:{}),...(body?{"content-type":"application/json"}:{})},body:body?JSON.stringify(body):undefined});
  const text=await r.text();
  return {status:r.status,text};
}
const c=await signIn("e2e.customer.20260508@example.com");
const a=await signIn("e2e.admin.20260508@example.com");

// profile patch
const prof = await api("PATCH","/customer/profile",c.token,{name:"E2E Customer",phoneNumber:"+15550001111",address:"123 Test Lane",city:"Test City"});
console.log("PROFILE",prof.status,prof.text);

// categories
const cats = await api("GET","/categories/active",c.token);
const catsJ=JSON.parse(cats.text);
const catId=catsJ.data.categories[0].id;
console.log("CATID",catId);

// create request
const pickupDate = new Date(Date.now()+2*86400000).toISOString().slice(0,10);
const createBody={items:[{wasteCategoryId:catId,estimatedWeight:2.5}],pickupAddress:"123 E2E Test Lane",city:"Test City",area:"E2E Area",postalCode:"12345",preferredPickupDate:pickupDate,preferredPickupTime:"10:00 AM - 12:00 PM",notes:"E2E runtime test request - safe to delete"};
const create = await api("POST","/customer/collection-requests",c.token,createBody);
console.log("CREATE",create.status,create.text);

// admin category create
const catCreate = await api("POST","/admin/categories",a.token,{name:`E2E Temp Category ${Date.now()}`,description:"temp",isActive:true,pricePerKg:1.23});
console.log("CATCREATE",catCreate.status,catCreate.text);
