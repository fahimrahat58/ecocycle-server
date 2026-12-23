import mongoose from "mongoose";
await mongoose.connect(process.env.MONGODB_URI,{dbName:"ecocycle"});
const db=mongoose.connection.db;
const cols = await db.listCollections().toArray();
console.log(cols.map(c=>c.name).sort().join('\n'));
await mongoose.disconnect();
