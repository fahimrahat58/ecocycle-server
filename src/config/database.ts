import mongoose from "mongoose";

const connectDatabase = async (): Promise<void> => {
  const mongoUri = process.env.MONGODB_URI;

  if (!mongoUri) {
    throw new Error("MONGODB_URI is missing");
  }

  await mongoose.connect(mongoUri, {
    dbName: "ecocycle",
  });

  console.log("MongoDB connected successfully");
};

export default connectDatabase;
