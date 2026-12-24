import { createHash, randomUUID } from "node:crypto";
import type { QueryFilter, Types } from "mongoose";
import { CollectionRequest, Upload, type IUpload } from "../../models/index.js";
import { ApiError } from "../../utils/api-error.js";
import { toObjectId } from "../../utils/validation.js";
import {
  buildPagination,
  type PaginationMetadata,
} from "../collection-requests/collectionRequest.service.js";
import type {
  CreateUploadInput,
  ListUploadsQuery,
} from "./uploads.validation.js";

const MAX_UPLOAD_BYTES = 5 * 1024 * 1024;
const REQUEST_TIMEOUT_MS = 15_000;
const KNOWN_ROLES = ["ADMIN", "OPERATOR", "CUSTOMER"];

interface UploadActor {
  id: string;
  role: string;
}

interface CloudinaryConfig {
  cloudName: string;
  apiKey: string;
  apiSecret: string;
}

type UploadRecord = {
  _id: Types.ObjectId;
  owner: Types.ObjectId;
  relatedRequest?: Types.ObjectId | null;
  publicId: string;
  secureUrl: string;
  originalName: string;
  mimeType: string;
  bytes: number;
  folder: string;
  createdAt: Date;
};

export interface UploadResponse {
  id: string;
  url: string;
  publicId: string;
  originalName: string;
  mimeType: string;
  bytes: number;
  relatedRequestId: string | null;
  createdAt: Date;
}

export interface UploadListResult {
  uploads: UploadResponse[];
  pagination: PaginationMetadata;
}

const uploadFailure = (): ApiError =>
  new ApiError(502, "Upload failed. Please try again later.");

const getCloudinaryConfig = (): CloudinaryConfig => {
  const cloudName = process.env.CLOUDINARY_CLOUD_NAME?.trim();
  const apiKey = process.env.CLOUDINARY_API_KEY?.trim();
  const apiSecret = process.env.CLOUDINARY_API_SECRET?.trim();

  if (!cloudName || !apiKey || !apiSecret) {
    throw new ApiError(
      503,
      "Uploads are not configured. Please try again later.",
    );
  }

  return { cloudName, apiKey, apiSecret };
};

const sign = (
  publicId: string,
  timestamp: number,
  apiSecret: string,
): string =>
  createHash("sha256")
    .update(`public_id=${publicId}&timestamp=${timestamp}${apiSecret}`)
    .digest("hex");

// Cloudinary requires every signed upload parameter to be included in the
// signature. Parameters are supplied in alphabetical order before the secret.
const signUpload = (
  publicId: string,
  folder: string,
  timestamp: number,
  apiSecret: string,
): string =>
  createHash("sha256")
    .update(
      `folder=${folder}&public_id=${publicId}&timestamp=${timestamp}${apiSecret}`,
    )
    .digest("hex");

const decodeBase64 = (content: string): Buffer => {
  const buffer = Buffer.from(content, "base64");

  if (buffer.length === 0) {
    throw new ApiError(400, "File content cannot be empty");
  }

  if (buffer.length > MAX_UPLOAD_BYTES) {
    throw new ApiError(400, "File is too large. Maximum size is 5 MiB.");
  }

  // Buffer.from is lenient; re-encoding rejects non-canonical base64 input.
  if (buffer.toString("base64") !== content) {
    throw new ApiError(400, "Content must be valid base64");
  }

  return buffer;
};

const normalizeRole = (role: string): string => {
  const upperRole = role.toUpperCase();
  return KNOWN_ROLES.includes(upperRole) ? upperRole.toLowerCase() : "user";
};

const verifyRequestAccess = async (
  requestId: Types.ObjectId,
  actor: UploadActor,
): Promise<void> => {
  const request = await CollectionRequest.findById(requestId)
    .select("customer assignedOperator")
    .lean();

  if (!request) {
    throw new ApiError(404, "Collection request not found");
  }

  if (actor.role === "ADMIN") return;

  if (
    actor.role === "CUSTOMER" &&
    request.customer &&
    String(request.customer) === actor.id
  ) {
    return;
  }

  if (
    actor.role === "OPERATOR" &&
    request.assignedOperator &&
    String(request.assignedOperator) === actor.id
  ) {
    return;
  }

  throw new ApiError(404, "Collection request not found");
};

const uploadToCloudinary = async (
  config: CloudinaryConfig,
  upload: {
    publicId: string;
    folder: string;
    fileName: string;
    mimeType: string;
    buffer: Buffer;
  },
): Promise<string> => {
  const timestamp = Math.floor(Date.now() / 1000);
  const signature = signUpload(
    upload.publicId,
    upload.folder,
    timestamp,
    config.apiSecret,
  );
  const form = new FormData();

  form.append("api_key", config.apiKey);
  form.append("timestamp", String(timestamp));
  form.append("public_id", upload.publicId);
  form.append("folder", upload.folder);
  form.append("signature", signature);
  form.append(
    "file",
    new Blob([new Uint8Array(upload.buffer)], { type: upload.mimeType }),
    upload.fileName,
  );

  let response: Response;
  try {
    response = await fetch(
      `https://api.cloudinary.com/v1_1/${config.cloudName}/auto/upload`,
      {
        method: "POST",
        body: form,
        signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
      },
    );
  } catch {
    throw uploadFailure();
  }

  if (!response.ok) {
    throw uploadFailure();
  }

  let payload: unknown;
  try {
    payload = await response.json();
  } catch {
    throw uploadFailure();
  }

  const secureUrl =
    typeof payload === "object" && payload !== null
      ? (payload as { secure_url?: unknown }).secure_url
      : undefined;
  const expectedPrefix = `https://res.cloudinary.com/${config.cloudName}/`;

  if (
    typeof secureUrl !== "string" ||
    !secureUrl.startsWith(expectedPrefix)
  ) {
    throw uploadFailure();
  }

  return secureUrl;
};

const destroyOnCloudinary = async (
  config: CloudinaryConfig,
  folder: string,
  publicId: string,
  resourceType: "image" | "raw",
): Promise<void> => {
  // Cloudinary stores uploads under "<folder>/<public_id>" and exposes
  // destroy under resource-specific endpoints (not /auto/destroy).
  const fullPublicId = folder ? `${folder}/${publicId}` : publicId;
  const timestamp = Math.floor(Date.now() / 1000);
  const form = new FormData();

  form.append("api_key", config.apiKey);
  form.append("timestamp", String(timestamp));
  form.append("public_id", fullPublicId);
  form.append("signature", sign(fullPublicId, timestamp, config.apiSecret));

  try {
    const response = await fetch(
      `https://api.cloudinary.com/v1_1/${config.cloudName}/${resourceType}/destroy`,
      {
        method: "POST",
        body: form,
        signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
      },
    );

    if (!response.ok) return;
    await response.json().catch(() => undefined);
  } catch {
    // Best-effort cleanup only; the database record is still removed.
  }
};

const serializeUpload = (upload: UploadRecord): UploadResponse => ({
  id: String(upload._id),
  url: upload.secureUrl,
  publicId: upload.publicId,
  originalName: upload.originalName,
  mimeType: upload.mimeType,
  bytes: upload.bytes,
  relatedRequestId: upload.relatedRequest ? String(upload.relatedRequest) : null,
  createdAt: upload.createdAt,
});

export const createUpload = async (
  actor: UploadActor,
  body: CreateUploadInput,
): Promise<UploadResponse> => {
  const config = getCloudinaryConfig();
  const ownerId = toObjectId(actor.id, "user id");
  const relatedRequestId = body.relatedRequestId
    ? toObjectId(body.relatedRequestId, "related request id")
    : null;

  if (relatedRequestId) {
    await verifyRequestAccess(relatedRequestId, actor);
  }

  const buffer = decodeBase64(body.contentBase64);
  const folder = `ecocycle/${normalizeRole(actor.role)}`;
  const publicId = randomUUID();
  const secureUrl = await uploadToCloudinary(config, {
    publicId,
    folder,
    fileName: body.fileName,
    mimeType: body.mimeType,
    buffer,
  });

  const upload = await Upload.create({
    owner: ownerId,
    relatedRequest: relatedRequestId,
    publicId,
    secureUrl,
    originalName: body.fileName,
    mimeType: body.mimeType,
    bytes: buffer.length,
    folder,
  });

  return serializeUpload(upload as unknown as UploadRecord);
};

export const listUploads = async (
  actor: UploadActor,
  query: ListUploadsQuery,
): Promise<UploadListResult> => {
  const filter: QueryFilter<IUpload> = {};

  if (query.relatedRequestId) {
    const requestId = toObjectId(query.relatedRequestId, "related request id");
    await verifyRequestAccess(requestId, actor);
    filter.relatedRequest = requestId;
  } else {
    filter.owner = toObjectId(actor.id, "user id");
  }

  const skip = (query.page - 1) * query.limit;
  const [uploads, total] = await Promise.all([
    Upload.find(filter)
      .sort({ createdAt: -1, _id: -1 })
      .skip(skip)
      .limit(query.limit)
      .lean<UploadRecord[]>(),
    Upload.countDocuments(filter),
  ]);

  return {
    uploads: uploads.map(serializeUpload),
    pagination: buildPagination(total, query.page, query.limit),
  };
};

export const deleteUpload = async (
  id: Types.ObjectId,
  actor: UploadActor,
): Promise<{ id: string }> => {
  const upload = await Upload.findById(id).lean<UploadRecord | null>();

  if (!upload) {
    throw new ApiError(404, "Upload not found");
  }

  if (actor.role !== "ADMIN" && String(upload.owner) !== actor.id) {
    throw new ApiError(403, "Access denied");
  }

  let config: CloudinaryConfig | null = null;
  try {
    config = getCloudinaryConfig();
  } catch {
    config = null;
  }

  if (config) {
    await destroyOnCloudinary(
      config,
      upload.folder,
      upload.publicId,
      upload.mimeType === "application/pdf" ? "raw" : "image",
    );
  }

  await Upload.deleteOne({ _id: id });

  return { id: String(id) };
};
