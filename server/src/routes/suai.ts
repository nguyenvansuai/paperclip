import { Router } from "express";
import type { Db } from "@paperclipai/db";
import { assertCompanyAccess } from "./authz.js";
import { suaiCompanyTokenQuota } from "../services/suai-quota.js";

/** Sự AI routes. Read-only; company-scoped. */
export function suaiRoutes(db: Db) {
  const router = Router();

  router.get("/companies/:companyId/suai/token-quota", async (req, res) => {
    const companyId = req.params.companyId as string;
    assertCompanyAccess(req, companyId);
    res.json(await suaiCompanyTokenQuota(db, companyId));
  });

  return router;
}
