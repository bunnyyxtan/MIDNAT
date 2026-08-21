/**
 * Positions: retired from this server.
 *
 * Positions live on the clearing house. The app reads them straight from the
 * contract with the user's own RPC connection, so there is no server-held
 * position book to list, open or close. See lib/retiredEngineBook.ts for what
 * this route used to do and why keeping it would have kept publishing numbers
 * the chain never settled.
 */
import { Router, type IRouter } from "express";

import { retiredEngineBookRoute } from "../lib/retiredEngineBook";

const router: IRouter = Router();

const retired = retiredEngineBookRoute("The server-side position book");

router.get("/positions", retired);
router.post("/positions", retired);
router.post("/positions/:id/close", retired);

export default router;
