import { asyncHandler } from "../../utils/async-handler.js";
import { validate } from "../../utils/validation.js";
import * as aiService from "./ai.service.js";
import { chatRequestSchema } from "./ai.validation.js";

export const chat = asyncHandler(async (req, res) => {
  const input = validate(chatRequestSchema, req.body);
  const reply = await aiService.generateReply(input);

  res.json({
    success: true,
    message: "Assistant response",
    data: { reply, configured: true },
  });
});
