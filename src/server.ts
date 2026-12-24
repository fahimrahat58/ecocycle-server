import "dotenv/config";
import app from "./app.js";
import connectDatabase from "./config/database.js";
import { isProductionLogging } from "./middlewares/requestLogger.middleware.js";
import { redactLogValue } from "./utils/logRedaction.js";

const PORT = Number(process.env.PORT) || 5000;

const startServer = async () => {
  try {
    await connectDatabase();

    app.listen(PORT, () => {
      console.log(`EcoCycle API running on port ${PORT}`);
    });
  } catch (error) {
    console.error(
      "Server startup failed:",
      redactLogValue(error, isProductionLogging()),
    );
    process.exit(1);
  }
};

startServer();
