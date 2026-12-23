import mongoose from "mongoose";
await mongoose.connect(process.env.MONGODB_URI,{dbName:"ecocycle"});
const db=mongoose.connection.db;
const reqs = await db.collection("collectionrequests").find({notes:"E2E runtime test request - safe to delete"}).project({_id:1,status:1,createdAt:1}).sort({createdAt:-1}).toArray();
console.log(JSON.stringify(reqs.map(r=>({id:String(r._id),status:r.status,createdAt:r.createdAt})), null, 2));
await mongoose.disconnect();
