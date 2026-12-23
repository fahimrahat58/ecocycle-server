import mongoose from "mongoose";

const emails = [
  "e2e.customer.20260508@example.com",
  "e2e.operator.20260508@example.com",
  "e2e.admin.20260508@example.com",
];

await mongoose.connect(process.env.MONGODB_URI);
const db = mongoose.connection.db;
const users = db.collection("user");

const before = await users.find({email: {$in: emails}}).project({email:1,role:1,isActive:1}).toArray();
console.log("BEFORE=" + JSON.stringify(before));

await users.updateOne({email:"e2e.operator.20260508@example.com"}, {$set:{role:"OPERATOR", isActive:true, updatedAt:new Date()}});
await users.updateOne({email:"e2e.admin.20260508@example.com"}, {$set:{role:"ADMIN", isActive:true, updatedAt:new Date()}});
await users.updateOne({email:"e2e.customer.20260508@example.com"}, {$set:{role:"CUSTOMER", isActive:true, updatedAt:new Date()}});

const after = await users.find({email: {$in: emails}}).project({email:1,role:1,isActive:1}).toArray();
console.log("AFTER=" + JSON.stringify(after));
await mongoose.disconnect();
