// The local page check for PDF, so an over-limit file is never sent for
// analysis. F0 silently returns only the first two pages.
import { AppError } from "../utils/AppError";

export async function countPdfPages(content: Buffer): Promise<number> {
  // Loaded on first use: it is large, and only PDFs need it.
  const { getDocument } = await import("pdfjs-dist/legacy/build/pdf.mjs");
  // A copy, because the parser takes over the memory it is given.
  const task = getDocument({ data: new Uint8Array(content), verbosity: 0 });

  try {
    return (await task.promise).numPages;
  } catch (error) {
    throw new AppError(
      (error as Error)?.name === "PasswordException"
        ? "The PDF is password-protected."
        : "The PDF could not be read. It may be damaged.",
      422,
    );
  } finally {
    await task.destroy();
  }
}
