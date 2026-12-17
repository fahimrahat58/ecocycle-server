import mongoose, { type Model } from "mongoose";

const { Schema, model } = mongoose;

/**
 * Better Auth owns the `user` collection (and its indexes) in the `ecocycle`
 * database. This schema only describes the existing documents so the rest of
 * the backend can reference users with populate()/refs. Do not create a second
 * user collection or redefine authentication fields here.
 */

export const USER_ROLES = ["CUSTOMER", "ADMIN", "OPERATOR"] as const;

export type UserRole = (typeof USER_ROLES)[number];

export interface IUser {
  name: string;
  email: string;
  emailVerified: boolean;
  image?: string | null;
  role: UserRole;
  /**
   * Server-managed account state. Missing/undefined is treated as active for
   * backward compatibility with existing users created before Phase 7.4.
   */
  isActive?: boolean;
  phoneNumber?: string;
  createdAt: Date;
  updatedAt: Date;
}

const userSchema = new Schema<IUser>(
  {
    name: {
      type: String,
      required: true,
      trim: true,
    },
    email: {
      type: String,
      required: true,
      lowercase: true,
      trim: true,
      // No unique/index option here: the Better Auth adapter already manages
      // indexes on the `user` collection.
    },
    emailVerified: {
      type: Boolean,
      required: true,
      default: false,
    },
    image: {
      type: String,
      default: null,
    },
    role: {
      type: String,
      required: true,
      enum: [...USER_ROLES],
      default: "CUSTOMER",
    },
    // Backward-compatible: existing documents may not have this field.
    // Missing means active; only an explicit false disables access.
    isActive: {
      type: Boolean,
      default: undefined,
    },
    phoneNumber: {
      type: String,
      trim: true,
      default: undefined,
    },
  },
  {
    collection: "user",
    // Keep fields written by Better Auth that are not listed above.
    strict: false,
    // Better Auth stores createdAt/updatedAt under the same names.
    timestamps: true,
    versionKey: false,
  },
);

export const User =
  (mongoose.models.User as Model<IUser>) ?? model<IUser>("User", userSchema);
