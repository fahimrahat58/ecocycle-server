import mongoose from "mongoose";
await mongoose.connect(process.env.MONGODB_URI,{dbName:"ecocycle"});
const db=mongoose.connection.db;
const reqs = await db.collection("collectionrequests").find({notes:"E2E runtime test request - safe to delete"}).project({_id:1,status:1,paymentStatus:1,finalAmount:1,assignedOperator:1,createdAt:1}).sort({createdAt:-1}).toArray();
const cats = await db.collection("wastecategories").find({name:/^E2E Temp Category/}).project({_id:1,name:1}).toArray();
const areas = await db.collection("serviceareas").find({name:/^E2E Temp Area/}).project({_id:1,name:1}).toArray();
const uploads = await db.collection("uploads").find({originalName:/E2E/}).project({_id:1,originalName:1}).toArray();
console.log(JSON.stringify({reqs,cats,areas,uploads}, null, 2));
await mongoose.disconnect();
