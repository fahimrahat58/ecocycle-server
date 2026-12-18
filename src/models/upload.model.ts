import mongoose, { type Model, type Types } from "mongoose";

const { Schema, model } = mongoose;

export interface IUpload {
  owner: Types.ObjectId;
  relatedRequest?: Types.ObjectId | null;
  publicId: string;
  secureUrl: string;
  originalName: string;
  mimeType: string;
  bytes: number;
  folder: string;
  createdAt: Date;
  updatedAt: Date;
}

const uploadSchema = new Schema<IUpload>(
  {
    owner: {
      type: Schema.Types.ObjectId,
      ref: "User",
      required: [true, "Owner is required"],
    },
    relatedRequest: {
      type: Schema.Types.ObjectId,
      ref: "CollectionRequest",
      default: null,
    },
    publicId: {
      type: String,
      required: [true, "Public id is required"],
      trim: true,
    },
    secureUrl: {
      type: String,
      required: [true, "Secure URL is required"],
      trim: true,
    },
    originalName: {
      type: String,
      required: [true, "Original name is required"],
      trim: true,
    },
    mimeType: {
      type: String,
      required: [true, "MIME type is required"],
      trim: true,
    },
    bytes: {
      type: Number,
      required: [true, "Byte size is required"],
      min: [0, "Byte size cannot be negative"],
    },
    folder: {
      type: String,
      required: [true, "Folder is required"],
      trim: true,
    },
  },
  {
    timestamps: true,
  },
);

uploadSchema.index({ owner: 1, createdAt: -1 });
uploadSchema.index({ relatedRequest: 1, createdAt: -1 });

export const Upload =
  (mongoose.models.Upload as Model<IUpload>) ??
  model<IUpload>("Upload", uploadSchema);
