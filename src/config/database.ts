import mongoose from "mongoose";

type MongooseCache = {
  conn: typeof mongoose | null;
  promise: Promise<typeof mongoose> | null;
};

const globalForMongoose = globalThis as typeof globalThis & {
  __ecocycleMongoose?: MongooseCache;
};

const cache: MongooseCache =
  globalForMongoose.__ecocycleMongoose ?? { conn: null, promise: null };

if (!globalForMongoose.__ecocycleMongoose) {
  globalForMongoose.__ecocycleMongoose = cache;
}

const connectDatabase = async (): Promise<typeof mongoose> => {
  const mongoUri = process.env.MONGODB_URI;

  if (!mongoUri) {
    throw new Error("MONGODB_URI is missing");
  }

  if (cache.conn) {
    return cache.conn;
  }

  if (!cache.promise) {
    cache.promise = mongoose.connect(mongoUri, {
      dbName: "ecocycle",
      bufferCommands: false,
    });
  }

  try {
    cache.conn = await cache.promise;
  } catch (error) {
    cache.promise = null;
    throw error;
  }

  return cache.conn;
};

export default connectDatabase;
