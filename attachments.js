import { randomUUID } from "node:crypto";
import { mkdirSync, readFileSync, unlinkSync, writeFileSync } from "node:fs";
import { extname, join } from "node:path";

export const attachmentLimits = {
  files: 4,
  images: 2,
  textBytes: 20 * 1024,
  imageBytes: 2 * 1024 * 1024,
  imagePixels: 16_000_000,
  textExtensions: [".txt", ".md", ".csv", ".tsv", ".json", ".html", ".xml", ".yaml", ".py"],
  imageExtensions: [".png", ".jpg", ".jpeg"],
};

const pngSignature = Buffer.from("89504e470d0a1a0a", "hex");
const jpegFrames = new Set([0xc0, 0xc1, 0xc2]);

function imageSize(bytes, extension) {
  if (extension === ".png") {
    if (bytes.length >= 45 && bytes.subarray(0, 8).equals(pngSignature) && bytes.readUInt32BE(8) === 13 &&
        bytes.toString("ascii", 12, 16) === "IHDR" && bytes.toString("ascii", bytes.length - 8, bytes.length - 4) === "IEND") {
      return bytes.readUInt32BE(16) * bytes.readUInt32BE(20);
    }
    return 0;
  }
  if (bytes.length < 12 || bytes.readUInt16BE(0) !== 0xffd8 || bytes.readUInt16BE(bytes.length - 2) !== 0xffd9) {
    return 0;
  }
  let offset = 2;
  while (offset + 4 <= bytes.length && bytes[offset++] === 0xff) {
    while (bytes[offset] === 0xff) offset++;
    const marker = bytes[offset++];
    if (offset + 2 > bytes.length || marker === 0xda) break;
    const length = bytes.readUInt16BE(offset);
    if (length < 2 || offset + length > bytes.length) break;
    if (jpegFrames.has(marker) && length >= 8) {
      return bytes.readUInt16BE(offset + 3) * bytes.readUInt16BE(offset + 5);
    }
    offset += length;
  }
  return 0;
}

export function parseAttachments(input, RequestError) {
  if (input === undefined) return [];
  if (!Array.isArray(input) || input.length > attachmentLimits.files) {
    throw new RequestError(400, `Attach up to ${attachmentLimits.files} files per message.`);
  }
  let images = 0;
  return input.map((file) => {
    const { name, data } = file ?? {};
    if (typeof name !== "string" || name.length > 255 || /[/\\\u0000-\u001f]/u.test(name)) {
      throw new RequestError(400, "One of the file names is invalid.");
    }
    const extension = extname(name).toLowerCase();
    const isImage = attachmentLimits.imageExtensions.includes(extension);
    if (!isImage && !attachmentLimits.textExtensions.includes(extension)) {
      throw new RequestError(415, `“${name}” is an unsupported file type.`);
    }
    if (isImage && ++images > attachmentLimits.images) {
      throw new RequestError(400, `Attach up to ${attachmentLimits.images} images per message.`);
    }
    const limit = isImage ? attachmentLimits.imageBytes : attachmentLimits.textBytes;
    if (typeof data !== "string" || !data.length) {
      throw new RequestError(400, `“${name}” is empty or could not be read.`);
    }
    const size = data.length * 3 / 4 - (data.endsWith("==") ? 2 : data.endsWith("=") ? 1 : 0);
    if (size > limit) {
      throw new RequestError(413, `“${name}” exceeds the ${limit / (isImage ? 1024 * 1024 : 1024)} ${isImage ? "MB" : "KB"} limit.`);
    }
    const bytes = Buffer.from(data, "base64");
    if (!bytes.length || bytes.toString("base64") !== data) {
      throw new RequestError(400, `“${name}” could not be read.`);
    }
    if (isImage) {
      const pixels = imageSize(bytes, extension);
      if (!pixels) throw new RequestError(400, `“${name}” is not a readable PNG or JPEG image.`);
      if (pixels > attachmentLimits.imagePixels) {
        throw new RequestError(413, `“${name}” exceeds the 16-megapixel image limit.`);
      }
    } else {
      try {
        const text = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
        if (!text.trim() || /[\u0000-\u0008\u000b\u000c\u000e-\u001f]/u.test(text)) throw new Error();
      } catch {
        throw new RequestError(400, `“${name}” must contain readable UTF-8 text.`);
      }
    }
    return { id: randomUUID(), name, kind: isImage ? "image" : "text", bytes };
  });
}

export function createAttachmentStore(projectsFile) {
  const folder = projectsFile && `${projectsFile}.attachments`;
  const memory = new Map();
  return {
    read(id) {
      return folder ? readFileSync(join(folder, id)) : memory.get(id);
    },
    save(id, bytes) {
      if (folder) {
        mkdirSync(folder, { recursive: true });
        writeFileSync(join(folder, id), bytes, { mode: 0o600 });
      } else {
        memory.set(id, bytes);
      }
    },
    remove(id) {
      try {
        if (folder) unlinkSync(join(folder, id));
        else memory.delete(id);
      } catch (error) {
        if (error.code !== "ENOENT") console.error("Kaia attachment cleanup failed:", error.code);
      }
    },
  };
}
