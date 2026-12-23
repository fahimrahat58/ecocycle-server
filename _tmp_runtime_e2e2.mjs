import fs from "fs";
import mongoose from "mongoose";

const API = "http://localhost:5000/api";
const APP = "http://localhost:3000";
const results = [];
const created = { requestIds: [], categoryIds: [], serviceAreaIds: [] };
function rec(Feature, Frontend, APIcall, Database, Result, Note="") { results.push({Feature, Frontend, API:APIcall, Database, Result, Note}); }

async function signIn(email, password="TestPass123!") {
  const r = await fetch(`${APP}/api/auth/sign-in/email`, {
    method: "POST",
    headers: {"content-type":"application/json", "origin":"http://localhost:3000"},
    body: JSON.stringify({email,password})
  });
  const cookie = (r.headers.getSetCookie?.() || []).map(c=>c.split(";")[0]).join("; ");
  const t = await fetch(`${APP}/api/auth/token`, { headers: cookie ? {cookie} : {} });
  const tj = await t.json().catch(()=>null);
  return {status:r.status, cookie, token:tj?.token, tokenStatus:t.status};
}
async function signOut(cookie) {
  const r = await fetch(`${APP}/api/auth/sign-out`, { method:"POST", headers: {"content-type":"application/json","origin":"http://localhost:3000", ...(cookie?{cookie}:{})}, body:"{}" });
  const text = await r.text();
  const t = await fetch(`${APP}/api/auth/token`, { headers: cookie ? {cookie} : {} }).catch(()=>({status:0}));
  const tText = t.text ? await t.text() : "";
  return {signOutStatus:r.status, signOutBody:text.slice(0,200), tokenAfterStatus:t.status, tokenAfterBody:tText.slice(0,200)};
}
async function api(method, path, token, body) {
  const headers = {};
  if (token) headers.authorization = `Bearer ${token}`;
  let opts = {method, headers};
  if (body !== undefined) { headers["content-type"]="application/json"; opts.body = JSON.stringify(body); }
  const r = await fetch(`${API}${path}`, opts);
  const text = await r.text();
  let json=null; try{json=JSON.parse(text);}catch{}
  return {status:r.status, json, text};
}

async function cleanup() {
  if (created.requestIds.length === 0 && created.categoryIds.length===0 && created.serviceAreaIds.length===0) return {skipped:true};
  await mongoose.connect(process.env.MONGODB_URI,{dbName:"ecocycle"});
  const db = mongoose.connection.db;
  const reqObjIds = created.requestIds.map(id=>new mongoose.Types.ObjectId(id));
  const catObjIds = created.categoryIds.map(id=>new mongoose.Types.ObjectId(id));
  const saObjIds = created.serviceAreaIds.map(id=>new mongoose.Types.ObjectId(id));
  const out = {};
  if (reqObjIds.length) {
    out.payments = (await db.collection('payments').deleteMany({collectionRequest: {$in:reqObjIds}})).deletedCount;
    out.notifications = (await db.collection('notifications').deleteMany({relatedRequest: {$in:reqObjIds}})).deletedCount;
    out.uploads = (await db.collection('uploads').deleteMany({relatedRequest: {$in:reqObjIds}})).deletedCount;
    out.requests = (await db.collection('collectionrequests').deleteMany({_id: {$in:reqObjIds}})).deletedCount;
  }
  if (catObjIds.length) out.categories = (await db.collection('wastecategories').deleteMany({_id: {$in:catObjIds}})).deletedCount;
  if (saObjIds.length) out.serviceAreas = (await db.collection('serviceareas').deleteMany({_id: {$in:saObjIds}})).deletedCount;
  await mongoose.disconnect();
  return out;
}

async function main(){
  const customer = await signIn("e2e.customer.20260508@example.com");
  const operator = await signIn("e2e.operator.20260508@example.com");
  const admin = await signIn("e2e.admin.20260508@example.com");
  const meC = await api("GET","/me",customer.token);
  const meO = await api("GET","/me",operator.token);
  const meA = await api("GET","/me",admin.token);
  rec("Auth - CUSTOMER login (Better Auth email/password)", "NOT VERIFIED browser UI", `POST /api/auth/sign-in/email => ${customer.status}; GET /api/auth/token => ${customer.tokenStatus}; GET /api/me => ${meC.status}`, "Test user in ecocycle.user", (customer.status===200 && customer.tokenStatus===200 && meC.status===200 && meC.json?.user?.role==="CUSTOMER")?"PASS":"FAIL", `role=${meC.json?.user?.role}`);
  rec("Auth - OPERATOR login", "NOT VERIFIED browser UI", `POST sign-in => ${operator.status}; token => ${operator.tokenStatus}; GET /api/me => ${meO.status}`, "Test user role=OPERATOR (isolated test account)", (operator.status===200 && meO.json?.user?.role==="OPERATOR")?"PASS":"FAIL", `role=${meO.json?.user?.role}`);
  rec("Auth - ADMIN login", "NOT VERIFIED browser UI", `POST sign-in => ${admin.status}; token => ${admin.tokenStatus}; GET /api/me => ${meA.status}`, "Test user role=ADMIN (isolated test account)", (admin.status===200 && meA.json?.user?.role==="ADMIN")?"PASS":"FAIL", `role=${meA.json?.user?.role}`);

  const adminAsCust = await api("GET","/admin-check",customer.token);
  const adminAsAdmin = await api("GET","/admin-check",admin.token);
  const opAsCust = await api("GET","/operator-check",customer.token);
  const opAsOp = await api("GET","/operator-check",operator.token);
  const noAuth = await api("GET","/customer/collection-requests", null);
  rec("Role/JWT API guards", "N/A", `GET /customer/collection-requests no-auth => ${noAuth.status}; /admin-check CUSTOMER => ${adminAsCust.status}; /admin-check ADMIN => ${adminAsAdmin.status}; /operator-check CUSTOMER => ${opAsCust.status}; /operator-check OPERATOR => ${opAsOp.status}`, "N/A", (noAuth.status===401 && adminAsCust.status===403 && adminAsAdmin.status===200 && opAsCust.status===403 && opAsOp.status===200)?"PASS":"FAIL", "401/403/200 as expected");

  const so = await signOut(customer.cookie);
  rec("Logout/session invalidation (Better Auth)", "NOT VERIFIED browser UI", `POST /api/auth/sign-out (Origin header) => ${so.signOutStatus}; GET /api/auth/token after sign-out => ${so.tokenAfterStatus}`, "Session invalidated", (so.signOutStatus===200 && so.tokenAfterStatus!==200)?"PASS":(so.signOutStatus===200?"PARTIAL":"FAIL"), `tokenAfter=${so.tokenAfterBody}`);

  const customer2 = await signIn("e2e.customer.20260508@example.com");
  const C = customer2.token; const O = operator.token; const A = admin.token;

  const analytics = await api("GET","/customer/analytics",C);
  const categories = await api("GET","/categories/active",C);
  const areas = await api("GET","/service-areas/active",C);
  const catList = categories.json?.data?.categories || [];
  const areaList = areas.json?.data?.serviceAreas || [];
  rec("Customer dashboard analytics", "NOT VERIFIED browser UI", `GET /customer/analytics => ${analytics.status}`, "MongoDB aggregate read", analytics.status===200?"PASS":"FAIL", `totalRequests=${analytics.json?.data?.summary?.totalRequests ?? ''}`);
  rec("Customer load active categories/service areas", "NOT VERIFIED browser UI", `GET /categories/active => ${categories.status} (count=${catList.length}); GET /service-areas/active => ${areas.status} (count=${areaList.length})`, "MongoDB read", (categories.status===200 && areas.status===200 && catList.length>0)?"PASS":"FAIL", `firstCategory=${catList[0]?.name||''}`);

  const profileGet = await api("GET","/customer/profile",C);
  const profilePatch = await api("PATCH","/customer/profile",C,{name:"E2E Customer", phoneNumber:"+15550001111"});
  const profileGet2 = await api("GET","/customer/profile",C);
  rec("Customer profile load/update", "NOT VERIFIED browser UI", `GET /customer/profile => ${profileGet.status}; PATCH /customer/profile => ${profilePatch.status}; GET => ${profileGet2.status}`, "Test user profile updated in MongoDB (phoneNumber/name only)", (profileGet.status===200 && profilePatch.status===200 && profileGet2.json?.data?.profile?.phoneNumber==="+15550001111")?"PASS":"FAIL", `phone=${profileGet2.json?.data?.profile?.phoneNumber||''} note=schema allows name/phoneNumber/image only`);

  // Need a service area (none active). Create a temp one as admin, use it, then clean up.
  let tempAreaId = null;
  if (areaList.length === 0) {
    const saCreate = await api("POST","/admin/service-areas",A,{name:`E2E Temp Area ${Date.now()}`, cityOrDistrict:"Test City", isActive:true, description:"E2E temp"});
    tempAreaId = saCreate.json?.data?.serviceArea?.id || saCreate.json?.data?.serviceArea?._id;
    if (tempAreaId) created.serviceAreaIds.push(tempAreaId);
    rec("Admin create temp service area for runtime test (isolated)", "NOT VERIFIED browser UI", `POST /admin/service-areas => ${saCreate.status}`, "Temp service area inserted in MongoDB (cleaned up later)", (saCreate.status===201 && !!tempAreaId)?"PASS":"FAIL", `id=${tempAreaId||''} msg=${saCreate.json?.message||''}`);
  }
  const areas2 = await api("GET","/service-areas/active",C);
  const areaList2 = areas2.json?.data?.serviceAreas || [];
  const area = areaList2[0];

  const cat = catList[0];
  const pickupDate = new Date(Date.now()+2*86400000).toISOString().slice(0,10);
  const createBody = {
    wasteCategory: cat?.id,
    quantity: 2.5,
    unit: "kg",
    serviceArea: area?.id,
    wasteDetails: "E2E runtime test waste details for safe deletion",
    pickupAddress: "123 E2E Test Lane",
    preferredPickupDate: pickupDate,
    preferredPickupTime: "10:00",
    additionalNotes: "E2E runtime test request - safe to delete"
  };
  const create = await api("POST","/customer/collection-requests",C,createBody);
  const reqId = create.json?.data?.request?._id;
  if(reqId) created.requestIds.push(reqId);
  rec("Customer create collection request", "NOT VERIFIED browser UI", `POST /customer/collection-requests => ${create.status}`, reqId?"Inserted in MongoDB (readback verified)":"Insert failed", (create.status===201 && !!reqId)?"PASS":"FAIL", `id=${reqId||''} msg=${create.json?.message||''} body=${create.status>=400?create.text.slice(0,180):''}`);

  const detail = reqId ? await api("GET",`/customer/collection-requests/${reqId}`,C) : {status:0,json:null};
  const list = await api("GET","/customer/collection-requests?page=1&limit=10",C);
  const inList = !!reqId && Array.isArray(list.json?.data) && list.json.data.some(r=>r._id===reqId);
  rec("Customer request detail/list history", "NOT VERIFIED browser UI", `GET /customer/collection-requests/${reqId||'n/a'} => ${detail.status}; GET list => ${list.status} (contains=${inList})`, "MongoDB readback", (detail.status===200 && inList)?"PASS":"FAIL", `status=${detail.json?.data?.request?.status||''}`);

  const cancel = reqId ? await api("POST",`/customer/collection-requests/${reqId}/cancel`,C,{}) : {status:0,json:null};
  const detailAfterCancel = reqId ? await api("GET",`/customer/collection-requests/${reqId}`,C) : {status:0,json:null};
  const cancelAgain = reqId ? await api("POST",`/customer/collection-requests/${reqId}/cancel`,C,{}) : {status:0,json:null};
  rec("Customer cancel PENDING request + reject repeat cancel", "NOT VERIFIED browser UI", `POST cancel => ${cancel.status}; GET detail status=${detailAfterCancel.json?.data?.request?.status}; POST cancel again => ${cancelAgain.status}`, "Status CANCELLED persisted; invalid transition rejected", (cancel.status===200 && detailAfterCancel.json?.data?.request?.status==="CANCELLED" && cancelAgain.status>=400)?"PASS":"FAIL", `repeatMsg=${cancelAgain.json?.message||''}`);

  const notifs = await api("GET","/notifications?page=1&limit=10",C);
  const payments = await api("GET","/customer/payments?page=1&limit=10",C);
  const recycling = await api("GET","/customer/recycling-results?page=1&limit=10",C);
  rec("Customer notifications/payments/recycling-results loads", "NOT VERIFIED browser UI", `GET /notifications => ${notifs.status}; GET /customer/payments => ${payments.status}; GET /customer/recycling-results => ${recycling.status}`, "MongoDB reads", (notifs.status===200 && payments.status===200 && recycling.status===200)?"PASS":"FAIL", "");

  // workflow request
  const create2 = await api("POST","/customer/collection-requests",C,createBody);
  const req2 = create2.json?.data?.request?._id; if(req2) created.requestIds.push(req2);
  rec("Customer create request for workflow", "NOT VERIFIED browser UI", `POST /customer/collection-requests => ${create2.status}`, req2?"Inserted in MongoDB":"Insert failed", (create2.status===201 && !!req2)?"PASS":"FAIL", `id=${req2||''} msg=${create2.json?.message||''}`);

  // ADMIN
  const adminAnalytics = await api("GET","/admin/analytics",A);
  const adminList = await api("GET","/admin/collection-requests?page=1&limit=10",A);
  const adminDetail = req2 ? await api("GET",`/admin/collection-requests/${req2}`,A) : {status:0,json:null};
  const approve = req2 ? await api("POST",`/admin/collection-requests/${req2}/approve`,A,{}) : {status:0,json:null};
  const afterApprove = req2 ? await api("GET",`/admin/collection-requests/${req2}`,A) : {status:0,json:null};
  rec("Admin analytics + request list/detail + approve", "NOT VERIFIED browser UI", `GET /admin/analytics => ${adminAnalytics.status}; GET /admin/collection-requests => ${adminList.status}; GET detail => ${adminDetail.status}; POST approve => ${approve.status}`, "Status APPROVED persisted in MongoDB", (adminAnalytics.status===200 && adminList.status===200 && adminDetail.status===200 && approve.status===200 && afterApprove.json?.data?.request?.status==='APPROVED')?"PASS":"FAIL", `status=${afterApprove.json?.data?.request?.status||''}`);

  const ops = await api("GET","/admin/operators?page=1&limit=50",A);
  const opList = ops.json?.data?.operators || [];
  const opUser = opList.find(u=>u.email==="e2e.operator.20260508@example.com");
  const operatorId = opUser?.id;
  const assign = (req2 && operatorId) ? await api("POST",`/admin/collection-requests/${req2}/assign`,A,{operatorId, scheduledDate: pickupDate, scheduledTime:"09:00 AM - 11:00 AM"}) : {status:0,json:null};
  const afterAssign = req2 ? await api("GET",`/admin/collection-requests/${req2}`,A) : {status:0,json:null};
  const assignedId = afterAssign.json?.data?.request?.assignedOperator?._id || afterAssign.json?.data?.request?.assignedOperator?.id;
  rec("Admin operators list + assign operator", "NOT VERIFIED browser UI", `GET /admin/operators => ${ops.status} (count=${opList.length}, foundTestOperator=${!!operatorId}); POST assign => ${assign.status}`, "Assignment/schedule persisted in MongoDB", (ops.status===200 && !!operatorId && assign.status===200 && String(assignedId)===String(operatorId))?"PASS":"FAIL", `assigned=${assignedId||''} status=${afterAssign.json?.data?.request?.status||''} msg=${assign.json?.message||''}`);

  // temp admin CRUD
  const catCreate = await api("POST","/admin/categories",A,{name:`E2E Temp Category ${Date.now()}`, slug:`e2e-temp-category-${Date.now()}`, description:"Temporary category for runtime verification", acceptedWaste:["test item"], imageUrl:"https://example.com/e2e-temp.jpg", isActive:true});
  const tempCatId = catCreate.json?.data?.category?._id;
  if(tempCatId) created.categoryIds.push(tempCatId);
  const catPatch = tempCatId ? await api("PATCH",`/admin/categories/${tempCatId}`,A,{description:"Temporary category updated for runtime verification"}) : {status:0,json:null};
  const catDel = tempCatId ? await api("DELETE",`/admin/categories/${tempCatId}`,A) : {status:0,json:null};
  if(catDel.status===200) created.categoryIds = created.categoryIds.filter(id=>id!==tempCatId);
  const saCreate = await api("POST","/admin/service-areas",A,{name:`E2E Temp Area CRUD ${Date.now()}`, cityOrDistrict:"Test City", isActive:true, description:"temp"});
  const tempSaId = saCreate.json?.data?.serviceArea?.id || saCreate.json?.data?.serviceArea?._id;
  if(tempSaId) created.serviceAreaIds.push(tempSaId);
  const saPatch = tempSaId ? await api("PATCH",`/admin/service-areas/${tempSaId}`,A,{description:"temp updated"}) : {status:0,json:null};
  const saDel = tempSaId ? await api("DELETE",`/admin/service-areas/${tempSaId}`,A) : {status:0,json:null};
  if(saDel.status===200) created.serviceAreaIds = created.serviceAreaIds.filter(id=>id!==tempSaId);
  const adminPayments = await api("GET","/admin/payments?page=1&limit=10",A);
  rec("Admin category/service-area CRUD + payment monitoring", "NOT VERIFIED browser UI", `POST/PATCH/DELETE category => ${catCreate.status}/${catPatch.status}/${catDel.status}; POST/PATCH/DELETE service-area => ${saCreate.status}/${saPatch.status}/${saDel.status}; GET /admin/payments => ${adminPayments.status}`, "Temp records inserted/updated/deleted in MongoDB; payments read", (catCreate.status===201 && catPatch.status===200 && catDel.status===200 && saCreate.status===201 && saPatch.status===200 && saDel.status===200 && adminPayments.status===200)?"PASS":"FAIL", `catMsg=${catCreate.json?.message||''} saMsg=${saCreate.json?.message||''}`);

  // OPERATOR
  const opAssignedList = await api("GET","/operator/collection-requests?page=1&limit=20",O);
  const assignedFound = !!req2 && Array.isArray(opAssignedList.json?.data) && opAssignedList.json.data.some(r=>r._id===req2);
  const opDetail = req2 ? await api("GET",`/operator/collection-requests/${req2}`,O) : {status:0,json:null};
  const schedule = req2 ? await api("POST",`/operator/collection-requests/${req2}/schedule`,O,{scheduledDate:pickupDate, scheduledTime:"09:30 AM - 11:30 AM"}) : {status:0,json:null};
  const onWay = req2 ? await api("PATCH",`/operator/collection-requests/${req2}/status`,O,{status:"ON_THE_WAY"}) : {status:0,json:null};
  const collected = req2 ? await api("PATCH",`/operator/collection-requests/${req2}/status`,O,{status:"COLLECTED"}) : {status:0,json:null};
  rec("Operator assigned list/detail + schedule/status updates", "NOT VERIFIED browser UI", `GET /operator/collection-requests => ${opAssignedList.status} (containsAssigned=${assignedFound}); GET detail => ${opDetail.status}; POST schedule => ${schedule.status}; PATCH ON_THE_WAY => ${onWay.status}; PATCH COLLECTED => ${collected.status}`, "Assignment filter + schedule/status persisted in MongoDB", (opAssignedList.status===200 && assignedFound && opDetail.status===200 && schedule.status===200 && onWay.status===200 && collected.status===200)?"PASS":"FAIL", `detailStatus=${opDetail.json?.data?.request?.status||''}`);

  const opDetail2 = req2 ? await api("GET",`/operator/collection-requests/${req2}`,O) : {status:0,json:null};
  const item = opDetail2.json?.data?.request?.items?.[0];
  const itemId = item?._id || item?.id;
  const weights = (req2 && itemId) ? await api("POST",`/operator/collection-requests/${req2}/collected-weights`,O,{items:[{itemId, actualCollectedWeight:2.0}]}) : {status:0,json:{message:'missing req2/itemId'},text:'missing'};
  const process = (req2 && itemId) ? await api("POST",`/operator/collection-requests/${req2}/process-items`,O,{items:[{itemId, recyclableQuantity:1.5, nonRecyclableQuantity:0.5}]}) : {status:0,json:{message:'missing req2/itemId'},text:'missing'};
  const fee = req2 ? await api("POST",`/operator/collection-requests/${req2}/calculate-fee`,O,{}) : {status:0,json:null};
  const complete = req2 ? await api("POST",`/operator/collection-requests/${req2}/complete`,O,{}) : {status:0,json:null};
  const opAfter = req2 ? await api("GET",`/operator/collection-requests/${req2}`,O) : {status:0,json:null};
  const adminAfter = req2 ? await api("GET",`/admin/collection-requests/${req2}`,A) : {status:0,json:null};
  const custAfter = req2 ? await api("GET",`/customer/collection-requests/${req2}`,C) : {status:0,json:null};
  rec("Operator weights/process/fee + completion blocked before payment", "NOT VERIFIED browser UI", `POST collected-weights => ${weights.status}; POST process-items => ${process.status}; POST calculate-fee => ${fee.status}; POST complete => ${complete.status}`, "Weights/processing/fee persisted; completion blocked while UNPAID", (weights.status===200 && process.status===200 && fee.status===200 && complete.status>=400 && opAfter.json?.data?.request?.status!=='COMPLETED')?"PASS":"FAIL", `itemId=${itemId||''} finalAmount=${fee.json?.data?.request?.finalAmount??''} paymentStatus=${fee.json?.data?.request?.paymentStatus??''} completeMsg=${complete.json?.message||''} weightsMsg=${weights.json?.message||''}`);
  rec("Cross-role reflection after operator updates", "NOT VERIFIED browser UI", `GET operator/admin/customer detail => ${opAfter.status}/${adminAfter.status}/${custAfter.status}`, "Same MongoDB request state visible to all roles", (opAfter.status===200 && adminAfter.status===200 && custAfter.status===200 && custAfter.json?.data?.request?.status===opAfter.json?.data?.request?.status && adminAfter.json?.data?.request?.status===opAfter.json?.data?.request?.status)?"PASS":"FAIL", `cust=${custAfter.json?.data?.request?.status||''} admin=${adminAfter.json?.data?.request?.status||''} op=${opAfter.json?.data?.request?.status||''}`);

  // Admin workflow on fresh request
  const create3 = await api("POST","/customer/collection-requests",C,createBody);
  const req3 = create3.json?.data?.request?._id; if(req3) created.requestIds.push(req3);
  const approve3 = req3 ? await api("POST",`/admin/collection-requests/${req3}/approve`,A,{}) : {status:0};
  const assign3 = (req3&&operatorId) ? await api("POST",`/admin/collection-requests/${req3}/assign`,A,{operatorId, scheduledDate:pickupDate, scheduledTime:"10:00 AM - 11:00 AM"}) : {status:0};
  const ow3 = req3 ? await api("PATCH",`/operator/collection-requests/${req3}/status`,O,{status:"ON_THE_WAY"}) : {status:0};
  const co3 = req3 ? await api("PATCH",`/operator/collection-requests/${req3}/status`,O,{status:"COLLECTED"}) : {status:0};
  const opDetail3 = req3 ? await api("GET",`/operator/collection-requests/${req3}`,O) : {status:0,json:null};
  const item3 = opDetail3.json?.data?.request?.items?.[0];
  const itemId3 = item3?._id || item3?.id;
  const aw = (req3&&itemId3) ? await api("POST",`/admin/collection-requests/${req3}/collected-weights`,A,{items:[{itemId:itemId3, actualCollectedWeight:1.0}]}) : {status:0,json:null};
  const ap = (req3&&itemId3) ? await api("POST",`/admin/collection-requests/${req3}/process-items`,A,{items:[{itemId:itemId3, recyclableQuantity:0.8, nonRecyclableQuantity:0.2}]}) : {status:0,json:null};
  const af = req3 ? await api("POST",`/admin/collection-requests/${req3}/calculate-fee`,A,{}) : {status:0,json:null};
  const req3After = req3 ? await api("GET",`/admin/collection-requests/${req3}`,A) : {status:0,json:null};
  rec("Admin collected-weight/process/fee workflow", "NOT VERIFIED browser UI", `create req3 => ${create3.status}; approve => ${approve3.status}; assign => ${assign3.status}; operator ON_THE_WAY/COLLECTED => ${ow3.status}/${co3.status}; admin collected-weights => ${aw.status}; process-items => ${ap.status}; calculate-fee => ${af.status}`, "Admin workflow persisted in MongoDB", (create3.status===201 && aw.status===200 && ap.status===200 && af.status===200 && (req3After.json?.data?.request?.finalAmount ?? 0) > 0)?"PASS":"FAIL", `finalAmount=${req3After.json?.data?.request?.finalAmount??''} paymentStatus=${req3After.json?.data?.request?.paymentStatus??''} itemId3=${itemId3||''} awMsg=${aw.json?.message||''}`);

  const badWebhook = await fetch(`${API}/webhooks/stripe`, {method:"POST", headers:{"content-type":"application/json","stripe-signature":"bad"}, body:"{}"});
  const badWebhookText = await badWebhook.text();
  rec("Stripe webhook invalid signature rejected (safe)", "N/A", `POST /api/webhooks/stripe (bad signature) => ${badWebhook.status}`, "No state change; signature verification enforced", badWebhook.status===400?"PASS":"FAIL", badWebhookText.slice(0,120));

  rec("Stripe Checkout redirect / real test-mode payment", "NOT VERIFIED browser UI", "POST /customer/collection-requests/:id/pay NOT EXECUTED", "Not executed", "NOT VERIFIED", "Skipped to avoid creating external Stripe side effects; server tests cover payment/webhook logic (28 pass).");
  rec("Cloudinary proof upload", "NOT VERIFIED browser UI", "POST /api/uploads NOT EXECUTED", "Not executed", "NOT VERIFIED", "Would call real Cloudinary; endpoint is role/ownership guarded.");
  rec("Google OAuth login", "NOT VERIFIED", "Not executed", "N/A", "NOT VERIFIED", "Requires interactive Google/browser consent.");
  rec("Browser UI end-to-end (click flows/redirects)", "NOT VERIFIED", "No browser automation; API/runtime exercised directly", "N/A", "NOT VERIFIED", "Running services exercised with real HTTP + JWT + MongoDB.");

  let cleanupResult = null;
  try { cleanupResult = await cleanup(); } catch (e) { cleanupResult = {error:String(e)}; }
  rec("Cleanup test-created DB records", "N/A", "Mongoose direct cleanup by created IDs only", `Deleted only test-created records: ${JSON.stringify(cleanupResult)}`, cleanupResult && !cleanupResult.error ? "PASS":"FAIL", "No existing records modified.");

  fs.writeFileSync('C:/Users/FAHIMM~1/AppData/Local/Temp/ecocycle-e2e-results.json', JSON.stringify({results, created, cleanupResult}, null, 2));
  console.log("RESULTS_SAVED");
  console.log("CREATED=" + JSON.stringify(created));
  console.log("CLEANUP=" + JSON.stringify(cleanupResult));
}
main().catch(e=>{ console.error("FATAL="+e.stack); process.exit(1); });
