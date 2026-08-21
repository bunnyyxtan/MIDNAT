import { Router, type IRouter } from "express";
import { GetVersionResponse } from "@midnat/api-zod";
import { releaseStamp } from "../lib/release";

const router: IRouter = Router();

/**
 * Public on purpose. A commit hash of a public repository is not a secret, and
 * the whole value of this route is that someone outside the deployment can ask
 * it what is running rather than being told.
 */
router.get("/version", (_req, res): void => {
  res.json(GetVersionResponse.parse(releaseStamp()));
});

export default router;
