import { dashboardService } from "./dashboard.service.js";
import { sendSuccess } from "../../utils/response.js";
import { asyncHandler } from "../../utils/asyncHandler.js";

const dashboardController = {
  summary: asyncHandler(async (req, res) => {
    const data = await dashboardService.summary(req.user);
    sendSuccess(res, { data });
  }),
};

export { dashboardController };
