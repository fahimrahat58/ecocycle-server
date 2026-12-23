import fs from 'fs';
import mongoose from 'mongoose';
const data = JSON.parse(fs.readFileSync('C:/Users/FAHIMM~1/AppData/Local/Temp/ecocycle-ui-created.json','utf8'));
await mongoose.connect(process.env.MONGODB_URI,{dbName:'ecocycle'});
const db=mongoose.connection.db;
const reqIds = (data.requestIds||[]).map(id=>new mongoose.Types.ObjectId(id));
const saIds = (data.serviceAreaIds||[]).map(id=>new mongoose.Types.ObjectId(id));
const out={};
if(reqIds.length){ out.payments=(await db.collection('payments').deleteMany({collectionRequest:{$in:reqIds}})).deletedCount; out.notifications=(await db.collection('notifications').deleteMany({relatedRequest:{$in:reqIds}})).deletedCount; out.uploads=(await db.collection('uploads').deleteMany({relatedRequest:{$in:reqIds}})).deletedCount; out.requests=(await db.collection('collectionrequests').deleteMany({_id:{$in:reqIds}, additionalNotes:{$regex:/E2E UI/}})).deletedCount; }
if(saIds.length){ out.serviceAreas=(await db.collection('serviceareas').deleteMany({_id:{$in:saIds}, name:/^E2E UI Temp Area/})).deletedCount; }
console.log(JSON.stringify(out));
await mongoose.disconnect();
