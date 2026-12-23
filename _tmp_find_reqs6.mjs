import mongoose from "mongoose";
await mongoose.connect(process.env.MONGODB_URI,{dbName:"ecocycle"});
const db=mongoose.connection.db;
const since = new Date(Date.now() - 30*60*1000);
const reqs = await db.collection("collectionrequests").find({createdAt:{$gte:since}, notes:{$regex:/E2E runtime test request/}}).project({_id:1,status:1,createdAt:1,paymentStatus:1,finalAmount:1}).sort({createdAt:-1}).toArray();
console.log(JSON.stringify(reqs.map(r=>({id:String(r._id),status:r.status,paymentStatus:r.paymentStatus,finalAmount:r.finalAmount,createdAt:r.createdAt})), null, 2));
await mongoose.disconnect();
