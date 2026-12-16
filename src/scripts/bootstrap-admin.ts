import "dotenv/config";
import mongoose from "mongoose";
import { hashPassword, verifyPassword } from "better-auth/crypto";

/**
 * One-time initial ADMIN bootstrap.
 *
 * This is an operator-run CLI script, not an HTTP endpoint. It creates the
 * first ADMIN directly in the collections owned by Better Auth, using Better
 * Auth's own password hashing function and the exact document shape Better
 * Auth writes for an email/password user. Public sign-up stays untouched and
 * cannot assign roles because `role` is configured with `input: false`.
 *
 * Run with: npm run bootstrap:admin
 */

const USER_COLLECTION = "user";
const ACCOUNT_COLLECTION = "account";
const ADMIN_ROLE = "ADMIN";

interface AdminCredentials {
  name: string;
  email: string;
  password: string;
}

const readAdminCredentials = (): AdminCredentials => {
  const name = process.env.INITIAL_ADMIN_NAME?.trim();
  const email = process.env.INITIAL_ADMIN_EMAIL?.trim().toLowerCase();
  // Never trim or transform the password; only validate its length.
  const password = process.env.INITIAL_ADMIN_PASSWORD;

  const missing: string[] = [];
  if (!name) missing.push("INITIAL_ADMIN_NAME");
  if (!email) missing.push("INITIAL_ADMIN_EMAIL");
  if (!password) missing.push("INITIAL_ADMIN_PASSWORD");

  if (missing.length > 0) {
    throw new Error(
      `Missing required environment variables: ${missing.join(", ")}`,
    );
  }

  // Values are guaranteed to exist after the checks above.
  const finalName = name as string;
  const finalEmail = email as string;
  const finalPassword = password as string;

  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(finalEmail)) {
    throw new Error("INITIAL_ADMIN_EMAIL must be a valid email address");
  }

  if (finalName.length < 2 || finalName.length > 100) {
    throw new Error(
      "INITIAL_ADMIN_NAME must be between 2 and 100 characters long",
    );
  }

  // Match the existing Better Auth emailAndPassword settings.
  if (finalPassword.length < 8 || finalPassword.length > 128) {
    throw new Error(
      "INITIAL_ADMIN_PASSWORD must be between 8 and 128 characters long",
    );
  }

  return { name: finalName, email: finalEmail, password: finalPassword };
};

const connect = async (): Promise<void> => {
  const uri = process.env.MONGODB_URI;

  if (!uri) {
    throw new Error("MONGODB_URI is missing");
  }

  // BOOTSTRAP_DB_NAME is an optional override for isolated verification runs.
  // Normal usage always targets the application database, "ecocycle".
  const dbName = process.env.BOOTSTRAP_DB_NAME || "ecocycle";

  await mongoose.connect(uri, { dbName });
};

const bootstrapAdmin = async (): Promise<void> => {
  const credentials = readAdminCredentials();

  await connect();

  const db = mongoose.connection.db;
  if (!db) {
    throw new Error("MongoDB database is not available");
  }

  const users = db.collection(USER_COLLECTION);
  const accounts = db.collection(ACCOUNT_COLLECTION);

  // One-time guard: if any ADMIN already exists, the bootstrap is complete.
  const existingAdmin = await users.findOne(
    { role: ADMIN_ROLE },
    { projection: { _id: 1 } },
  );

  if (existingAdmin) {
    console.log("Admin bootstrap already completed. No changes were made.");
    return;
  }

  // Never silently promote an existing account (e.g. a customer that already
  // registered with the configured admin email).
  const existingUser = await users.findOne(
    { email: credentials.email },
    { projection: { _id: 1, role: 1 } },
  );

  if (existingUser) {
    throw new Error(
      "An account with INITIAL_ADMIN_EMAIL already exists. " +
        "Refusing to modify an existing account; choose a different email or " +
        "promote it manually after verifying ownership.",
    );
  }

  const now = new Date();
  const userId = new mongoose.Types.ObjectId();

  // This matches the user document shape Better Auth writes for email/password
  // sign-up, with the server-controlled role set to ADMIN.
  await users.insertOne({
    _id: userId,
    name: credentials.name,
    email: credentials.email,
    emailVerified: false,
    role: ADMIN_ROLE,
    createdAt: now,
    updatedAt: now,
  });

  try {
    // Better Auth stores the scrypt hash in the `account` collection. The
    // adapter converts reference fields (account.userId) to ObjectId, so the
    // stored value must be an ObjectId, not the string form of the id.
    const passwordHash = await hashPassword(credentials.password);

    await accounts.insertOne({
      accountId: userId.toString(),
      providerId: "credential",
      userId,
      password: passwordHash,
      createdAt: now,
      updatedAt: now,
    });
  } catch (error) {
    // Avoid leaving an unusable user behind if credential creation fails.
    await users.deleteOne({ _id: userId });
    throw error;
  }

  // Post-creation verification without logging the password or hash.
  const admin = await users.findOne(
    { _id: userId },
    { projection: { role: 1, email: 1 } },
  );
  const credential = await accounts.findOne(
    { userId },
    { projection: { providerId: 1, password: 1 } },
  );

  if (
    admin?.role !== ADMIN_ROLE ||
    credential?.providerId !== "credential" ||
    typeof credential.password !== "string"
  ) {
    throw new Error("Initial admin verification failed");
  }

  const passwordMatches = await verifyPassword({
    hash: credential.password,
    password: credentials.password,
  });

  if (!passwordMatches) {
    throw new Error("Initial admin credential verification failed");
  }

  console.log("Initial admin account created successfully.");
  console.log("Role verified: ADMIN");
  console.log("Login credential verification: passed");
};

try {
  await bootstrapAdmin();
} catch (error) {
  console.error("Admin bootstrap failed:", error instanceof Error ? error.message : "Unknown error");
  process.exitCode = 1;
} finally {
  await mongoose.disconnect();
}
