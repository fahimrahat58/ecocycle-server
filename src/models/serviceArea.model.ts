import mongoose, { type Model } from "mongoose";

const { Schema, model } = mongoose;

export interface IServiceArea {
  name: string;
  normalizedName: string;
  cityOrDistrict?: string;
  description?: string;
  isActive: boolean;
  createdAt: Date;
  updatedAt: Date;
}

const serviceAreaSchema = new Schema<IServiceArea>(
  {
    name: {
      type: String,
      required: [true, "Service area name is required"],
      trim: true,
      minlength: [2, "Service area name must be at least 2 characters long"],
      maxlength: [100, "Service area name cannot exceed 100 characters"],
    },
    // Used for case-insensitive uniqueness checks/indexing without relying on collation.
    normalizedName: {
      type: String,
      required: true,
      trim: true,
      lowercase: true,
      maxlength: 100,
    },
    cityOrDistrict: {
      type: String,
      trim: true,
      maxlength: [100, "City or district cannot exceed 100 characters"],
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

serviceAreaSchema.index({ normalizedName: 1 }, { unique: true });
serviceAreaSchema.index({ isActive: 1, name: 1, createdAt: -1 });

export const ServiceArea =
  (mongoose.models.ServiceArea as Model<IServiceArea>) ??
  model<IServiceArea>("ServiceArea", serviceAreaSchema);
