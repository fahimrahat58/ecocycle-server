import mongoose, { type Model } from "mongoose";

const { Schema, model } = mongoose;

export interface IWasteCategory {
  name: string;
  slug: string;
  description: string;
  acceptedWaste: string[];
  imageUrl: string;
  // Optional for backward compatibility with categories created before pricing.
  pricePerUnit?: number | null;
  isActive: boolean;
  createdAt: Date;
  updatedAt: Date;
}

const wasteCategorySchema = new Schema<IWasteCategory>(
  {
    name: {
      type: String,
      required: [true, "Category name is required"],
      trim: true,
      minlength: [2, "Category name must be at least 2 characters long"],
      maxlength: [100, "Category name cannot exceed 100 characters"],
    },
    slug: {
      type: String,
      required: [true, "Slug is required"],
      unique: true,
      lowercase: true,
      trim: true,
      match: [
        /^[a-z0-9]+(?:-[a-z0-9]+)*$/,
        "Slug must contain only lowercase letters, numbers and hyphens",
      ],
    },
    description: {
      type: String,
      required: [true, "Description is required"],
      trim: true,
      maxlength: [1000, "Description cannot exceed 1000 characters"],
    },
    acceptedWaste: {
      type: [String],
      required: [true, "Accepted waste information is required"],
      validate: {
        validator: (items: string[]) => items.length > 0,
        message: "At least one accepted waste item is required",
      },
    },
    imageUrl: {
      type: String,
      required: [true, "Image URL is required"],
      trim: true,
      validate: {
        validator: (value: string) => /^https?:\/\/\S+$/i.test(value),
        message: "Image URL must be a valid http(s) URL",
      },
    },
    // Additive pricing. Null/missing means price not configured yet.
    pricePerUnit: {
      type: Number,
      default: null,
      min: [0, "Price per unit cannot be negative"],
    },
    isActive: {
      type: Boolean,
      default: true,
    },
  },
  {
    timestamps: true,
  },
);

wasteCategorySchema.index({ name: 1 }, { unique: true });
wasteCategorySchema.index({ isActive: 1, createdAt: -1 });

export const WasteCategory =
  (mongoose.models.WasteCategory as Model<IWasteCategory>) ??
  model<IWasteCategory>("WasteCategory", wasteCategorySchema);
