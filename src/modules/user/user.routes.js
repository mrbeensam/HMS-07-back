import express from "express";
import { authenticate } from "../../middlewares/auth.js";
import { requirePermission } from "../../middlewares/role.middleware.js";
import { validateRequest } from "../../middlewares/validateRequest.js";
import { PERMISSIONS } from "../../config/roles.js";
import { userController } from "./user.controller.js";
import {
  createUserSchema,
  updateUserSchema,
  listUsersSchema,
  userIdParamSchema,
  listDoctorsSchema,
} from "./user.validation.js";

const router = express.Router();

router.use(authenticate);

const MANAGE = requirePermission(PERMISSIONS.MANAGE_USERS);

// Reception books appointments against doctors and needs the list; that is not
// user management, so it carries its own lighter grant. The emergency
// department assigns arrivals to a doctor, so triage staff need it too.
router.get(
  "/doctors",
  requirePermission(
    PERMISSIONS.APPOINTMENTS_VIEW,
    PERMISSIONS.APPOINTMENTS_MANAGE,
    PERMISSIONS.ADMISSION_MANAGE,
    PERMISSIONS.TRIAGE_MANAGE,
    PERMISSIONS.MANAGE_USERS,
  ),
  validateRequest(listDoctorsSchema),
  userController.listDoctors,
);

// Who looks after a patient tonight is chosen on the ward (NU-01), so the ward reads the nurses.
router.get(
  "/nurses",
  requirePermission(
    PERMISSIONS.NURSING_PATIENTS_VIEW,
    PERMISSIONS.ADMISSION_MANAGE,
    PERMISSIONS.MANAGE_USERS,
  ),
  validateRequest(listDoctorsSchema),
  userController.listNurses,
);

// Literal before /:id.
router.get("/permissions", MANAGE, userController.permissionCatalogue);

router.get("/", MANAGE, validateRequest(listUsersSchema), userController.list);
router.post(
  "/",
  MANAGE,
  validateRequest(createUserSchema),
  userController.create,
);

router.get(
  "/:id",
  MANAGE,
  validateRequest(userIdParamSchema),
  userController.getById,
);
router.patch(
  "/:id",
  MANAGE,
  validateRequest(updateUserSchema),
  userController.update,
);
router.delete(
  "/:id",
  MANAGE,
  validateRequest(userIdParamSchema),
  userController.deactivate,
);
router.post(
  "/:id/activate",
  MANAGE,
  validateRequest(userIdParamSchema),
  userController.activate,
);
router.post(
  "/:id/reset-credential",
  MANAGE,
  validateRequest(userIdParamSchema),
  userController.resetCredential,
);

export default router;
