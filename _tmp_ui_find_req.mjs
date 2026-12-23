import fs from 'fs';
import mongoose from 'mongoose';
await mongoose.connect(process.env.MONGODB_URI,{dbName:'ecocycle'});
const db=mongoose.connection.db;
const since=new Date(Date.now()-10*60*1000);
const reqs=await db.collection('collectionrequests').find({additionalNotes:'E2E UI workflow request - safe to delete', createdAt:{$gte:since}}).project({_id:1,status:1,createdAt:1}).toArray();
console.log(JSON.stringify(reqs.map(r=>({id:String(r._id),status:r.status}))));
await mongoose.disconnect();
