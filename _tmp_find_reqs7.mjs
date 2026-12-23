import mongoose from "mongoose";
await mongoose.connect(process.env.MONGODB_URI,{dbName:"ecocycle"});
const db=mongoose.connection.db;
const since = new Date(Date.now() - 30*60*1000);
const reqs = await db.collection("collectionrequests").find({createdAt:{$gte:since}, $or:[{notes:{$regex:/E2E runtime test request/}},{additionalNotes:{$regex:/E2E runtime test request/}}]}).project({_id:1,status:1,createdAt:1,paymentStatus:1,finalAmount:1,additionalNotes:1,notes:1}).sort({createdAt:-1}).toArray();
const cats = await db.collection("wastecategories").find({name:/^E2E Temp Category/}).project({_id:1,name:1}).toArray();
const areas = await db.collection("serviceareas").find({name:/^E2E Temp Area/}).project({_id:1,name:1}).toArray();
console.log(JSON.stringify({reqs:reqs.map(r=>({id:String(r._id),status:r.status,paymentStatus:r.paymentStatus,finalAmount:r.finalAmount,notes:r.notes,additionalNotes:r.additionalNotes})),cats:cats.map(c=>({id:String(c._id),name:c.name})),areas:areas.map(a=>({id:String(a._id),name:a.name}))}, null, 2));
await mongoose.disconnect();
