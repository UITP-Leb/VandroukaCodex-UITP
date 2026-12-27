import fs from "node:fs";
import path from "node:path";
import { Router, type Response } from "express";
import multer from "multer";
import sharp from "sharp";
import { queryOne } from "../db.js";
import { requireAuth, type AuthedRequest } from "../auth/middleware.js";
import { uuid } from "../lib/ids.js";

export const uploadsRouter = Router();

const UPLOAD_DIR = path.resolve(process.cwd(), "uploads/avatars");
fs.mkdirSync(UPLOAD_DIR, { recursive: true });

const ALLOWED_MIMES = ["image/jpeg", "image/png", "image/webp"];
const MAX_SIZE = 5 * 1024 * 1024;
const WRONG_TYPE = "Разрешены только JPG, PNG и WebP";

const upload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: MAX_SIZE, files: 1 },
  fileFilter: (_req, file, cb) => {
    if (ALLOWED_MIMES.includes(file.mimetype)) cb(null, true);
    else cb(new Error(WRONG_TYPE));
  },
});

function localAvatarPath(url: string | null | undefined): string | null {
  if (!url?.startsWith("/uploads/avatars/")) return null;
  const filename = path.basename(url);
  const resolved = path.resolve(UPLOAD_DIR, filename);
  return path.dirname(resolved) === UPLOAD_DIR ? resolved : null;
}

/** Deletes an uploaded picture, unless an account still shows it. */
export async function removeUnusedAvatarFile(url: string | null | undefined): Promise<void> {
  const file = localAvatarPath(url);
  if (!file) return;
  const shown = await queryOne("SELECT 1 FROM users WHERE avatar = $1 LIMIT 1", [`/uploads/avatars/${path.basename(file)}`]);
  if (!shown) await fs.promises.unlink(file).catch(() => undefined);
}

uploadsRouter.post("/avatar", requireAuth, (req: AuthedRequest, res: Response) => {
  upload.single("avatar")(req, res, async (err) => {
    if (err) {
      if (err instanceof multer.MulterError && err.code === "LIMIT_FILE_SIZE") {
        res.status(400).json({ error: "Файл слишком большой. Максимум 5 MB." });
        return;
      }
      // The other texts of the form parser are written for developers.
      res.status(400).json({ error: err instanceof Error && err.message === WRONG_TYPE ? WRONG_TYPE : "Ошибка загрузки файла" });
      return;
    }

    if (!req.file?.buffer) {
      res.status(400).json({ error: "Файл не загружен" });
      return;
    }

    const filename = `avatar-${uuid()}.webp`;
    const outputPath = path.resolve(UPLOAD_DIR, filename);
    const avatarUrl = `/uploads/avatars/${filename}`;

    try {
      // Do not trust the browser MIME/extension. Sharp must decode the actual
      // bytes, strips active metadata, bounds dimensions, and writes a known WebP.
      await sharp(req.file.buffer, { failOn: "error", limitInputPixels: 40_000_000 })
        .rotate()
        .resize({ width: 1024, height: 1024, fit: "inside", withoutEnlargement: true })
        .webp({ quality: 86 })
        .toFile(outputPath);

      const previous = await queryOne<{ avatar: string | null }>(
        "SELECT avatar FROM users WHERE id = $1",
        [req.user!.sub]
      );
      if (!previous) {
        await fs.promises.unlink(outputPath).catch(() => undefined);
        res.status(404).json({ error: "User not found" });
        return;
      }

      const user = await queryOne<{ avatar: string | null }>(
        `UPDATE users SET avatar = $1, updated_at = now()
         WHERE id = $2
         RETURNING avatar`,
        [avatarUrl, req.user!.sub]
      );
      if (!user) throw new Error("Failed to update avatar");

      await removeUnusedAvatarFile(previous.avatar);

      res.json({ avatar: user.avatar ?? avatarUrl, url: avatarUrl });
    } catch (cause) {
      await fs.promises.unlink(outputPath).catch(() => undefined);
      console.warn("[uploads] avatar decode failed:", cause instanceof Error ? cause.message : cause);
      res.status(400).json({ error: "Изображение повреждено или имеет неподдерживаемый формат" });
    }
  });
});
