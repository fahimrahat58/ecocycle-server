import mongoose from "mongoose";
await mongoose.connect(process.env.MONGODB_URI,{dbName:"ecocycle"});
const db=mongoose.connection.db;
const reqs = await db.collection("collectionrequests").find({notes:"E2E runtime test request - safe to delete"}).project({_id:1,status:1,paymentStatus:1,finalAmount:1,"assignedOperator":1,createdAt:1,items:1}).sort({createdAt:-1}).limit(10).toArray();
console.log(JSON.stringify(reqs,null,2));
await mongoose.disconnect();
