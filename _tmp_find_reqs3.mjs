import mongoose from "mongoose";
await mongoose.connect(process.env.MONGODB_URI,{dbName:"ecocycle"});
const db=mongoose.connection.db;
const reqs = await db.collection("collectionrequests").find({notes:"E2E runtime test request - safe to delete"}).project({_id:1,status:1,paymentStatus:1,finalAmount:1,assignedOperator:1,createdAt:1,items:1}).sort({createdAt:-1}).toArray();
console.log(JSON.stringify(reqs.map(r=>({_id:String(r._id),status:r.status,paymentStatus:r.paymentStatus,finalAmount:r.finalAmount,items:(r.items||[]).map(i=>({_id:String(i._id),wasteCategoryId:String(i.wasteCategoryId)}))})), null, 2));
await mongoose.disconnect();
