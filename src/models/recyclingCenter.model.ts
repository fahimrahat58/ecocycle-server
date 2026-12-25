import mongoose, { type Model } from "mongoose";

const { Schema, model } = mongoose;

export interface IRecyclingCenter {
  name: string;
  normalizedName: string;
  address?: string;
  description?: string;
  isActive: boolean;
  createdAt: Date;
  updatedAt: Date;
}

const recyclingCenterSchema = new Schema<IRecyclingCenter>(
  {
    name: {
      type: String,
      required: [true, "Recycling center name is required"],
      trim: true,
      minlength: [2, "Recycling center name must be at least 2 characters long"],
      maxlength: [200, "Recycling center name cannot exceed 200 characters"],
    },
    // Case-insensitive uniqueness without relying on collation.
    normalizedName: {
      type: String,
      required: true,
      trim: true,
      lowercase: true,
      maxlength: 200,
    },
    address: {
      type: String,
      trim: true,
      maxlength: [200, "Address cannot exceed 200 characters"],
      default: undefined,
    },
    description: {
      type: String,
      trim: true,
      maxlength: [500, "Description cannot exceed 500 characters"],
      default: undefined,
    },
    isActive: {
      type: Boolean,
      default: true,
    },
  },
  { timestamps: true },
);

recyclingCenterSchema.index({ normalizedName: 1 }, { unique: true });
recyclingCenterSchema.index({ isActive: 1, name: 1, createdAt: -1 });

export const RecyclingCenter =
  (mongoose.models.RecyclingCenter as Model<IRecyclingCenter>) ??
  model<IRecyclingCenter>("RecyclingCenter", recyclingCenterSchema);
