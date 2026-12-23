import mongoose from "mongoose";
await mongoose.connect(process.env.MONGODB_URI);
const db = mongoose.connection.db;
const users = db.collection("user");
const found = await users.find({email: {$regex: /e2e\.(customer|operator|admin)\.20260508@example\.com/}}).project({email:1,role:1,_id:1}).toArray();
console.log("DB=" + db.databaseName);
console.log("FOUND=" + JSON.stringify(found));
console.log("TOTAL_USERS=" + await users.countDocuments());
await mongoose.disconnect();
