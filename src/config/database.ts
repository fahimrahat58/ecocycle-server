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

  // A cached Mongoose instance can outlive a dropped serverless connection.
  // Reconnect whenever the underlying connection is no longer ready.
  if (cache.conn && mongoose.connection.readyState === 1) {
    return cache.conn;
  }

  if (mongoose.connection.readyState !== 1) {
    cache.conn = null;
    cache.promise = null;
  }

  if (!cache.promise) {
    cache.promise = mongoose.connect(mongoUri, {
      dbName: "ecocycle",
      bufferCommands: false,
      // Fail fast on serverless cold starts instead of hanging until the
      // default 30s server-selection timeout exceeds the function deadline.
      serverSelectionTimeoutMS: 5_000,
      connectTimeoutMS: 5_000,
      socketTimeoutMS: 20_000,
      maxPoolSize: 10,
      minPoolSize: 0,
      maxIdleTimeMS: 30_000,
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
