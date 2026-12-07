import fs from "node:fs/promises";
import path from "node:path";
import type { Db } from "@paperclipai/db";
import { logger } from "../middleware/logger.js";
import { suaiProvisioningSettings } from "./suai-config.js";

const MAX_TEMPLATE_FILES = 200;
const MAX_TEMPLATE_BYTES = 2 * 1024 * 1024;

async function readTemplateFiles(root: string): Promise<Record<string, string>> {
  const files: Record<string, string> = {};
  let totalBytes = 0;
  async function walk(dir: string) {
    const entries = await fs.readdir(dir, { withFileTypes: true });
    for (const entry of entries) {
      const absolute = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        await walk(absolute);
        continue;
      }
      if (!entry.isFile()) continue;
      const relative = path.relative(root, absolute).split(path.sep).join("/");
      const content = await fs.readFile(absolute, "utf8");
      totalBytes += Buffer.byteLength(content);
      if (Object.keys(files).length >= MAX_TEMPLATE_FILES || totalBytes > MAX_TEMPLATE_BYTES) {
        throw new Error(`Sự AI company template at ${root} is too large`);
      }
      files[relative] = content;
    }
  }
  await walk(root);
  return files;
}

function companyNameFor(user: { name?: string | null; email?: string | null }): string {
  const label = (user.name ?? "").trim() || (user.email ?? "").split("@")[0]?.trim() || "Học viên";
  return `Công ty AI của ${label}`.slice(0, 120);
}

/**
 * Sự AI: give a newly registered user their own company, copied from the
 * sample company template, with the user as its owner.
 *
 * Failures are logged and never block sign-up; an instance admin can still
 * grant company access manually.
 */
export async function provisionSuaiCompanyForUser(
  db: Db,
  user: { id: string; name?: string | null; email?: string | null },
): Promise<void> {
  const settings = suaiProvisioningSettings();
  if (!settings.enabled) return;
  try {
    const files = await readTemplateFiles(settings.templateDir);
    if (!files["COMPANY.md"]) {
      throw new Error(`COMPANY.md is missing from ${settings.templateDir}`);
    }
    // Loaded lazily: the auth module must not pull the import graph at startup.
    const { companyPortabilityService } = await import("./company-portability.js");
    const result = await companyPortabilityService(db).importBundle(
      {
        source: { type: "inline", files, expectedFileCount: Object.keys(files).length },
        include: { company: true, agents: true, projects: true, issues: true, skills: true },
        target: { mode: "new_company", newCompanyName: companyNameFor(user) },
        collisionStrategy: "rename",
      },
      user.id,
    );
    logger.info({ userId: user.id, companyId: result.company.id }, "suai: provisioned company for new user");
  } catch (err) {
    logger.error({ err, userId: user.id }, "suai: company provisioning failed");
  }
}
