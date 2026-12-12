import { apiDownloadBlob } from "./client"

export async function downloadDocumentBlob(
  documentId: number,
  options?: { inline?: boolean; signal?: AbortSignal }
): Promise<{ blob: Blob; filename: string | null }> {
  const query = options?.inline ? "?inline=true" : ""
  return apiDownloadBlob(
    `/api/documents/${documentId}/download${query}`,
    options?.signal
  )
}

export function triggerBrowserDownload(
  blob: Blob,
  filename?: string | null,
  fallbackFilename = "document"
): void {
  const url = URL.createObjectURL(blob)
  const link = document.createElement("a")
  link.href = url
  link.download = filename?.trim() || fallbackFilename
  link.style.display = "none"
  document.body.appendChild(link)
  link.click()
  link.remove()
  window.setTimeout(() => {
    URL.revokeObjectURL(url)
  }, 1000)
}
